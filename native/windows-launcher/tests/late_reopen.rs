// Exercise the launcher command and competing observers on the Unix CI host.
// The synthetic Electron executable records its launch and adopts the session.
#![cfg(unix)]
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    process::Command,
    thread,
    time::{Duration, Instant},
};

#[test]
fn two_observers_reopen_one_committed_target() {
    let root = std::env::temp_dir().join(format!(
        "scient-reopen-{}-{}",
        std::process::id(),
        scient_win_launcher::now_ms()
    ));
    let slot = root.join("releases/app-1.1.0");
    fs::create_dir_all(slot.join("resources")).unwrap();
    fs::write(slot.join("resources/app.asar"), "test").unwrap();
    fs::write(
        root.join("current.json"),
        r#"{"schemaVersion":1,"activeVersion":"1.1.0"}"#,
    )
    .unwrap();
    let exe = slot.join("Scient.exe");
    fs::write(
        &exe,
        r#"#!/bin/sh
if [ "$ELECTRON_RUN_AS_NODE" = 1 ]; then echo "$SCIENT_ACTIVE_VERSION"; exit 0; fi
echo "$SCIENT_ACTIVE_VERSION" >> "$SCIENT_INSTALL_DIR/started"
echo '{"stage":"launching","newAppPid":12}' > "$SCIENT_INSTALL_DIR/session.json"
"#,
    )
    .unwrap();
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o700)).unwrap();
    let session = root.join("session.json");
    fs::write(&session, r#"{"stage":"installing","ownerPid":999999,"attemptId":"a","targetVersion":"1.1.0","explicitReopenRequested":true,"installerWillRelaunch":false}"#).unwrap();
    let mut launcher = Command::new(env!("CARGO_BIN_EXE_scient-win-launcher"));
    launcher
        .arg(format!("--install-dir={}", root.display()))
        .env("SCIENT_NEXT_HOME", root.join("home"));
    let probe = launcher.env("ELECTRON_RUN_AS_NODE", "1").output().unwrap();
    assert!(probe.status.success());
    assert_eq!(probe.stdout, b"1.1.0\n");
    launcher
        .env_remove("ELECTRON_RUN_AS_NODE")
        .arg(format!("--scient-show-progress={}", session.display()));
    let mut children = [launcher.spawn().unwrap(), launcher.spawn().unwrap()];
    let start = Instant::now();
    for child in &mut children {
        while child.try_wait().unwrap().is_none() {
            if start.elapsed() > Duration::from_secs(5) {
                let _ = child.kill();
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
    assert!(children
        .iter_mut()
        .all(|child| child.wait().unwrap().success()));
    assert_eq!(fs::read_to_string(root.join("started")).unwrap(), "1.1.0\n");
    fs::remove_dir_all(root).unwrap();
}
