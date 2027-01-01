//! SCIENT-OWNED: Stable Windows launcher and atomic versioned-release pointer state machine.
//! Preserves `$INSTDIR\Scient.exe` across updates so Start Menu shortcuts, Desktop shortcuts,
//! taskbar pins, `.scic` file associations, protocol handlers, and ACLs stay intact while
//! activating pre-unpacked `$INSTDIR\app-<version>\` payloads in milliseconds.

use std::cmp::Ordering;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const CURRENT_POINTER_FILE: &str = "current.json";
pub const CURRENT_POINTER_BACKUP_FILE: &str = "current.json.bak";
pub const STAGING_DIR: &str = "staging";
pub const STAGE_RECEIPT_FILE: &str = "stage-receipt.json";
pub const ACTIVATED_MARKER_FILE: &str = ".scient-activated";
pub const MIGRATION_GUARD_FILE: &str = "database-migration-version.json";
pub const SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE: i32 = 76;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleasePointer {
    pub schema_version: u32,
    pub active_version: String,
    pub previous_version: Option<String>,
    pub pending_health_version: Option<String>,
    pub rolled_back_from: Option<String>,
    pub activated_at_ms: u64,
    pub launcher_version: u32,
    pub uninstall_registry_key: Option<String>,
    pub install_scope: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationGuard {
    pub written_by_version: String,
    pub incompatible_below_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionSnapshot {
    pub attempt_id: String,
    pub owner_pid: u32,
    pub progress_helper_pid: Option<u32>,
    pub helper_pid: Option<u32>,
    pub installer_will_relaunch: bool,
    pub stage: String,
    pub target_version: String,
    pub reopen_after_install: bool,
    pub visible_progress: bool,
    pub preserve_quiet_relaunch: bool,
    pub explicit_reopen_requested: bool,
    pub detail: Option<String>,
    pub error_message: Option<String>,
    pub new_app_pid: Option<u32>,
    pub stage_started_at: u64,
    pub expires_at: u64,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Validates a semantic release version folder component so it cannot traverse outside the installation.
pub fn is_safe_version_component(version: &str) -> bool {
    if version.is_empty() || version.len() > 64 {
        return false;
    }
    if version.contains("..") || version.contains('/') || version.contains('\\') {
        return false;
    }
    version
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b'+')
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Vec<String>,
}

fn parse_semver(raw: &str) -> Option<ParsedSemver> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let without_build = trimmed.split('+').next()?;
    let (core, pre) = match without_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (without_build, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let prerelease = pre
        .map(|p| p.split('.').map(|s| s.to_string()).collect())
        .unwrap_or_default();
    Some(ParsedSemver {
        major,
        minor,
        patch,
        prerelease,
    })
}

/// Proper SemVer 2.0 comparison (`0.6.10` > `0.6.9`, release > prerelease).
pub fn compare_semver(a: &str, b: &str) -> Ordering {
    match (parse_semver(a), parse_semver(b)) {
        (Some(pa), Some(pb)) => {
            let core = (pa.major, pa.minor, pa.patch).cmp(&(pb.major, pb.minor, pb.patch));
            if core != Ordering::Equal {
                return core;
            }
            match (pa.prerelease.is_empty(), pb.prerelease.is_empty()) {
                (true, true) => Ordering::Equal,
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                (false, false) => {
                    for (ia, ib) in pa.prerelease.iter().zip(pb.prerelease.iter()) {
                        let cmp = match (ia.parse::<u64>(), ib.parse::<u64>()) {
                            (Ok(na), Ok(nb)) => na.cmp(&nb),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => ia.cmp(ib),
                        };
                        if cmp != Ordering::Equal {
                            return cmp;
                        }
                    }
                    pa.prerelease.len().cmp(&pb.prerelease.len())
                }
            }
        }
        _ => a.cmp(b),
    }
}

pub fn release_dir_for(install_dir: &Path, version: &str) -> Option<PathBuf> {
    if !is_safe_version_component(version) {
        return None;
    }
    let dir = install_dir.join(format!("app-{version}"));
    if dir.components().any(|c| matches!(c, Component::ParentDir)) {
        return None;
    }
    Some(dir)
}

pub fn release_executable_for(install_dir: &Path, version: &str) -> Option<PathBuf> {
    let dir = release_dir_for(install_dir, version)?;
    // The installer may have been stopped between the two directory
    // renames of a same-version repair. The old app is still complete.
    let backup = install_dir.join(format!(".scient-repair-{version}"));
    if !dir.exists() && backup.join(ACTIVATED_MARKER_FILE).is_file() {
        return Some(backup.join("Scient.exe"));
    }
    Some(dir.join("Scient.exe"))
}

pub fn escape_json_str(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

pub fn serialize_pointer(ptr: &ReleasePointer) -> String {
    let mut fields = vec![
        format!("\"schemaVersion\":{}", ptr.schema_version),
        format!(
            "\"activeVersion\":\"{}\"",
            escape_json_str(&ptr.active_version)
        ),
    ];
    if let Some(prev) = &ptr.previous_version {
        fields.push(format!("\"previousVersion\":\"{}\"", escape_json_str(prev)));
    }
    if let Some(pending) = &ptr.pending_health_version {
        fields.push(format!(
            "\"pendingHealthVersion\":\"{}\"",
            escape_json_str(pending)
        ));
    }
    if let Some(rolled) = &ptr.rolled_back_from {
        fields.push(format!(
            "\"rolledBackFrom\":\"{}\"",
            escape_json_str(rolled)
        ));
    }
    fields.push(format!("\"activatedAt\":{}", ptr.activated_at_ms));
    fields.push(format!("\"launcherVersion\":{}", ptr.launcher_version));
    if let Some(key) = &ptr.uninstall_registry_key {
        fields.push(format!(
            "\"uninstallRegistryKey\":\"{}\"",
            escape_json_str(key)
        ));
    }
    if let Some(scope) = &ptr.install_scope {
        fields.push(format!("\"installScope\":\"{}\"", escape_json_str(scope)));
    }
    format!("{{{}}}\n", fields.join(","))
}

pub fn extract_json_string(raw: &str, key: &str) -> Option<String> {
    let pattern = format!("\"{key}\"");
    let start = raw.find(&pattern)?;
    let rest = &raw[start + pattern.len()..];
    let colon = rest.find(':')?;
    let after_colon = rest[colon + 1..].trim_start();
    if !after_colon.starts_with('"') {
        return None;
    }
    let mut chars = after_colon[1..].chars();
    let mut value = String::new();
    while let Some(ch) = chars.next() {
        match ch {
            '"' => return Some(value),
            '\\' => {
                let escaped = chars.next()?;
                match escaped {
                    '"' => value.push('"'),
                    '\\' => value.push('\\'),
                    'n' => value.push('\n'),
                    'r' => value.push('\r'),
                    't' => value.push('\t'),
                    other => value.push(other),
                }
            }
            other => value.push(other),
        }
    }
    None
}

pub fn extract_json_u64(raw: &str, key: &str) -> Option<u64> {
    let pattern = format!("\"{key}\"");
    let start = raw.find(&pattern)?;
    let rest = &raw[start + pattern.len()..];
    let colon = rest.find(':')?;
    let digits: String = rest[colon + 1..]
        .trim_start()
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse().ok()
    }
}

pub fn extract_json_bool(raw: &str, key: &str) -> Option<bool> {
    let pattern = format!("\"{key}\"");
    let start = raw.find(&pattern)?;
    let rest = &raw[start + pattern.len()..];
    let colon = rest.find(':')?;
    let after = rest[colon + 1..].trim_start();
    if after.starts_with("true") {
        Some(true)
    } else if after.starts_with("false") {
        Some(false)
    } else {
        None
    }
}

pub fn parse_pointer(raw: &str) -> Option<ReleasePointer> {
    let schema_version = extract_json_u64(raw, "schemaVersion")? as u32;
    if schema_version != 1 {
        return None;
    }
    let active_version = extract_json_string(raw, "activeVersion")?;
    if !is_safe_version_component(&active_version) {
        return None;
    }
    let previous_version =
        extract_json_string(raw, "previousVersion").filter(|v| is_safe_version_component(v));
    let pending_health_version =
        extract_json_string(raw, "pendingHealthVersion").filter(|v| is_safe_version_component(v));
    let rolled_back_from =
        extract_json_string(raw, "rolledBackFrom").filter(|v| is_safe_version_component(v));
    let activated_at_ms = extract_json_u64(raw, "activatedAt").unwrap_or(0);
    let launcher_version = extract_json_u64(raw, "launcherVersion").unwrap_or(1) as u32;
    let uninstall_registry_key =
        extract_json_string(raw, "uninstallRegistryKey").filter(|s| !s.is_empty());
    let install_scope = extract_json_string(raw, "installScope").filter(|s| !s.is_empty());
    Some(ReleasePointer {
        schema_version,
        active_version,
        previous_version,
        pending_health_version,
        rolled_back_from,
        activated_at_ms,
        launcher_version,
        uninstall_registry_key,
        install_scope,
    })
}

pub fn read_pointer(install_dir: &Path) -> Option<ReleasePointer> {
    if let Ok(raw) = fs::read_to_string(install_dir.join(CURRENT_POINTER_FILE)) {
        if let Some(ptr) = parse_pointer(&raw) {
            return Some(ptr);
        }
    }
    if let Ok(raw) = fs::read_to_string(install_dir.join(CURRENT_POINTER_BACKUP_FILE)) {
        if let Some(ptr) = parse_pointer(&raw) {
            return Some(ptr);
        }
    }
    None
}

/// Writes `current.json` (and `current.json.bak`) atomically with retry backoff for AV locks.
pub fn write_pointer_atomic(install_dir: &Path, ptr: &ReleasePointer) -> io::Result<()> {
    let target = install_dir.join(CURRENT_POINTER_FILE);
    let backup = install_dir.join(CURRENT_POINTER_BACKUP_FILE);
    let tmp = install_dir.join(format!("{CURRENT_POINTER_FILE}.{}.tmp", std::process::id()));
    let content = serialize_pointer(ptr);

    if target.is_file() {
        let _ = fs::copy(&target, &backup);
    }
    fs::write(&tmp, &content)?;

    let backoffs_ms = [50_u64, 150, 350, 750, 1500, 2500];
    let mut last_err: Option<io::Error> = None;
    for (idx, delay) in backoffs_ms.iter().enumerate() {
        match fs::rename(&tmp, &target) {
            Ok(()) => {
                let _ = fs::write(&backup, &content);
                return Ok(());
            }
            Err(err) => {
                if target.exists() && fs::copy(&tmp, &target).is_ok() {
                    let _ = fs::remove_file(&tmp);
                    let _ = fs::write(&backup, &content);
                    return Ok(());
                }
                last_err = Some(err);
                if idx + 1 < backoffs_ms.len() {
                    thread::sleep(Duration::from_millis(*delay));
                }
            }
        }
    }
    let _ = fs::remove_file(&tmp);
    Err(last_err.unwrap_or_else(|| io::Error::other("Failed to replace current.json")))
}

/// Recovers a valid target release if `current.json` was lost or corrupted during a power outage.
/// NEVER picks an uncommitted staged folder — only releases carrying `.scient-activated`, sorted
/// by real SemVer order (`0.6.10` > `0.6.9`).
pub fn resolve_launch_target(install_dir: &Path) -> Option<(String, PathBuf)> {
    if let Some(ptr) = read_pointer(install_dir) {
        if let Some(exe) = release_executable_for(install_dir, &ptr.active_version) {
            if exe.is_file() {
                return Some((ptr.active_version, exe));
            }
        }
        if let Some(prev) = &ptr.previous_version {
            if let Some(exe) = release_executable_for(install_dir, prev) {
                if exe.is_file() {
                    return Some((prev.clone(), exe));
                }
            }
        }
    }

    // Power-loss fallback: scan `app-*` and consider ONLY committed releases
    // (those containing `.scient-activated`, `Scient.exe`, and `resources/app.asar`).
    let entries = fs::read_dir(install_dir).ok()?;
    let mut candidates: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        let Some(version) = name_str
            .strip_prefix("app-")
            .or_else(|| name_str.strip_prefix(".scient-repair-"))
        else {
            continue;
        };
        if !is_safe_version_component(version) {
            continue;
        }
        let dir = entry.path();
        if name_str.starts_with(".scient-repair-")
            && release_dir_for(install_dir, version)?.exists()
        {
            continue;
        }
        let marker = dir.join(ACTIVATED_MARKER_FILE);
        let exe = dir.join("Scient.exe");
        let asar = dir.join("resources").join("app.asar");
        if marker.is_file() && exe.is_file() && asar.is_file() {
            candidates.push((version.to_string(), exe));
        }
    }
    candidates.sort_by(|a, b| compare_semver(&a.0, &b.0));
    candidates.pop()
}

/// Electron 44 can leave real ASAR files in what it thinks are directories.
/// Only remove the two extraction trees made by WindowsUpdateStaging, even in
/// a shared folder. No ancestor below the install root may redirect cleanup.
pub fn clear_legacy_staging(root: &Path) {
    fn plain_dir(path: &Path) -> bool {
        let Ok(meta) = path.symlink_metadata() else {
            return false;
        };
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return false;
            }
        }
        meta.is_dir()
    }

    let releases = root.join("releases");
    let staging = releases.join(STAGING_DIR);
    if !plain_dir(root) || !plain_dir(&releases) || !plain_dir(&staging) {
        return;
    }
    let Ok(entries) = fs::read_dir(&staging) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some((version, hash)) = name
            .to_str()
            .and_then(|s| s.strip_prefix("app-"))
            .and_then(|s| s.rsplit_once('-'))
        else {
            continue;
        };
        if !is_safe_version_component(version)
            || parse_semver(version).is_none()
            || hash.len() != 12
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
            || !plain_dir(&entry.path())
        {
            continue;
        }
        for part in ["outer", "payload"] {
            let tree = entry.path().join(part);
            if plain_dir(&tree) {
                // remove_dir_all does not follow links inside the tree.
                let _ = fs::remove_dir_all(tree);
            }
        }
        let _ = fs::remove_dir(entry.path());
    }
    let _ = fs::remove_dir(staging);
}

