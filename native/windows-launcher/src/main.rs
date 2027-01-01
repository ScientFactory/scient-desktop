//! SCIENT-OWNED: Stable Windows launcher binary (`$INSTDIR\Scient.exe`).
//! Routes launches to `$INSTDIR\app-<activeVersion>\Scient.exe`, performs
//! sub-second atomic pointer activation (`--scient-activate-update=<session>`), and renders
//! an independent Win32 native progress & recovery window across old-exit -> swap/NSIS -> usable
//! (`--scient-show-progress=<session>`).

#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};
use std::thread;
use std::time::{Duration, Instant};

use scient_win_launcher::{
    activate_staged_release, claim_fallback_reopen, finish_silent_install, installed_target,
    now_ms, read_migration_guard, read_pointer, read_session_snapshot, resolve_launch_target,
    rollback_before_target_executed, rollback_to_previous, update_session_stage_atomic,
    SessionSnapshot,
};

#[cfg(windows)]
mod win_native {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::sync::{Arc, Mutex};
    use std::thread;

    use scient_win_launcher::ReleasePointer;

    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_OBJECT_0: u32 = 0x0000_0000;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const HKEY_CURRENT_USER: isize = -2147483647; // 0x80000001
    const HKEY_LOCAL_MACHINE: isize = -2147483646; // 0x80000002
    const KEY_READ: u32 = 0x20019;
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;

    // Win32 UI constants
    const WS_OVERLAPPED: u32 = 0x0000_0000;
    const WS_CAPTION: u32 = 0x00C0_0000;
    const WS_SYSMENU: u32 = 0x0008_0000;
    const WS_VISIBLE: u32 = 0x1000_0000;
    const WS_CHILD: u32 = 0x4000_0000;
    const BS_PUSHBUTTON: u32 = 0x0000_0000;
    const PBS_MARQUEE: u32 = 0x0008;
    const PBM_SETMARQUEE: u32 = 0x0400 + 10;
    const WM_DESTROY: u32 = 0x0002;
    const WM_CLOSE: u32 = 0x0010;
    const WM_COMMAND: u32 = 0x0111;
    const WM_APP_UPDATE: u32 = 0x8000 + 1;
    const WM_APP_QUIT: u32 = 0x8000 + 2;
    const SW_SHOW: i32 = 5;
    const SW_HIDE: i32 = 0;
    const SM_CXSCREEN: i32 = 0;
    const SM_CYSCREEN: i32 = 1;
    const COLOR_WINDOW: usize = 5;
    const IDC_ARROW: usize = 32512;
    const ID_BTN_REOPEN: usize = 1001;
    const ID_BTN_LOGS: usize = 1002;
    const ID_BTN_CLOSE: usize = 1003;

    #[repr(C)]
    struct WndClassExW {
        cb_size: u32,
        style: u32,
        lpfn_wnd_proc: unsafe extern "system" fn(isize, u32, usize, isize) -> isize,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: isize,
        h_icon: isize,
        h_cursor: isize,
        hbr_background: isize,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
        h_icon_sm: isize,
    }

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct Msg {
        hwnd: isize,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt: Point,
        l_private: u32,
    }

