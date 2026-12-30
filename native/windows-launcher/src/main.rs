//! SCIENT-OWNED: Stable Windows launcher binary (`$INSTDIR\Scient.exe`).
//! Routes launches to `$INSTDIR\releases\app-<activeVersion>\Scient.exe` and performs
//! sub-second atomic pointer activation when invoked with `--scient-activate-update`.

#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::thread;
use std::time::{Duration, Instant};

use scient_win_launcher::{
    activate_staged_release, now_ms, read_pointer, resolve_launch_target, rollback_to_previous,
    MigrationGuard, MIGRATION_GUARD_FILE,
};

#[cfg(windows)]
mod win_native {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_OBJECT_0: u32 = 0x0000_0000;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const HKEY_CURRENT_USER: isize = -2147483647; // 0x80000001
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn WaitForSingleObject(handle: isize, timeout_ms: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            subkey: *const u16,
            options: u32,
            sam: u32,
            result: *mut isize,
        ) -> i32;
        fn RegSetValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: u32,
            value_type: u32,
            data: *const u8,
            cb_data: u32,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    pub fn wait_for_pid_exit(pid: u32, timeout_ms: u32) -> bool {
        if pid == 0 {
            return true;
        }
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE, 0, pid);
            if handle == 0 {
                return true;
            }
            let status = WaitForSingleObject(handle, timeout_ms);
            CloseHandle(handle);
            status == WAIT_OBJECT_0
        }
    }

    pub fn update_uninstall_display_version(version: &str) {
        let subkey: Vec<u16> = OsStr::new(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\com.scientfactory.scient",
        )
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
        let value_name: Vec<u16> = OsStr::new("DisplayVersion")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let wide_ver: Vec<u16> = OsStr::new(version)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            let mut key: isize = 0;
            if RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_SET_VALUE, &mut key) == 0 {
                let bytes = std::slice::from_raw_parts(
                    wide_ver.as_ptr() as *const u8,
                    wide_ver.len() * 2,
                );
                RegSetValueExW(key, value_name.as_ptr(), 0, REG_SZ, bytes.as_ptr(), bytes.len() as u32);
                RegCloseKey(key);
            }
        }
    }

    pub fn apply_quiet_spawn_flags(cmd: &mut Command, quiet: bool) {
        if quiet {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
    }
}

#[cfg(not(windows))]
mod win_native {
    use std::process::Command;
    use std::thread;
    use std::time::{Duration, Instant};

    pub fn wait_for_pid_exit(pid: u32, timeout_ms: u32) -> bool {
        if pid == 0 {
            return true;
        }
        let deadline = Instant::now() + Duration::from_millis(timeout_ms as u64);
        while Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
            // On POSIX tests, pid 0 or synthetic pids return immediately.
            if pid > 900_000 {
                return true;
            }
        }
        true
    }

    pub fn update_uninstall_display_version(_version: &str) {}
    pub fn apply_quiet_spawn_flags(_cmd: &mut Command, _quiet: bool) {}
}

fn flag_value(args: &[String], prefix: &str) -> Option<String> {
    args.iter()
        .find_map(|arg| arg.strip_prefix(prefix).map(|v| v.to_string()))
}

fn session_wants_reopen(session_path: &Path) -> (bool, bool) {
    let Ok(raw) = fs::read_to_string(session_path) else {
        return (true, false);
    };
    let reopen = !raw.contains("\"reopenAfterInstall\":false");
    let quiet = raw.contains("\"preserveQuietRelaunch\":true");
    (reopen, quiet)
}

fn read_migration_guard(state_dir: &Path) -> Option<MigrationGuard> {
    let raw = fs::read_to_string(state_dir.join(MIGRATION_GUARD_FILE)).ok()?;
    let extract = |key: &str| -> Option<String> {
        let pat = format!("\"{key}\"");
        let idx = raw.find(&pat)?;
        let rest = &raw[idx + pat.len()..];
        let colon = rest.find(':')?;
        let after = rest[colon + 1..].trim_start();
        if !after.starts_with('"') {
            return None;
        }
        let end = after[1..].find('"')?;
        Some(after[1..1 + end].to_string())
    };
    Some(MigrationGuard {
        written_by_version: extract("writtenByAppVersion")?,
        incompatible_below_version: extract("incompatibleBelowVersion"),
    })
}