/// Activates a pre-staged and verified release atomically by marking `.scient-activated`
/// and advancing `current.json`, preserving uninstall registry metadata.
pub fn activate_staged_release(
    install_dir: &Path,
    target_version: &str,
    now: u64,
) -> io::Result<ReleasePointer> {
    let target_dir = release_dir_for(install_dir, target_version)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Unsafe target version"))?;
    let target_exe = target_dir.join("Scient.exe");
    let target_asar = target_dir.join("resources").join("app.asar");
    let target_update_yml = target_dir.join("resources").join("app-update.yml");
    if !target_exe.is_file() || !target_asar.is_file() || !target_update_yml.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "Staged release payload is incomplete (missing Scient.exe, resources/app.asar, or resources/app-update.yml)",
        ));
    }

    let existing = read_pointer(install_dir);
    let previous = existing
        .as_ref()
        .map(|p| p.active_version.clone())
        .filter(|v| v != target_version);

    fs::write(target_dir.join(ACTIVATED_MARKER_FILE), target_version)?;

    let next = ReleasePointer {
        schema_version: 1,
        active_version: target_version.to_string(),
        previous_version: previous,
        pending_health_version: Some(target_version.to_string()),
        rolled_back_from: None,
        activated_at_ms: now,
        launcher_version: existing.as_ref().map(|p| p.launcher_version).unwrap_or(1),
        uninstall_registry_key: existing
            .as_ref()
            .and_then(|p| p.uninstall_registry_key.clone()),
        install_scope: existing.as_ref().and_then(|p| p.install_scope.clone()),
    };
    write_pointer_atomic(install_dir, &next)?;
    Ok(next)
}