    #[repr(C)]
    struct InitCommonControlsEx {
        dw_size: u32,
        dw_icc: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn WaitForSingleObject(handle: isize, timeout_ms: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
        fn GetModuleHandleW(module_name: *const u16) -> isize;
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
        fn RegEnumKeyExW(
            hkey: isize,
            index: u32,
            name: *mut u16,
            name_len: *mut u32,
            reserved: *mut u32,
            class: *mut u16,
            class_len: *mut u32,
            last_write: *mut u64,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: *mut u32,
            value_type: *mut u32,
            data: *mut u8,
            cb_data: *mut u32,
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

    #[link(name = "comctl32")]
    extern "system" {
        fn InitCommonControlsEx(picce: *const InitCommonControlsEx) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassExW(wc: *const WndClassExW) -> u16;
        fn CreateWindowExW(
            ex_style: u32,
            class_name: *const u16,
            window_name: *const u16,
            style: u32,
            x: i32,
            y: i32,
            width: i32,
            height: i32,
            parent: isize,
            menu: isize,
            instance: isize,
            param: isize,
        ) -> isize;
        fn ShowWindow(hwnd: isize, cmd_show: i32) -> i32;
        fn SetWindowTextW(hwnd: isize, text: *const u16) -> i32;
        fn SendMessageW(hwnd: isize, msg: u32, w_param: usize, l_param: isize) -> isize;
        fn PostMessageW(hwnd: isize, msg: u32, w_param: usize, l_param: isize) -> i32;
        fn GetMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn DefWindowProcW(hwnd: isize, msg: u32, w_param: usize, l_param: isize) -> isize;
        fn PostQuitMessage(exit_code: i32);
        fn DestroyWindow(hwnd: isize) -> i32;
        fn GetSystemMetrics(index: i32) -> i32;
        fn LoadCursorW(instance: isize, name: usize) -> isize;
        fn SetWindowLongPtrW(hwnd: isize, index: i32, value: isize) -> isize;
        fn GetWindowLongPtrW(hwnd: isize, index: i32) -> isize;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            params: *const u16,
            dir: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    const GWLP_USERDATA: i32 = -21;

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub fn wait_for_pid_exit_step(pid: u32, step_ms: u32) -> bool {
        if pid == 0 {
            return true;
        }
        unsafe {
            let handle = OpenProcess(SYNCHRONIZE, 0, pid);
            if handle == 0 {
                return true;
            }
            let status = WaitForSingleObject(handle, step_ms);
            CloseHandle(handle);
            status == WAIT_OBJECT_0
        }
    }

    fn write_display_version(hive: isize, subkey: &str, version: &str) -> bool {
        let subkey_w = wide(subkey);
        let value_name = wide("DisplayVersion");
        let wide_ver = wide(version);
        unsafe {
            let mut key: isize = 0;
            if RegOpenKeyExW(hive, subkey_w.as_ptr(), 0, KEY_SET_VALUE, &mut key) == 0 {
                let bytes =
                    std::slice::from_raw_parts(wide_ver.as_ptr() as *const u8, wide_ver.len() * 2);
                let ok = RegSetValueExW(
                    key,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    bytes.as_ptr(),
                    bytes.len() as u32,
                ) == 0;
                RegCloseKey(key);
                return ok;
            }
        }
        false
    }

    fn normalize_win_path(p: &str) -> String {
        p.trim()
            .trim_matches('"')
            .trim_end_matches(['\\', '/'])
            .to_ascii_lowercase()
    }

    fn find_uninstall_subkey_by_install_location(
        hive: isize,
        install_dir: &Path,
    ) -> Option<String> {
        let root_path = "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall";
        let root_w = wide(root_path);
        let loc_name = wide("InstallLocation");
        let target_norm = normalize_win_path(&install_dir.to_string_lossy());
        unsafe {
            let mut root_key: isize = 0;
            if RegOpenKeyExW(hive, root_w.as_ptr(), 0, KEY_READ, &mut root_key) != 0 {
                return None;
            }
            let mut index = 0u32;
            let mut found = None;
            loop {
                let mut name_buf = [0u16; 260];
                let mut name_len = name_buf.len() as u32;
                let rc = RegEnumKeyExW(
                    root_key,
                    index,
                    name_buf.as_mut_ptr(),
                    &mut name_len,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                );
                if rc != 0 {
                    break;
                }
                index += 1;
                let sub_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);
                let full_sub = format!("{root_path}\\{sub_name}");
                let full_w = wide(&full_sub);
                let mut sub_key: isize = 0;
                if RegOpenKeyExW(hive, full_w.as_ptr(), 0, KEY_READ, &mut sub_key) == 0 {
                    let mut val_type = 0u32;
                    let mut data_buf = [0u16; 520];
                    let mut cb_data = (data_buf.len() * 2) as u32;
                    let qrc = RegQueryValueExW(
                        sub_key,
                        loc_name.as_ptr(),
                        std::ptr::null_mut(),
                        &mut val_type,
                        data_buf.as_mut_ptr() as *mut u8,
                        &mut cb_data,
                    );
                    RegCloseKey(sub_key);
                    if qrc == 0 && val_type == REG_SZ && cb_data >= 2 {
                        let units = (cb_data as usize / 2).saturating_sub(1);
                        let loc = String::from_utf16_lossy(&data_buf[..units]);
                        if normalize_win_path(&loc) == target_norm {
                            found = Some(full_sub);
                            break;
                        }
                    }
                }
            }
            RegCloseKey(root_key);
            found
        }
    }

    pub fn update_uninstall_display_version(
        install_dir: &Path,
        ptr: Option<&ReleasePointer>,
        version: &str,
    ) {
        let prefer_hklm = ptr
            .and_then(|p| p.install_scope.as_deref())
            .map(|s| s.eq_ignore_ascii_case("all"))
            .unwrap_or(false);
        let hives = if prefer_hklm {
            [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER]
        } else {
            [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
        };

        if let Some(key) = ptr.and_then(|p| p.uninstall_registry_key.as_deref()) {
            let subkey = if key.contains('\\') {
                key.to_string()
            } else {
                format!("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{key}")
            };
            for hive in hives {
                if write_display_version(hive, &subkey, version) {
                    return;
                }
            }
        }

        // Fallback: locate electron-builder's generated Uninstall GUID by InstallLocation match.
        for hive in hives {
            if let Some(subkey) = find_uninstall_subkey_by_install_location(hive, install_dir) {
                if write_display_version(hive, &subkey, version) {
                    return;
                }
            }
        }
    }

    pub fn apply_quiet_spawn_flags(cmd: &mut Command, quiet: bool) {
        if quiet {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
    }

    struct UiSharedState {
        title: String,
        detail: String,
        show_recovery: bool,
        failed: bool,
        install_dir: Option<PathBuf>,
        log_dir: Option<PathBuf>,
        hwnd: isize,
        title_hwnd: isize,
        detail_hwnd: isize,
        progress_hwnd: isize,
        reopen_btn: isize,
        logs_btn: isize,
        close_btn: isize,
        user_closed: bool,
    }

    pub struct NativeProgressWindow {
        state: Arc<Mutex<UiSharedState>>,
        thread: Option<thread::JoinHandle<()>>,
    }

    unsafe extern "system" fn progress_wnd_proc(
        hwnd: isize,
        msg: u32,
        w_param: usize,
        l_param: isize,
    ) -> isize {
        let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Mutex<UiSharedState>;
        match msg {
            WM_APP_UPDATE if !ptr.is_null() => {
                if let Ok(st) = (*ptr).lock() {
                    let title_w = wide(&st.title);
                    let detail_w = wide(&st.detail);
                    SetWindowTextW(st.title_hwnd, title_w.as_ptr());
                    SetWindowTextW(st.detail_hwnd, detail_w.as_ptr());
                    ShowWindow(st.progress_hwnd, if st.failed { SW_HIDE } else { SW_SHOW });
                    ShowWindow(
                        st.reopen_btn,
                        if st.show_recovery && st.failed {
                            SW_SHOW
                        } else {
                            SW_HIDE
                        },
                    );
                    ShowWindow(
                        st.logs_btn,
                        if st.show_recovery { SW_SHOW } else { SW_HIDE },
                    );
                    ShowWindow(
                        st.close_btn,
                        if st.show_recovery { SW_SHOW } else { SW_HIDE },
                    );
                }
                0
            }
            WM_APP_QUIT => {
                DestroyWindow(hwnd);
                0
            }
            WM_COMMAND if !ptr.is_null() => {
                let id = w_param & 0xFFFF;
                if let Ok(mut st) = (*ptr).lock() {
                    if id == ID_BTN_REOPEN {
                        if let Some(install_dir) = st.install_dir.clone() {
                            if let Some((_, exe)) =
                                scient_win_launcher::resolve_launch_target(&install_dir)
                            {
                                let _ = Command::new(exe)
                                    .env("SCIENT_INSTALL_DIR", &install_dir)
                                    .spawn();
                            }
                        }
                        st.user_closed = true;
                        DestroyWindow(hwnd);
                    } else if id == ID_BTN_LOGS {
                        if let Some(log_dir) = st.log_dir.clone() {
                            let op = wide("open");
                            let target = wide(&log_dir.to_string_lossy());
                            ShellExecuteW(
                                0,
                                op.as_ptr(),
                                target.as_ptr(),
                                std::ptr::null(),
                                std::ptr::null(),
                                SW_SHOW,
                            );
                        }
                    } else if id == ID_BTN_CLOSE {
                        st.user_closed = true;
                        DestroyWindow(hwnd);
                    }
                }
                0
            }
            WM_CLOSE => {
                if !ptr.is_null() {
                    if let Ok(mut st) = (*ptr).lock() {
                        st.user_closed = true;
                    }
                }
                DestroyWindow(hwnd);
                0
            }
            WM_DESTROY => {
                PostQuitMessage(0);
                0
            }
            _ => DefWindowProcW(hwnd, msg, w_param, l_param),
        }
    }

    impl NativeProgressWindow {
        pub fn show(
            title: &str,
            detail: &str,
            install_dir: Option<PathBuf>,
            log_dir: Option<PathBuf>,
        ) -> Self {
            let state = Arc::new(Mutex::new(UiSharedState {
                title: title.to_string(),
                detail: detail.to_string(),
                show_recovery: false,
                failed: false,
                install_dir,
                log_dir,
                hwnd: 0,
                title_hwnd: 0,
                detail_hwnd: 0,
                progress_hwnd: 0,
                reopen_btn: 0,
                logs_btn: 0,
                close_btn: 0,
                user_closed: false,
            }));
            let state_clone = Arc::clone(&state);
            let handle = thread::spawn(move || unsafe {
                let icc = InitCommonControlsEx {
                    dw_size: std::mem::size_of::<InitCommonControlsEx>() as u32,
                    dw_icc: 0x0000_0020, // ICC_PROGRESS_CLASS
                };
                InitCommonControlsEx(&icc);
                let h_instance = GetModuleHandleW(std::ptr::null());
                let class_name = wide("ScientUpdateProgressWindow");
                let wc = WndClassExW {
                    cb_size: std::mem::size_of::<WndClassExW>() as u32,
                    style: 0,
                    lpfn_wnd_proc: progress_wnd_proc,
                    cb_cls_extra: 0,
                    cb_wnd_extra: 0,
                    h_instance,
                    h_icon: 0,
                    h_cursor: LoadCursorW(0, IDC_ARROW),
                    hbr_background: (COLOR_WINDOW + 1) as isize,
                    lpsz_menu_name: std::ptr::null(),
                    lpsz_class_name: class_name.as_ptr(),
                    h_icon_sm: 0,
                };
                RegisterClassExW(&wc);

                let width = 420;
                let height = 210;
                let x = (GetSystemMetrics(SM_CXSCREEN) - width) / 2;
                let y = (GetSystemMetrics(SM_CYSCREEN) - height) / 2;
                let win_title = wide("Updating Scient");
                let hwnd = CreateWindowExW(
                    0,
                    class_name.as_ptr(),
                    win_title.as_ptr(),
                    WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU,
                    x.max(0),
                    y.max(0),
                    width,
                    height,
                    0,
                    0,
                    h_instance,
                    0,
                );
                if hwnd == 0 {
                    return;
                }
                let static_cls = wide("STATIC");
                let prog_cls = wide("msctls_progress32");
                let btn_cls = wide("BUTTON");

                let (initial_title, initial_detail) = {
                    let st = state_clone.lock().unwrap();
                    (wide(&st.title), wide(&st.detail))
                };

                let title_hwnd = CreateWindowExW(
                    0,
                    static_cls.as_ptr(),
                    initial_title.as_ptr(),
                    WS_CHILD | WS_VISIBLE,
                    24,
                    22,
                    368,
                    24,
                    hwnd,
                    0,
                    h_instance,
                    0,
                );
                let detail_hwnd = CreateWindowExW(
                    0,
                    static_cls.as_ptr(),
                    initial_detail.as_ptr(),
                    WS_CHILD | WS_VISIBLE,
                    24,
                    54,
                    368,
                    48,
                    hwnd,
                    0,
                    h_instance,
                    0,
                );
                let progress_hwnd = CreateWindowExW(
                    0,
                    prog_cls.as_ptr(),
                    std::ptr::null(),
                    WS_CHILD | WS_VISIBLE | PBS_MARQUEE,
                    24,
                    112,
                    368,
                    18,
                    hwnd,
                    0,
                    h_instance,
                    0,
                );
                SendMessageW(progress_hwnd, PBM_SETMARQUEE, 1, 35);

                let reopen_txt = wide("Reopen Scient");
                let logs_txt = wide("Open Logs");
                let close_txt = wide("Close");
                let reopen_btn = CreateWindowExW(
                    0,
                    btn_cls.as_ptr(),
                    reopen_txt.as_ptr(),
                    WS_CHILD | BS_PUSHBUTTON,
                    24,
                    136,
                    120,
                    28,
                    hwnd,
                    ID_BTN_REOPEN as isize,
                    h_instance,
                    0,
                );
                let logs_btn = CreateWindowExW(
                    0,
                    btn_cls.as_ptr(),
                    logs_txt.as_ptr(),
                    WS_CHILD | BS_PUSHBUTTON,
                    154,
                    136,
                    105,
                    28,
                    hwnd,
                    ID_BTN_LOGS as isize,
                    h_instance,
                    0,
                );
                let close_btn = CreateWindowExW(
                    0,
                    btn_cls.as_ptr(),
                    close_txt.as_ptr(),
                    WS_CHILD | BS_PUSHBUTTON,
                    269,
                    136,
                    90,
                    28,
                    hwnd,
                    ID_BTN_CLOSE as isize,
                    h_instance,
                    0,
                );

                let raw_ptr = Arc::as_ptr(&state_clone) as isize;
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, raw_ptr);
                {
                    let mut st = state_clone.lock().unwrap();
                    st.hwnd = hwnd;
                    st.title_hwnd = title_hwnd;
                    st.detail_hwnd = detail_hwnd;
                    st.progress_hwnd = progress_hwnd;
                    st.reopen_btn = reopen_btn;
                    st.logs_btn = logs_btn;
                    st.close_btn = close_btn;
                }
                ShowWindow(hwnd, SW_SHOW);

                let mut msg: Msg = std::mem::zeroed();
                while GetMessageW(&mut msg, 0, 0, 0) > 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            });
            Self {
                state,
                thread: Some(handle),
            }
        }

        pub fn update(&self, title: &str, detail: &str, show_recovery: bool, failed: bool) {
            let hwnd = {
                let mut st = self.state.lock().unwrap();
                st.title = title.to_string();
                st.detail = detail.to_string();
                st.show_recovery = show_recovery;
                st.failed = failed;
                st.hwnd
            };
            if hwnd != 0 {
                unsafe {
                    PostMessageW(hwnd, WM_APP_UPDATE, 0, 0);
                }
            }
        }

        pub fn is_closed_by_user(&self) -> bool {
            self.state.lock().map(|st| st.user_closed).unwrap_or(true)
        }

        pub fn wait_until_closed(&mut self) {
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }

        pub fn close(&mut self) {
            let hwnd = self.state.lock().map(|st| st.hwnd).unwrap_or(0);
            if hwnd != 0 {
                unsafe {
                    PostMessageW(hwnd, WM_APP_QUIT, 0, 0);
                }
            }
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }
    }

    impl Drop for NativeProgressWindow {
        fn drop(&mut self) {
            let hwnd = self.state.lock().map(|st| st.hwnd).unwrap_or(0);
            if hwnd != 0 {
                unsafe {
                    PostMessageW(hwnd, WM_APP_QUIT, 0, 0);
                }
            }
            if let Some(handle) = self.thread.take() {
                let _ = handle.join();
            }
        }
    }
}

#[cfg(not(windows))]
mod win_native {
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::thread;
    use std::time::Duration;

    use scient_win_launcher::ReleasePointer;

    pub fn is_pid_alive(pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        // Synthetic test PIDs > 900_000 are treated as exited.
        if pid > 900_000 {
            return false;
        }
        #[cfg(unix)]
        unsafe {
            extern "C" {
                fn kill(pid: i32, sig: i32) -> i32;
            }
            kill(pid as i32, 0) == 0
        }
        #[cfg(not(unix))]
        {
            false
        }
    }

    pub fn wait_for_pid_exit_step(pid: u32, step_ms: u32) -> bool {
        if !is_pid_alive(pid) {
            return true;
        }
        thread::sleep(Duration::from_millis(step_ms as u64));
        !is_pid_alive(pid)
    }

    pub fn update_uninstall_display_version(
        _install_dir: &Path,
        _ptr: Option<&ReleasePointer>,
        _version: &str,
    ) {
    }

    pub fn apply_quiet_spawn_flags(_cmd: &mut Command, _quiet: bool) {}

    pub struct NativeProgressWindow;

    impl NativeProgressWindow {
        pub fn show(
            _title: &str,
            _detail: &str,
            _install_dir: Option<PathBuf>,
            _log_dir: Option<PathBuf>,
        ) -> Self {
            Self
        }
        pub fn update(&self, _title: &str, _detail: &str, _show_recovery: bool, _failed: bool) {}
        pub fn is_closed_by_user(&self) -> bool {
            false
        }
        pub fn wait_until_closed(&mut self) {}
        pub fn close(&mut self) {}
    }
}

fn flag_value(args: &[String], prefix: &str) -> Option<String> {
    args.iter()
        .find_map(|arg| arg.strip_prefix(prefix).map(|v| v.to_string()))
}

/// Resolves the real Scient state directory on Windows even when `SCIENT_NEXT_HOME` is unset,
/// so the fail-closed migration guard is always located accurately.
fn resolve_state_dir(args: &[String]) -> Option<PathBuf> {
    if let Some(explicit) = flag_value(args, "--state-dir=") {
        let p = PathBuf::from(explicit);
        if p.exists() {
            return Some(p);
        }
    }
    if let Some(home) = env::var_os("SCIENT_NEXT_HOME") {
        let candidate = PathBuf::from(home).join("userdata");
        if candidate.exists() {
            return Some(candidate);
        }
    }
    if let Some(profile) = env::var_os("USERPROFILE").or_else(|| env::var_os("HOME")) {
        let candidate = PathBuf::from(profile).join(".scient-next").join("userdata");
        if candidate.exists() {
            return Some(candidate);
        }
    }
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        let candidate = PathBuf::from(local).join("Scient").join("userdata");
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}

fn describe_stage(snap: &SessionSnapshot) -> (&'static str, String, bool, bool) {
    let elapsed_ms = now_ms().saturating_sub(snap.stage_started_at);
    let long_wait = elapsed_ms >= 15_000;
    match snap.stage.as_str() {
        "failed" => (
            "Update could not finish",
            snap.error_message
                .clone()
                .unwrap_or_else(|| "Scient could not finish installing the update.".to_string()),
            true,
            true,
        ),
        "launching" => (
            "Launching updated Scient...",
            if long_wait {
                "Still working. Starting the new version is taking a bit longer than usual."
                    .to_string()
            } else {
                "Starting the new version of Scient...".to_string()
            },
            long_wait,
            false,
        ),
        "starting-backend" => (
            "Starting Scient backend...",
            if long_wait {
                "Still working. Preparing your workspace backend...".to_string()
            } else {
                "Connecting to your local Scient workspace...".to_string()
            },
            long_wait,
            false,
        ),
        "restoring-workspace" => (
            "Restoring your workspace...",
            "Opening your saved projects and tabs...".to_string(),
            long_wait,
            false,
        ),
        _ => (
            "Installing Scient update...",
            if long_wait {
                "Still working. Finishing update installation...".to_string()
            } else {
                "Applying update. Your workspace will reopen automatically.".to_string()
            },
            long_wait,
            false,
        ),
    }
}

fn relaunch_intact_previous(install_dir: &Path, args: &[String]) {
    if let Some((version, exe)) = resolve_launch_target(install_dir) {
        let mut cmd = Command::new(&exe);
        cmd.args(args);
        cmd.env("SCIENT_INSTALL_DIR", install_dir);
        cmd.env("SCIENT_ACTIVE_VERSION", version);
        let _ = cmd.spawn();
    }
}

fn monitor_pending_health(
    install_dir: &Path,
    state_dir: Option<&Path>,
    mut child: std::process::Child,
    relaunch_args: &[String],
    session_path: Option<&Path>,
    ui: &mut Option<win_native::NativeProgressWindow>,
) -> bool {
    let started = Instant::now();
    // Keep feedback on slower disks without extending the early-crash rollback window.
    let rollback_window = Duration::from_secs(20);
    let progress_window = Duration::from_secs(120);
    while started.elapsed() < rollback_window
        || (ui.is_some() && started.elapsed() < progress_window)
    {
        match child.try_wait() {
            Ok(Some(status)) => {
                let code = status.code().unwrap_or(1);
                if code != 0 && started.elapsed() < rollback_window {
                    let guard = state_dir.and_then(read_migration_guard);
                    if let Some(sp) = session_path {
                        update_session_stage_atomic(
                            sp,
                            "failed",
                            now_ms(),
                            Some(&format!(
                                "Updated Scient exited early (code {code}). Restoring previous version if safe."
                            )),
                        );
                    }
                    if let Ok(Some(rolled)) =
                        rollback_to_previous(install_dir, code, guard.as_ref(), now_ms())
                    {
                        win_native::update_uninstall_display_version(
                            install_dir,
                            Some(&rolled),
                            &rolled.active_version,
                        );
                        relaunch_intact_previous(install_dir, relaunch_args);
                    }
                }
                // A later failure still needs a failing exit status, even after rollback expires.
                return code == 0;
            }
            Ok(None) => {
                // Stop monitoring as soon as the app clears pendingHealthVersion or completes session.
                let pending = read_pointer(install_dir)
                    .and_then(|p| p.pending_health_version)
                    .is_some();
                if !pending {
                    return true;
                }
                if let Some(sp) = session_path {
                    if ui.is_some()
                        && read_session_snapshot(sp).is_some_and(|s| s.new_app_pid.is_some())
                    {
                        if let Some(mut win) = ui.take() {
                            win.close();
                        }
                    }
                    if !sp.exists() {
                        return true;
                    }
                }
                thread::sleep(Duration::from_millis(200));
            }
            Err(_) => return true,
        }
    }
    true
}

fn run_show_progress(install_dir: Option<PathBuf>, args: &[String]) -> ExitCode {
    let Some(session_path) = flag_value(args, "--scient-show-progress=").map(PathBuf::from) else {
        return ExitCode::from(2);
    };
    let log_dir = flag_value(args, "--log-dir=").map(PathBuf::from);
    let mut ui: Option<win_native::NativeProgressWindow> = None;
    let started = Instant::now();

    loop {
        if started.elapsed() > Duration::from_secs(600) {
            break;
        }
        let Some(snap) = read_session_snapshot(&session_path) else {
            break;
        };
        if snap.stage == "usable"
            || snap.new_app_pid.is_some()
            || snap
                .helper_pid
                .is_some_and(|pid| !win_native::wait_for_pid_exit_step(pid, 0))
        {
            break;
        }
        if snap.progress_helper_pid.is_some_and(|pid| {
            pid != std::process::id() && !win_native::wait_for_pid_exit_step(pid, 0)
        }) {
            break;
        }
        if snap.stage == "installing" && win_native::wait_for_pid_exit_step(snap.owner_pid, 0) {
            if let Some(root) = install_dir.as_deref() {
                if let Some(target) = installed_target(root, &snap.target_version) {
                    if !snap.explicit_reopen_requested && !snap.reopen_after_install {
                        break;
                    }
                    if snap.explicit_reopen_requested
                        && !snap.installer_will_relaunch
                        && claim_fallback_reopen(&session_path, &snap.attempt_id)
                    {
                        if Command::new(target)
                            .env("SCIENT_INSTALL_DIR", root)
                            .env("SCIENT_LAUNCHER_PATH", root.join("Scient.exe"))
                            .env("SCIENT_ACTIVE_VERSION", &snap.target_version)
                            .spawn()
                            .is_err()
                        {
                            update_session_stage_atomic(
                                &session_path,
                                "failed",
                                now_ms(),
                                Some("Could not reopen updated Scient."),
                            );
                        }
                    }
                }
            }
        }
        if snap.visible_progress || snap.explicit_reopen_requested || snap.stage == "failed" {
            let (title, detail, show_recovery, failed) = describe_stage(&snap);
            if let Some(win) = ui.as_ref() {
                if win.is_closed_by_user() {
                    break;
                }
                win.update(title, &detail, show_recovery, failed);
            } else {
                ui = Some(win_native::NativeProgressWindow::show(
                    title,
                    &detail,
                    install_dir.clone(),
                    log_dir.clone(),
                ));
            }
            if failed {
                if let Some(win) = ui.as_mut() {
                    win.wait_until_closed();
                }
                break;
            }
        }
        thread::sleep(Duration::from_millis(250));
    }

    if let Some(mut win) = ui {
        win.close();
    }
    ExitCode::SUCCESS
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
    let log_dir = flag_value(args, "--log-dir=").map(PathBuf::from);
    let state_dir = resolve_state_dir(args);

    let mut ui: Option<win_native::NativeProgressWindow> = None;
    let sync_ui = |ui: &mut Option<win_native::NativeProgressWindow>,
                   snap: Option<&SessionSnapshot>| {
        if let Some(s) = snap {
            if s.visible_progress || s.explicit_reopen_requested {
                let (title, detail, show_recovery, failed) = describe_stage(s);
                if let Some(win) = ui.as_ref() {
                    win.update(title, &detail, show_recovery, failed);
                } else {
                    *ui = Some(win_native::NativeProgressWindow::show(
                        title,
                        &detail,
                        Some(install_dir.to_path_buf()),
                        log_dir.clone(),
                    ));
                }
            }
        }
    };

    sync_ui(&mut ui, read_session_snapshot(&session_path).as_ref());

    // Wait up to 45s for the exiting old process while dynamically picking up explicit reopen clicks.
    let wait_started = Instant::now();
    let mut old_exited = false;
    while wait_started.elapsed() < Duration::from_secs(45) {
        if win_native::wait_for_pid_exit_step(old_pid, 150) {
            old_exited = true;
            break;
        }
        sync_ui(&mut ui, read_session_snapshot(&session_path).as_ref());
    }

    let handle_pre_activation_failure = |ui: &mut Option<win_native::NativeProgressWindow>,
                                         message: &str| {
        update_session_stage_atomic(&session_path, "failed", now_ms(), Some(message));
        let snap = read_session_snapshot(&session_path);
        let wants_reopen = snap
            .as_ref()
            .map(|s| s.reopen_after_install || s.explicit_reopen_requested)
            .unwrap_or(true);
        if let Some(mut win) = ui.take() {
            win.close();
        }
        if wants_reopen {
            // Relaunch the intact previous installation so Scient is never left closed!
            relaunch_intact_previous(install_dir, &[]);
        }
    };

    if !old_exited {
        handle_pre_activation_failure(
            &mut ui,
            "Timed out waiting for the previous Scient process to exit.",
        );
        return ExitCode::from(1);
    }

    let activated_ptr = match activate_staged_release(install_dir, &target_version, now_ms()) {
        Ok(ptr) => ptr,
        Err(err) => {
            handle_pre_activation_failure(
                &mut ui,
                &format!("Could not activate staged Scient {target_version}: {err}"),
            );
            return ExitCode::from(1);
        }
    };

    win_native::update_uninstall_display_version(
        install_dir,
        Some(&activated_ptr),
        &target_version,
    );

    let snap = read_session_snapshot(&session_path);
    let reopen = snap
        .as_ref()
        .map(|s| s.reopen_after_install || s.explicit_reopen_requested)
        .unwrap_or(true);
    let quiet = snap
        .as_ref()
        .map(|s| s.preserve_quiet_relaunch && !s.explicit_reopen_requested)
        .unwrap_or(false);

    if !reopen && finish_silent_install(&session_path) {
        if let Some(mut win) = ui.take() {
            win.close();
        }
        return ExitCode::SUCCESS;
    }

    update_session_stage_atomic(&session_path, "launching", now_ms(), None);
    sync_ui(&mut ui, read_session_snapshot(&session_path).as_ref());

    let Some((_, exe)) = resolve_launch_target(install_dir) else {
        let _ = rollback_before_target_executed(install_dir, now_ms());
        handle_pre_activation_failure(
            &mut ui,
            "Activated Scient executable could not be resolved; restored previous version.",
        );
        return ExitCode::from(1);
    };

    let mut cmd = Command::new(&exe);
    if quiet {
        cmd.arg("--scient-quiet-relaunch");
    }
    cmd.env("SCIENT_INSTALL_DIR", install_dir);
    cmd.env("SCIENT_ACTIVE_VERSION", &target_version);
    win_native::apply_quiet_spawn_flags(&mut cmd, quiet);
    let Ok(child) = cmd.spawn() else {
        if let Ok(Some(rolled)) = rollback_before_target_executed(install_dir, now_ms()) {
            win_native::update_uninstall_display_version(
                install_dir,
                Some(&rolled),
                &rolled.active_version,
            );
        }
        handle_pre_activation_failure(
            &mut ui,
            "Failed to start updated Scient; restored previous version.",
        );
        return ExitCode::from(1);
    };

    // Keep native progress alive until the new app takes over or completes/fails,
    // while monitoring early-crash rollback (fail-closed on incompatible migrations).
    let healthy = monitor_pending_health(
        install_dir,
        state_dir.as_deref(),
        child,
        &[],
        Some(&session_path),
        &mut ui,
    );
    if let Some(mut win) = ui.take() {
        win.close();
    }
    if healthy {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let exe_path = match env::current_exe() {
        Ok(p) => p,
        Err(_) => return ExitCode::from(1),
    };
    // Only the installer's private copy has these maintenance commands.
    if exe_path
        .file_name()
        .is_some_and(|name| name == "scient-install-helper.exe")
    {
        if let Some(root) = flag_value(&args, "--clean-staging=") {
            scient_win_launcher::clear_legacy_staging(Path::new(&root));
        } else if let Some(version) = flag_value(&args, "--failed-update=") {
            let home = env::var_os("SCIENT_NEXT_HOME")
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .or_else(|| {
                    env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".scient-next"))
                });
            if let Some(home) = home {
                scient_win_launcher::fail_installer_session(
                    &home.join("runtime/desktop-update-session.json"),
                    &version,
                );
            }
        }
        return ExitCode::SUCCESS;
    }
    let install_dir = flag_value(&args, "--install-dir=")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            exe_path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."))
        });

