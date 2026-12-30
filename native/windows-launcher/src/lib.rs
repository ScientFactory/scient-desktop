//! SCIENT-OWNED: Stable Windows launcher and atomic versioned-release pointer state machine.
//! Preserves `$INSTDIR\Scient.exe` across updates so Start Menu shortcuts, Desktop shortcuts,
//! taskbar pins, `.scic` file associations, protocol handlers, and ACLs stay intact while
//! activating pre-unpacked `$INSTDIR\releases\app-<version>\` payloads in milliseconds.

use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const CURRENT_POINTER_FILE: &str = "current.json";
pub const RELEASES_DIR: &str = "releases";
pub const STAGING_DIR: &str = "staging";
pub const STAGE_RECEIPT_FILE: &str = "stage-receipt.json";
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
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationGuard {
    pub written_by_version: String,
    pub incompatible_below_version: Option<String>,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Validates a semantic release version folder component so it cannot traverse outside `releases/`.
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

pub fn release_dir_for(install_dir: &Path, version: &str) -> Option<PathBuf> {
    if !is_safe_version_component(version) {
        return None;
    }
    let dir = install_dir
        .join(RELEASES_DIR)
        .join(format!("app-{version}"));
    // Reject any relative traversal components defensively.
    if dir.components().any(|c| matches!(c, Component::ParentDir)) {
        return None;
    }
    Some(dir)
}

pub fn release_executable_for(install_dir: &Path, version: &str) -> Option<PathBuf> {
    let dir = release_dir_for(install_dir, version)?;
    Some(dir.join("Scient.exe"))
}

fn escape_json_str(value: &str) -> String {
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
        format!("\"activeVersion\":\"{}\"", escape_json_str(&ptr.active_version)),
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
        fields.push(format!("\"rolledBackFrom\":\"{}\"", escape_json_str(rolled)));
    }
    fields.push(format!("\"activatedAt\":{}", ptr.activated_at_ms));
    fields.push(format!("\"launcherVersion\":{}", ptr.launcher_version));
    format!("{{{}}}\n", fields.join(","))
}