/// Decides whether rolling back from a crashed `target_version` to `previous_version` is safe.
/// FAILS CLOSED unless migration guard explicitly proves `previous_version >= incompatibleBelowVersion`.
pub fn can_safely_roll_back(
    ptr: &ReleasePointer,
    exit_code: i32,
    migration_guard: Option<&MigrationGuard>,
) -> bool {
    if exit_code == SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE {
        return false;
    }
    let Some(pending) = &ptr.pending_health_version else {
        return false;
    };
    if pending != &ptr.active_version {
        return false;
    }
    let Some(prev) = &ptr.previous_version else {
        return false;
    };
    let Some(guard) = migration_guard else {
        return false;
    };
    let Some(min_version) = &guard.incompatible_below_version else {
        return false;
    };
    if guard.written_by_version != ptr.active_version
        || parse_semver(&ptr.active_version).is_none()
        || parse_semver(prev).is_none()
        || parse_semver(min_version).is_none()
    {
        return false;
    }
    compare_semver(prev, min_version) != Ordering::Less
}

/// Rolls back `current.json` to `previous_version` ONLY when `can_safely_roll_back` proves it safe.
pub fn rollback_to_previous(
    install_dir: &Path,
    exit_code: i32,
    migration_guard: Option<&MigrationGuard>,
    now: u64,
) -> io::Result<Option<ReleasePointer>> {
    let Some(ptr) = read_pointer(install_dir) else {
        return Ok(None);
    };
    if !can_safely_roll_back(&ptr, exit_code, migration_guard) {
        return Ok(None);
    }
    apply_rollback_pointer(install_dir, &ptr, now)
}