    if args
        .iter()
        .any(|a| a.starts_with("--scient-show-progress="))
    {
        return run_show_progress(Some(install_dir), &args);
    }

    if args
        .iter()
        .any(|a| a.starts_with("--scient-activate-update="))
    {
        return run_activate(&install_dir, &args);
    }

    let Some((version, target_exe)) = resolve_launch_target(&install_dir) else {
        return ExitCode::from(1);
    };

    let ptr = read_pointer(&install_dir);
    let pending_health = ptr
        .as_ref()
        .and_then(|p| p.pending_health_version.as_deref())
        .map(|v| v == version)
        .unwrap_or(false);

    let mut cmd = Command::new(&target_exe);
    cmd.args(&args);
    cmd.env("SCIENT_LAUNCHER_PATH", &exe_path);
    cmd.env("SCIENT_INSTALL_DIR", &install_dir);
    cmd.env("SCIENT_ACTIVE_VERSION", &version);

    let Ok(child) = cmd.spawn() else {
        if pending_health {
            if let Ok(Some(rolled)) = rollback_before_target_executed(&install_dir, now_ms()) {
                win_native::update_uninstall_display_version(
                    &install_dir,
                    Some(&rolled),
                    &rolled.active_version,
                );
                relaunch_intact_previous(&install_dir, &args);
            }
        }
        return ExitCode::from(1);
    };

    // CLI probes need the actual Electron exit status and inherited output handles.
    if env::var_os("ELECTRON_RUN_AS_NODE").as_deref() == Some(std::ffi::OsStr::new("1")) {
        let mut node = child;
        return match node.wait() {
            Ok(status) if status.success() => ExitCode::SUCCESS,
            _ => ExitCode::FAILURE,
        };
    }

    if pending_health {
        let state_dir = resolve_state_dir(&args);
        monitor_pending_health(
            &install_dir,
            state_dir.as_deref(),
            child,
            &args,
            None,
            &mut None,
        );
    }

    ExitCode::SUCCESS
}