fn extract_json_string(raw: &str, key: &str) -> Option<String> {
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

fn extract_json_u64(raw: &str, key: &str) -> Option<u64> {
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

pub fn parse_pointer(raw: &str) -> Option<ReleasePointer> {
    let schema_version = extract_json_u64(raw, "schemaVersion")? as u32;
    if schema_version != 1 {
        return None;
    }
    let active_version = extract_json_string(raw, "activeVersion")?;
    if !is_safe_version_component(&active_version) {
        return None;
    }
    let previous_version = extract_json_string(raw, "previousVersion")
        .filter(|v| is_safe_version_component(v));
    let pending_health_version = extract_json_string(raw, "pendingHealthVersion")
        .filter(|v| is_safe_version_component(v));
    let rolled_back_from = extract_json_string(raw, "rolledBackFrom")
        .filter(|v| is_safe_version_component(v));
    let activated_at_ms = extract_json_u64(raw, "activatedAt").unwrap_or(0);
    let launcher_version = extract_json_u64(raw, "launcherVersion").unwrap_or(1) as u32;
    Some(ReleasePointer {
        schema_version,
        active_version,
        previous_version,
        pending_health_version,
        rolled_back_from,
        activated_at_ms,
        launcher_version,
    })
}

pub fn read_pointer(install_dir: &Path) -> Option<ReleasePointer> {
    let raw = fs::read_to_string(install_dir.join(CURRENT_POINTER_FILE)).ok()?;
    parse_pointer(&raw)
}

/// Writes `current.json` atomically with retry backoff to handle transient Windows AV/Explorer locks.
pub fn write_pointer_atomic(install_dir: &Path, ptr: &ReleasePointer) -> io::Result<()> {
    let target = install_dir.join(CURRENT_POINTER_FILE);
    let tmp = install_dir.join(format!("{CURRENT_POINTER_FILE}.{}.tmp", std::process::id()));
    let content = serialize_pointer(ptr);
    fs::write(&tmp, &content)?;

    let backoffs_ms = [50_u64, 150, 350, 750, 1500, 2500];
    let mut last_err: Option<io::Error> = None;
    for (idx, delay) in backoffs_ms.iter().enumerate() {
        match fs::rename(&tmp, &target) {
            Ok(()) => return Ok(()),
            Err(err) => {
                // On Windows, fs::rename can fail when target exists or is transiently held by AV.
                if target.exists() {
                    if let Ok(()) = fs::copy(&tmp, &target).map(|_| ()) {
                        let _ = fs::remove_file(&tmp);
                        return Ok(());
                    }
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

    // Power-loss fallback: scan `releases/app-*` and pick the newest valid release with Scient.exe.
    let releases_root = install_dir.join(RELEASES_DIR);
    let entries = fs::read_dir(releases_root).ok()?;
    let mut candidates: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        let Some(version) = name_str.strip_prefix("app-") else {
            continue;
        };
        if !is_safe_version_component(version) {
            continue;
        }
        let exe = entry.path().join("Scient.exe");
        if exe.is_file() {
            candidates.push((version.to_string(), exe));
        }
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0));
    candidates.pop()
}

/// Activates a pre-staged and verified release atomically by advancing `current.json`.
pub fn activate_staged_release(
    install_dir: &Path,
    target_version: &str,
    now: u64,
) -> io::Result<ReleasePointer> {
    let target_dir = release_dir_for(install_dir, target_version)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Unsafe target version"))?;
    let target_exe = target_dir.join("Scient.exe");
    let target_asar = target_dir.join("resources").join("app.asar");
    if !target_exe.is_file() || !target_asar.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "Staged release payload is incomplete (missing Scient.exe or resources/app.asar)",
        ));
    }

    let previous = read_pointer(install_dir)
        .map(|p| p.active_version)
        .filter(|v| v != target_version);

    let next = ReleasePointer {
        schema_version: 1,
        active_version: target_version.to_string(),
        previous_version: previous,
        pending_health_version: Some(target_version.to_string()),
        rolled_back_from: None,
        activated_at_ms: now,
        launcher_version: 1,
    };
    write_pointer_atomic(install_dir, &next)?;
    Ok(next)
}

/// Decides whether rolling back from a crashed `target_version` to `previous_version` is safe.
/// NEVER rolls back across incompatible database migrations!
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
    if ptr.previous_version.is_none() {
        return false;
    }
    if let Some(guard) = migration_guard {
        if guard.written_by_version == ptr.active_version
            && guard.incompatible_below_version.is_some()
        {
            return false;
        }
    }
    true
}

/// Atomically rolls back `current.json` to `previous_version` when safe.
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
        rolled_back_from: Some(ptr.active_version),
        activated_at_ms: now,
        launcher_version: ptr.launcher_version,
    };
    write_pointer_atomic(install_dir, &rolled)?;
    Ok(Some(rolled))
}