/// Rolls back `current.json` when `Command::spawn()` failed BEFORE any target process executed
/// (so no database migration code could possibly have run).
pub fn rollback_before_target_executed(
    install_dir: &Path,
    now: u64,
) -> io::Result<Option<ReleasePointer>> {
    let Some(ptr) = read_pointer(install_dir) else {
        return Ok(None);
    };
    if ptr.pending_health_version.as_deref() != Some(ptr.active_version.as_str()) {
        return Ok(None);
    }
    apply_rollback_pointer(install_dir, &ptr, now)
}

fn apply_rollback_pointer(
    install_dir: &Path,
    ptr: &ReleasePointer,
    now: u64,
) -> io::Result<Option<ReleasePointer>> {
    let Some(prev) = ptr.previous_version.clone() else {
        return Ok(None);
    };
    let Some(prev_exe) = release_executable_for(install_dir, &prev) else {
        return Ok(None);
    };
    if !prev_exe.is_file() {
        return Ok(None);
    }
    let rolled = ReleasePointer {
        schema_version: 1,
        active_version: prev,
        previous_version: None,
        pending_health_version: None,
        rolled_back_from: Some(ptr.active_version.clone()),
        activated_at_ms: now,
        launcher_version: ptr.launcher_version,
        uninstall_registry_key: ptr.uninstall_registry_key.clone(),
        install_scope: ptr.install_scope.clone(),
    };
    write_pointer_atomic(install_dir, &rolled)?;
    Ok(Some(rolled))
}

pub fn read_migration_guard(state_dir: &Path) -> Option<MigrationGuard> {
    let raw = fs::read_to_string(state_dir.join(MIGRATION_GUARD_FILE)).ok()?;
    // Only accept the complete, canonical record emitted by Sqlite.writeMigrationGuard.
    let writer = extract_json_string(&raw, "writtenByAppVersion")?;
    let head = extract_json_u64(&raw, "highestAppliedMigration")?;
    let floor = extract_json_string(&raw, "incompatibleBelowVersion")?;
    let canonical = format!(
        r#"{{"schemaVersion":1,"writtenByAppVersion":"{writer}","highestAppliedMigration":{head},"incompatibleBelowVersion":"{floor}"}}"#
    );
    if raw.trim() != canonical
        || !is_safe_version_component(&writer)
        || !is_safe_version_component(&floor)
    {
        return None;
    }
    Some(MigrationGuard {
        written_by_version: writer,
        incompatible_below_version: Some(floor),
    })
}