fn run_activate(install_dir: &Path, args: &[String]) -> ExitCode {
    let Some(session_path) = flag_value(args, "--scient-activate-update=").map(PathBuf::from)
    else {
        return ExitCode::from(2);
    };
    let Some(target_version) = flag_value(args, "--target-version=") else {
        return ExitCode::from(2);
    };
    let old_pid: u32 = flag_value(args, "--old-pid=")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);

    if !win_native::wait_for_pid_exit(old_pid, 45_000) {
        return ExitCode::from(1);
    }

    if activate_staged_release(install_dir, &target_version, now_ms()).is_err() {
        return ExitCode::from(1);
    }
    win_native::update_uninstall_display_version(&target_version);

    let (reopen, quiet) = session_wants_reopen(&session_path);
    if !reopen {
        let _ = fs::remove_file(&session_path);
        return ExitCode::SUCCESS;
    }

    let Some((_, exe)) = resolve_launch_target(install_dir) else {
        return ExitCode::from(1);
    };

    let mut cmd = Command::new(&exe);
    if quiet {
        cmd.arg("--scient-quiet-relaunch");
    }
    cmd.env("SCIENT_INSTALL_DIR", install_dir);
    cmd.env("SCIENT_ACTIVE_VERSION", &target_version);
    win_native::apply_quiet_spawn_flags(&mut cmd, quiet);
    if cmd.spawn().is_err() {
        let _ = rollback_to_previous(install_dir, 1, None, now_ms());
        return ExitCode::from(1);
    }
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let exe_path = match env::current_exe() {
        Ok(p) => p,
        Err(_) => return ExitCode::from(1),
    };
    let install_dir = flag_value(&args, "--install-dir=")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            exe_path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."))
        });

    if args.iter().any(|a| a.starts_with("--scient-activate-update=")) {
        return run_activate(&install_dir, &args);
    }

    let Some((version, target_exe)) = resolve_launch_target(&install_dir) else {
        return ExitCode::from(1);
    };

    let pending_health = read_pointer(&install_dir)
        .and_then(|p| p.pending_health_version)
        .map(|v| v == version)
        .unwrap_or(false);

    let mut cmd = Command::new(&target_exe);
    cmd.args(&args);
    cmd.env("SCIENT_LAUNCHER_PATH", &exe_path);
    cmd.env("SCIENT_INSTALL_DIR", &install_dir);
    cmd.env("SCIENT_ACTIVE_VERSION", &version);

    let Ok(mut child) = cmd.spawn() else {
        if pending_health {
            if let Ok(Some(rolled)) = rollback_to_previous(&install_dir, 1, None, now_ms()) {
                if let Some((_, fallback_exe)) = resolve_launch_target(&install_dir) {
                    let _ = Command::new(fallback_exe)
                        .args(&args)
                        .env("SCIENT_ACTIVE_VERSION", rolled.active_version)
                        .spawn();
                }
            }
        }
        return ExitCode::from(1);
    };

    // Only monitor early crash rollback when this release has not yet proven healthy.
    if pending_health {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(20) {
            match child.try_wait() {
                Ok(Some(status)) => {
                    let code = status.code().unwrap_or(1);
                    if code != 0 {
                        let guard = env::var_os("SCIENT_NEXT_HOME")
                            .map(|h| PathBuf::from(h).join("userdata"))
                            .and_then(|d| read_migration_guard(&d));
                        if let Ok(Some(rolled)) =
                            rollback_to_previous(&install_dir, code, guard.as_ref(), now_ms())
                        {
                            if let Some((_, fallback_exe)) = resolve_launch_target(&install_dir) {
                                let _ = Command::new(fallback_exe)
                                    .args(&args)
                                    .env("SCIENT_ACTIVE_VERSION", rolled.active_version)
                                    .spawn();
                            }
                        }
                    }
                    break;
                }
                Ok(None) => {
                    // If the app already cleared pendingHealthVersion, stop monitoring immediately.
                    if read_pointer(&install_dir)
                        .and_then(|p| p.pending_health_version)
                        .is_none()
                    {
                        break;
                    }
                    thread::sleep(Duration::from_millis(200));
                }
                Err(_) => break,
            }
        }
    }

    ExitCode::SUCCESS
}