/// Removes obsolete release folders and orphaned staging trees after health is confirmed.
pub fn prune_obsolete_releases(install_dir: &Path) -> io::Result<Vec<String>> {
    let Some(ptr) = read_pointer(install_dir) else {
        return Ok(Vec::new());
    };
    // Never prune while health of the active release is still pending!
    if ptr.pending_health_version.is_some() {
        return Ok(Vec::new());
    }
    let releases_root = install_dir.join(RELEASES_DIR);
    let mut removed = Vec::new();
    let keep_active = format!("app-{}", ptr.active_version);
    let keep_previous = ptr.previous_version.as_ref().map(|v| format!("app-{v}"));

    if let Ok(entries) = fs::read_dir(&releases_root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name == keep_active || keep_previous.as_deref() == Some(name.as_str()) {
                continue;
            }
            if name == STAGING_DIR || name.starts_with("app-") {
                if fs::remove_dir_all(entry.path()).is_ok() {
                    removed.push(name);
                }
            }
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_install_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "scient-win-launcher-{label}-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seed_release(install_dir: &Path, version: &str) {
        let dir = release_dir_for(install_dir, version).unwrap();
        fs::create_dir_all(dir.join("resources")).unwrap();
        fs::write(dir.join("Scient.exe"), b"MZ-synthetic").unwrap();
        fs::write(dir.join("resources").join("app.asar"), b"asar").unwrap();
    }

    #[test]
    fn rejects_path_traversal_versions() {
        assert!(!is_safe_version_component("../evil"));
        assert!(!is_safe_version_component("0.6.25\\..\\foo"));
        assert!(!is_safe_version_component(""));
        assert!(is_safe_version_component("0.6.25-beta.1"));
    }

    #[test]
    fn activates_rolls_back_and_blocks_rollback_on_incompatible_migration() {
        let dir = temp_install_dir("activate");
        seed_release(&dir, "0.6.24");
        seed_release(&dir, "0.6.25");

        // Initial activation of 0.6.24, then confirm healthy.
        let p24 = activate_staged_release(&dir, "0.6.24", 1000).unwrap();
        assert_eq!(p24.active_version, "0.6.24");
        write_pointer_atomic(
            &dir,
            &ReleasePointer {
                pending_health_version: None,
                ..p24
            },
        )
        .unwrap();

        // Fast activation of 0.6.25 preserves 0.6.24 as previousVersion.
        let p25 = activate_staged_release(&dir, "0.6.25", 2000).unwrap();
        assert_eq!(p25.active_version, "0.6.25");
        assert_eq!(p25.previous_version.as_deref(), Some("0.6.24"));
        assert_eq!(p25.pending_health_version.as_deref(), Some("0.6.25"));

        // Incompatible DB exit code (76) MUST prevent rollback!
        assert!(!can_safely_roll_back(&p25, SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE, None));
        assert!(
            rollback_to_previous(&dir, SERVER_EXIT_CODE_INCOMPATIBLE_DATABASE, None, 2500)
                .unwrap()
                .is_none()
        );

        // Migration guard written by 0.6.25 MUST also prevent rollback!
        let guard = MigrationGuard {
            written_by_version: "0.6.25".to_string(),
            incompatible_below_version: Some("0.6.25".to_string()),
        };
        assert!(!can_safely_roll_back(&p25, 1, Some(&guard)));

        // Ordinary early startup crash without incompatible migration rolls back cleanly to 0.6.24.
        let rolled = rollback_to_previous(&dir, 1, None, 3000).unwrap().unwrap();
        assert_eq!(rolled.active_version, "0.6.24");
        assert_eq!(rolled.rolled_back_from.as_deref(), Some("0.6.25"));
        assert_eq!(rolled.pending_health_version, None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn recovers_from_missing_pointer_after_power_loss_and_prunes_obsolete_after_health() {
        let dir = temp_install_dir("recover");
        seed_release(&dir, "0.6.23");
        seed_release(&dir, "0.6.24");
        seed_release(&dir, "0.6.25");
        fs::create_dir_all(dir.join(RELEASES_DIR).join(STAGING_DIR).join("orphan")).unwrap();

        // Missing current.json recovers newest valid release on disk.
        let (ver, exe) = resolve_launch_target(&dir).unwrap();
        assert_eq!(ver, "0.6.25");
        assert!(exe.is_file());

        // While pendingHealthVersion is set, pruning keeps everything intact.
        let p25 = activate_staged_release(&dir, "0.6.25", 4000).unwrap();
        assert!(prune_obsolete_releases(&dir).unwrap().is_empty());

        // After health confirmation, obsolete 0.6.23 and staging/ are cleaned while active + previous survive.
        write_pointer_atomic(
            &dir,
            &ReleasePointer {
                previous_version: Some("0.6.24".to_string()),
                pending_health_version: None,
                ..p25
            },
        )
        .unwrap();
        let pruned = prune_obsolete_releases(&dir).unwrap();
        assert!(pruned.contains(&"app-0.6.23".to_string()));
        assert!(pruned.contains(&STAGING_DIR.to_string()));
        assert!(release_executable_for(&dir, "0.6.25").unwrap().is_file());
        assert!(release_executable_for(&dir, "0.6.24").unwrap().is_file());

        let _ = fs::remove_dir_all(&dir);
    }
}