pub fn read_session_snapshot(session_path: &Path) -> Option<SessionSnapshot> {
    let raw = fs::read_to_string(session_path).ok()?;
    Some(SessionSnapshot {
        attempt_id: extract_json_string(&raw, "attemptId").unwrap_or_default(),
        owner_pid: extract_json_u64(&raw, "ownerPid").unwrap_or(0) as u32,
        progress_helper_pid: extract_json_u64(&raw, "progressHelperPid").map(|v| v as u32),
        helper_pid: extract_json_u64(&raw, "helperPid").map(|v| v as u32),
        installer_will_relaunch: extract_json_bool(&raw, "installerWillRelaunch").unwrap_or(false),
        stage: extract_json_string(&raw, "stage").unwrap_or_else(|| "installing".to_string()),
        target_version: extract_json_string(&raw, "targetVersion").unwrap_or_default(),
        reopen_after_install: extract_json_bool(&raw, "reopenAfterInstall").unwrap_or(true),
        visible_progress: extract_json_bool(&raw, "visibleProgress").unwrap_or(false),
        preserve_quiet_relaunch: extract_json_bool(&raw, "preserveQuietRelaunch").unwrap_or(false),
        explicit_reopen_requested: extract_json_bool(&raw, "explicitReopenRequested")
            .unwrap_or(false),
        detail: extract_json_string(&raw, "detail"),
        error_message: extract_json_string(&raw, "errorMessage"),
        new_app_pid: extract_json_u64(&raw, "newAppPid").map(|v| v as u32),
        stage_started_at: extract_json_u64(&raw, "stageStartedAt").unwrap_or(0),
        expires_at: extract_json_u64(&raw, "expiresAt").unwrap_or(0),
    })
}

/// Replaces or inserts a string/number field in a flat JSON object cleanly so helper progress
/// updates preserve `pendingActivations` and `explicitReopenRequested` written by other processes.
fn patch_json_session(raw: &str, stage: &str, now: u64, error_message: Option<&str>) -> String {
    let trimmed = raw.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        let mut fields = vec![
            "\"schemaVersion\":1".to_string(),
            format!("\"stage\":\"{}\"", escape_json_str(stage)),
            format!("\"updatedAt\":{now}"),
            format!("\"progressUpdatedAt\":{now}"),
        ];
        if let Some(msg) = error_message {
            fields.push(format!("\"errorMessage\":\"{}\"", escape_json_str(msg)));
        }
        return format!("{{{}}}\n", fields.join(","));
    }

    // Replace existing stage/updatedAt/progressUpdatedAt fields or append before final '}'.
    let mut out = trimmed.to_string();
    for (key, replacement) in [
        ("stage", format!("\"stage\":\"{}\"", escape_json_str(stage))),
        ("updatedAt", format!("\"updatedAt\":{now}")),
        ("progressUpdatedAt", format!("\"progressUpdatedAt\":{now}")),
    ] {
        out = replace_or_insert_json_field(&out, key, &replacement);
    }
    if let Some(msg) = error_message {
        out = replace_or_insert_json_field(
            &out,
            "errorMessage",
            &format!("\"errorMessage\":\"{}\"", escape_json_str(msg)),
        );
    }
    format!("{out}\n")
}

fn replace_or_insert_json_field(json: &str, key: &str, replacement: &str) -> String {
    let pattern = format!("\"{key}\":");
    if let Some(idx) = json.find(&pattern) {
        let value_start = idx + pattern.len();
        let bytes = json.as_bytes();
        let mut end = value_start;
        while end < bytes.len() && bytes[end].is_ascii_whitespace() {
            end += 1;
        }
        if end < bytes.len() && bytes[end] == b'"' {
            end += 1;
            while end < bytes.len() {
                if bytes[end] == b'\\' {
                    end += 2;
                    continue;
                }
                if bytes[end] == b'"' {
                    end += 1;
                    break;
                }
                end += 1;
            }
        } else {
            while end < bytes.len() && bytes[end] != b',' && bytes[end] != b'}' {
                end += 1;
            }
        }
        let mut next = String::with_capacity(json.len() + replacement.len());
        next.push_str(&json[..idx]);
        next.push_str(replacement);
        next.push_str(&json[end..]);
        return next;
    }
    let body = json.trim_end_matches('}');
    if body.trim().ends_with('{') {
        format!("{body}{replacement}}}")
    } else {
        format!("{body},{replacement}}}")
    }
}

// Share Electron's exclusive .lock across the read and replacement, including a
// fallback observer claiming a late reopen. Never write an unlocked stale snapshot.
struct SessionLock(PathBuf);
impl Drop for SessionLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn lock_session(path: &Path) -> Option<SessionLock> {
    let mut name = path.as_os_str().to_owned();
    name.push(".lock");
    let lock = PathBuf::from(name);
    let started = std::time::Instant::now();
    while started.elapsed() < Duration::from_millis(350) {
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock)
        {
            Ok(_) => return Some(SessionLock(lock)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                if fs::metadata(&lock)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(5))
                {
                    let _ = fs::remove_file(&lock);
                }
                thread::sleep(Duration::from_millis(12));
            }
            // Windows can briefly deny creation while a previous lock is being removed.
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                thread::sleep(Duration::from_millis(12));
            }
            Err(_) => return None,
        }
    }
    None
}

fn patch_stage_locked(
    session_path: &Path,
    stage: &str,
    now: u64,
    error_message: Option<&str>,
) -> bool {
    let Ok(raw) = fs::read_to_string(session_path) else {
        return false;
    };
    let next = patch_json_session(&raw, stage, now, error_message);
    let tmp = session_path.with_extension(format!("{}.tmp", std::process::id()));
    if fs::write(&tmp, next).is_ok() {
        for _ in 0..4 {
            if fs::rename(&tmp, session_path).is_ok() {
                return true;
            }
            thread::sleep(Duration::from_millis(12));
        }
        let _ = fs::remove_file(&tmp);
    }
    false
}

pub fn update_session_stage_atomic(
    session_path: &Path,
    stage: &str,
    now: u64,
    error_message: Option<&str>,
) {
    let Some(_lock) = lock_session(session_path) else {
        return;
    };
    patch_stage_locked(session_path, stage, now, error_message);
}

/// Return false only for a late reopen request. Cleanup is best effort and never grants
/// permission to launch. On lock contention we can still read the last atomic snapshot.
pub fn finish_silent_install(path: &Path) -> bool {
    let lock = lock_session(path);
    if read_session_snapshot(path)
        .is_some_and(|s| s.reopen_after_install || s.explicit_reopen_requested)
    {
        return false;
    }
    if lock.is_some() {
        let _ = fs::remove_file(path);
    }
    true
}

/// A launch of the previous app would otherwise be intercepted for three minutes.
/// Only the matching NSIS handoff can fail here. Keep queued files and links for startup.
pub fn fail_installer_session(path: &Path, version: &str) {
    let Some(_lock) = lock_session(path) else {
        return;
    };
    if read_session_snapshot(path).is_some_and(|s| {
        s.stage == "installing"
            && s.target_version == version
            && s.new_app_pid.is_none()
            && s.helper_pid.is_none()
    }) {
        patch_stage_locked(path, "failed", now_ms(), None);
    }
}

/// NSIS writes the pointer after copying the complete payload. Never use the
/// previous-release recovery path for an explicit reopen during installation.
pub fn installed_target(root: &Path, target: &str) -> Option<PathBuf> {
    let pointer = parse_pointer(&fs::read_to_string(root.join(CURRENT_POINTER_FILE)).ok()?)?;
    if pointer.active_version != target || root.join("Scient.exe.launcher.tmp").exists() {
        return None;
    }
    let dir = release_dir_for(root, target)?;
    let exe = dir.join("Scient.exe");
    (exe.is_file() && dir.join("resources/app.asar").is_file()).then_some(exe)
}

pub fn claim_fallback_reopen(path: &Path, attempt: &str) -> bool {
    let Some(_lock) = lock_session(path) else {
        return false;
    };
    let Some(s) = read_session_snapshot(path) else {
        return false;
    };
    s.attempt_id == attempt
        && s.stage == "installing"
        && s.explicit_reopen_requested
        && !s.installer_will_relaunch
        && s.new_app_pid.is_none()
        && s.helper_pid.is_none()
        && patch_stage_locked(path, "launching", now_ms(), None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(name: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, AtomicOrdering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "scient-launcher-test-{name}-{}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_release(install_dir: &Path, version: &str, activated: bool) {
        let dir = release_dir_for(install_dir, version).unwrap();
        fs::create_dir_all(dir.join("resources")).unwrap();
        fs::write(dir.join("Scient.exe"), format!("exe-{version}")).unwrap();
        fs::write(dir.join("resources").join("app.asar"), "asar").unwrap();
        fs::write(
            dir.join("resources").join("app-update.yml"),
            "provider: github\n",
        )
        .unwrap();
        if activated {
            fs::write(dir.join(ACTIVATED_MARKER_FILE), version).unwrap();
        }
    }

    #[test]
    fn interrupted_repair_starts_the_intact_release() {
        let root = temp_dir("repair");
        seed_release(&root, "1.2.3", true);
        activate_staged_release(&root, "1.2.3", now_ms()).unwrap();
        let old = root.join(".scient-repair-1.2.3");
        fs::rename(root.join("app-1.2.3"), &old).unwrap();
        fs::create_dir(root.join(".scient-installing")).unwrap();
        assert_eq!(
            resolve_launch_target(&root).unwrap().1,
            old.join("Scient.exe")
        );
        seed_release(&root, "1.2.3", true);
        assert_eq!(
            resolve_launch_target(&root).unwrap().1,
            root.join("app-1.2.3/Scient.exe")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn compares_semver_numerically_not_lexically() {
        assert_eq!(compare_semver("0.6.10", "0.6.9"), Ordering::Greater);
        assert_eq!(compare_semver("0.6.9", "0.6.10"), Ordering::Less);
        assert_eq!(compare_semver("0.6.10", "0.6.10-beta.1"), Ordering::Greater);
        assert_eq!(
            compare_semver("0.6.10-beta.10", "0.6.10-beta.2"),
            Ordering::Greater
        );
    }

    #[test]
    fn activates_preserves_uninstall_metadata_and_recovers_only_committed_semver_newest() {
        let dir = temp_dir("semver-recovery");
        seed_release(&dir, "0.6.9", true);
        seed_release(&dir, "0.6.10", true);
        // Uncommitted staged version 0.6.99 (no .scient-activated marker!) must NEVER be picked.
        seed_release(&dir, "0.6.99", false);

        // Seed initial pointer with Uninstall registry key & install scope.
        let initial = ReleasePointer {
            schema_version: 1,
            active_version: "0.6.9".to_string(),
            previous_version: None,
            pending_health_version: None,
            rolled_back_from: None,
            activated_at_ms: 100,
            launcher_version: 1,
            uninstall_registry_key: Some("{12345678-ABCD-EF00-1111-222233334444}".to_string()),
            install_scope: Some("perUser".to_string()),
        };
        write_pointer_atomic(&dir, &initial).unwrap();

        let activated = activate_staged_release(&dir, "0.6.10", 200).unwrap();
        assert_eq!(activated.active_version, "0.6.10");
        assert_eq!(activated.previous_version.as_deref(), Some("0.6.9"));
        assert_eq!(
            activated.uninstall_registry_key.as_deref(),
            Some("{12345678-ABCD-EF00-1111-222233334444}")
        );
        assert_eq!(activated.install_scope.as_deref(), Some("perUser"));

        // Corrupt both current.json and current.json.bak to simulate power loss.
        fs::write(dir.join(CURRENT_POINTER_FILE), "{corrupted").unwrap();
        fs::remove_file(dir.join(CURRENT_POINTER_BACKUP_FILE)).unwrap();

        // Must pick 0.6.10 (NOT 0.6.9 lexically and NOT uncommitted 0.6.99!).
        let (ver, _) = resolve_launch_target(&dir).unwrap();
        assert_eq!(ver, "0.6.10");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fails_closed_on_missing_or_incompatible_migration_guard_and_allows_proven_compatible() {
        let dir = temp_dir("fail-closed-rollback");
        seed_release(&dir, "0.6.9", true);
        seed_release(&dir, "0.6.10", false);

        activate_staged_release(&dir, "0.6.9", 100).unwrap();
        activate_staged_release(&dir, "0.6.10", 200).unwrap();

        // 1) Missing migration guard -> FAIL CLOSED (no rollback!).
        let blocked_missing = rollback_to_previous(&dir, 1, None, 250).unwrap();
        assert!(blocked_missing.is_none());
        assert_eq!(read_pointer(&dir).unwrap().active_version, "0.6.10");

        // 2) Guard missing incompatibleBelowVersion -> FAIL CLOSED.
        let guard_no_floor = MigrationGuard {
            written_by_version: "0.6.10".to_string(),
            incompatible_below_version: None,
        };
        let blocked_no_floor = rollback_to_previous(&dir, 1, Some(&guard_no_floor), 260).unwrap();
        assert!(blocked_no_floor.is_none());

        // 3) Guard says incompatible below 0.6.10 -> previous 0.6.9 BLOCKED.
        let guard_incompatible = MigrationGuard {
            written_by_version: "0.6.10".to_string(),
            incompatible_below_version: Some("0.6.10".to_string()),
        };
        let blocked_incompat =
            rollback_to_previous(&dir, 1, Some(&guard_incompatible), 270).unwrap();
        assert!(blocked_incompat.is_none());

        let stale = MigrationGuard {
            written_by_version: "0.6.9".to_string(),
            incompatible_below_version: Some("0.6.0".to_string()),
        };
        assert!(rollback_to_previous(&dir, 1, Some(&stale), 275)
            .unwrap()
            .is_none());
        let record = r#"{"schemaVersion":1,"writtenByAppVersion":"0.6.10","highestAppliedMigration":42,"incompatibleBelowVersion":"0.6.0"}"#;
        fs::write(dir.join(MIGRATION_GUARD_FILE), record.trim_end_matches('}')).unwrap();
        assert!(read_migration_guard(&dir).is_none());
        fs::write(dir.join(MIGRATION_GUARD_FILE), record).unwrap();
        // 4) Guard proves previous 0.6.9 >= 0.6.0 -> rollback ALLOWED!
        let guard_compatible = read_migration_guard(&dir).unwrap();
        let rolled = rollback_to_previous(&dir, 1, Some(&guard_compatible), 280).unwrap();
        assert!(rolled.is_some());
        let ptr = rolled.unwrap();
        assert_eq!(ptr.active_version, "0.6.9");
        assert_eq!(ptr.rolled_back_from.as_deref(), Some("0.6.10"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn allows_pre_spawn_rollback_before_any_target_code_executes() {
        let dir = temp_dir("pre-spawn-rollback");
        seed_release(&dir, "0.6.9", true);
        seed_release(&dir, "0.6.10", false);
        activate_staged_release(&dir, "0.6.9", 100).unwrap();
        activate_staged_release(&dir, "0.6.10", 200).unwrap();

        let rolled = rollback_before_target_executed(&dir, 250).unwrap();
        assert!(rolled.is_some());
        assert_eq!(rolled.unwrap().active_version, "0.6.9");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_path_traversal_and_incomplete_staged_payloads() {
        let dir = temp_dir("security");
        assert!(!is_safe_version_component("../evil"));
        assert!(!is_safe_version_component("0.6.10\\..\\bad"));
        assert!(release_dir_for(&dir, "../evil").is_none());
        assert!(activate_staged_release(&dir, "0.6.99", 100).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn silent_quit_does_not_treat_cleanup_errors_as_reopen_requests() {
        let root = temp_dir("quit-lock");
        let path = root.join("session.json");
        fs::write(&path, r#"{"reopenAfterInstall":false}"#).unwrap();
        let lock = lock_session(&path).unwrap();
        assert!(finish_silent_install(&path));
        assert!(path.exists());
        fs::write(
            &path,
            r#"{"reopenAfterInstall":false,"explicitReopenRequested":true}"#,
        )
        .unwrap();
        assert!(!finish_silent_install(&path));
        drop(lock);
        assert!(!finish_silent_install(&path));
        fs::write(&path, r#"{"reopenAfterInstall":false}"#).unwrap();
        assert!(finish_silent_install(&path));
        assert!(!path.exists());
        assert!(finish_silent_install(&root));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn fallback_reopen_requires_the_installed_target_and_a_single_claim() {
        let root = temp_dir("late-reopen");
        let path = root.join("session.json");
        seed_release(&root, "1.1.0", true);
        assert!(installed_target(&root, "1.1.0").is_none());
        fs::write(
            root.join(CURRENT_POINTER_FILE),
            r#"{"schemaVersion":1,"activeVersion":"1.1.0"}"#,
        )
        .unwrap();
        assert!(installed_target(&root, "1.0.0").is_none());
        assert!(installed_target(&root, "1.1.0").is_some());
        let raw = r#"{"attemptId":"a","stage":"installing","explicitReopenRequested":true,"installerWillRelaunch":true}"#;
        fs::write(&path, raw).unwrap();
        assert!(!claim_fallback_reopen(&path, "a"));
        fs::write(&path, raw.replace("true}", "false}")).unwrap();
        assert!(!finish_silent_install(&path));
        assert!(!claim_fallback_reopen(&path, "other"));
        assert!(claim_fallback_reopen(&path, "a"));
        assert!(!claim_fallback_reopen(&path, "a"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn session_stage_waits_for_an_activation_writer() {
        let root = temp_dir("session-lock");
        let path = root.join("session.json");
        fs::write(&path, r#"{"stage":"installing"}"#).unwrap();
        let lock = lock_session(&path).unwrap();
        let writer = path.clone();
        let handle =
            thread::spawn(move || update_session_stage_atomic(&writer, "launching", 500, None));
        thread::sleep(Duration::from_millis(50));
        fs::write(
            &path,
            r#"{"stage":"installing","explicitReopenRequested":true}"#,
        )
        .unwrap();
        drop(lock);
        handle.join().unwrap();
        let s = read_session_snapshot(&path).unwrap();
        assert_eq!(s.stage, "launching");
        assert!(s.explicit_reopen_requested);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn patches_session_stage_without_clobbering_pending_activations_or_reopen_flag() {
        let dir = temp_dir("session-patch");
        let path = dir.join("session.json");
        fs::write(
            &path,
            "{\"schemaVersion\":1,\"stage\":\"installing\",\"targetVersion\":\"0.6.10\",\"reopenAfterInstall\":true,\"explicitReopenRequested\":true,\"visibleProgress\":true,\"pendingActivations\":[{\"kind\":\"open-url\",\"value\":\"scient://thread/1\",\"receivedAt\":100}],\"updatedAt\":100,\"progressUpdatedAt\":100}\n",
        )
        .unwrap();

        update_session_stage_atomic(&path, "failed", 500, Some("Staged payload missing"));
        let raw = fs::read_to_string(&path).unwrap();
        assert!(raw.contains("scient://thread/1"));
        assert!(raw.contains("\"explicitReopenRequested\":true"));
        let snap = read_session_snapshot(&path).unwrap();
        assert_eq!(snap.stage, "failed");
        assert_eq!(
            snap.error_message.as_deref(),
            Some("Staged payload missing")
        );
        assert!(snap.reopen_after_install);
        assert!(snap.explicit_reopen_requested);

        let _ = fs::remove_dir_all(&dir);
    }
}
