import AppKit
import Darwin
import Foundation
import Security

// SCIENT-OWNED: Native macOS update helper for reversible staging, Apple Security.framework
// verification, kqueue exit waiting, same-volume pre-copy + re-verify + atomic RENAME_SWAP,
// durable AppKit progress/recovery UI across exit -> swap/Squirrel -> usable, quiet relaunch
// preservation, and post-exit failure recovery without reverting live targets.

struct VerifyReceipt: Codable {
    let ok: Bool
    let bundleId: String?
    let version: String?
    let teamId: String?
    let signed: Bool
    let error: String?
}

struct StageReceipt: Codable {
    let schemaVersion: Int
    let version: String
    let zipPath: String
    let stagedAppPath: String
    let bundleId: String
    let teamId: String?
    let signed: Bool
    let verifiedAtMs: Int64
}

struct UpdateSession: Codable {
    var schemaVersion: Int
    var attemptId: String
    var fromVersion: String
    var targetVersion: String
    var installMode: String
    var stage: String
    var reopenAfterInstall: Bool
    var explicitReopenRequested: Bool?
    var visibleProgress: Bool
    var preserveQuietRelaunch: Bool
    var quietWindowMode: String?
    var startedAt: Int64
    var stageStartedAt: Int64
    var progressUpdatedAt: Int64?
    var updatedAt: Int64
    var expiresAt: Int64
    var ownerPid: Int32
    var helperPid: Int32?
    var progressHelperPid: Int32?
    var installerWillRelaunch: Bool?
    var newAppPid: Int32?
    var progressPercent: Double?
    var detail: String?
    var errorMessage: String?
    var sleepExtendedMs: Int64?
    var pendingActivations: [PendingActivation]
}

struct PendingActivation: Codable {
    let kind: String
    let value: String?
    let source: String?
    let receivedAt: Int64
}

struct RollbackRecord: Codable {
    let schemaVersion: Int
    let phase: String
    let fromVersion: String
    let targetVersion: String
    let targetAppPath: String
    let backupAppPath: String
    let swappedAtMs: Int64
}

enum LaunchResult {
    case launched(pid: pid_t)
    case uncertainRunningOrSlow
    case definitiveFailure(String)
}

func nowMs() -> Int64 {
    return Int64(Date().timeIntervalSince1970 * 1000.0)
}

func lowerToBackgroundPriority() {
    setpriority(PRIO_DARWIN_PROCESS, 0, PRIO_DARWIN_BG)
    setiopolicy_np(IOPOL_TYPE_DISK, IOPOL_SCOPE_PROCESS, IOPOL_THROTTLE)
}

func isSymlink(_ path: String) -> Bool {
    var st = stat()
    if lstat(path, &st) != 0 { return false }
    return (st.st_mode & S_IFMT) == S_IFLNK
}

func readBundleInfo(_ appPath: String) -> (bundleId: String, version: String)? {
    let plistPath = (appPath as NSString).appendingPathComponent("Contents/Info.plist")
    guard let dict = NSDictionary(contentsOfFile: plistPath) else { return nil }
    guard
        let bundleId = dict["CFBundleIdentifier"] as? String,
        let version = dict["CFBundleShortVersionString"] as? String,
        !bundleId.isEmpty,
        !version.isEmpty
    else {
        return nil
    }
    return (bundleId, version)
}

func inspectSignature(_ appPath: String) -> (valid: Bool, signed: Bool, teamId: String?, requirement: SecRequirement?, error: String?) {
    let url = URL(fileURLWithPath: appPath) as CFURL
    var staticCode: SecStaticCode?
    let createStatus = SecStaticCodeCreateWithPath(url, SecCSFlags(), &staticCode)
    guard createStatus == errSecSuccess, let code = staticCode else {
        return (false, false, nil, nil, "SecStaticCodeCreateWithPath failed (\(createStatus))")
    }

    var infoRef: CFDictionary?
    let infoStatus = SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &infoRef)
    guard infoStatus == errSecSuccess, let info = infoRef as? [String: Any] else {
        return (false, false, nil, nil, "SecCodeCopySigningInformation failed (\(infoStatus))")
    }

    let cdHash = info[kSecCodeInfoUnique as String]
    let teamId = info[kSecCodeInfoTeamIdentifier as String] as? String
    let isSigned = cdHash != nil

    if !isSigned {
        return (false, false, nil, nil, "Bundle is unsigned")
    }

    var requirement: SecRequirement?
    _ = SecCodeCopyDesignatedRequirement(code, SecCSFlags(), &requirement)

    let flags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate)
    var cfError: Unmanaged<CFError>?
    let validStatus = SecStaticCodeCheckValidityWithErrors(code, flags, nil, &cfError)
    if validStatus != errSecSuccess {
        let message = cfError?.takeRetainedValue().localizedDescription ?? "OSStatus \(validStatus)"
        return (false, true, teamId, requirement, "Code signature invalid: \(message)")
    }

    return (true, true, teamId, requirement, nil)
}

func verifyBundle(
    appPath: String,
    expectedVersion: String,
    referenceAppPath: String?,
    allowUnsigned: Bool
) -> VerifyReceipt {
    guard !isSymlink(appPath) else {
        return VerifyReceipt(ok: false, bundleId: nil, version: nil, teamId: nil, signed: false, error: "Staged app bundle cannot be a symlink")
    }
    guard let info = readBundleInfo(appPath) else {
        return VerifyReceipt(ok: false, bundleId: nil, version: nil, teamId: nil, signed: false, error: "Missing or unreadable Contents/Info.plist")
    }
    if info.version != expectedVersion {
        return VerifyReceipt(
            ok: false,
            bundleId: info.bundleId,
            version: info.version,
            teamId: nil,
            signed: false,
            error: "Version mismatch: expected \(expectedVersion), found \(info.version)"
        )
    }

    var expectedBundleId: String? = nil
    var expectedTeamId: String? = nil
    var referenceSigned = false
    if let refPath = referenceAppPath, !refPath.isEmpty {
        if let refInfo = readBundleInfo(refPath) {
            expectedBundleId = refInfo.bundleId
        }
        let refSig = inspectSignature(refPath)
        referenceSigned = refSig.signed
        expectedTeamId = refSig.teamId
    }

    if let expectedBundleId, info.bundleId != expectedBundleId {
        return VerifyReceipt(
            ok: false,
            bundleId: info.bundleId,
            version: info.version,
            teamId: nil,
            signed: false,
            error: "Bundle identifier mismatch: expected \(expectedBundleId), found \(info.bundleId)"
        )
    }

    let sig = inspectSignature(appPath)
    if !sig.signed {
        if allowUnsigned && !referenceSigned {
            return VerifyReceipt(ok: true, bundleId: info.bundleId, version: info.version, teamId: nil, signed: false, error: nil)
        }
        return VerifyReceipt(ok: false, bundleId: info.bundleId, version: info.version, teamId: nil, signed: false, error: sig.error ?? "Bundle is unsigned")
    }

    if !sig.valid {
        return VerifyReceipt(ok: false, bundleId: info.bundleId, version: info.version, teamId: sig.teamId, signed: true, error: sig.error)
    }

    if let expectedTeamId, !expectedTeamId.isEmpty {
        if sig.teamId != expectedTeamId {
            return VerifyReceipt(
                ok: false,
                bundleId: info.bundleId,
                version: info.version,
                teamId: sig.teamId,
                signed: true,
                error: "Signing team mismatch: expected \(expectedTeamId), found \(sig.teamId ?? "none")"
            )
        }
    }

    return VerifyReceipt(
        ok: true,
        bundleId: info.bundleId,
        version: info.version,
        teamId: sig.teamId,
        signed: true,
        error: nil
    )
}

func runProcess(_ launchPath: String, _ args: [String]) -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: launchPath)
    process.arguments = args
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    do {
        try process.run()
        process.waitUntilExit()
        return process.terminationStatus
    } catch {
        return -1
    }
}

func findStagedAppBundle(in stageDir: String) -> String? {
    let fm = FileManager.default
    guard let entries = try? fm.contentsOfDirectory(atPath: stageDir) else { return nil }
    let apps = entries.filter { $0.hasSuffix(".app") }
    guard apps.count == 1 else { return nil }
    let candidate = (stageDir as NSString).appendingPathComponent(apps[0])
    if isSymlink(candidate) { return nil }
    return candidate
}

func isProcessAlive(_ pid: pid_t) -> Bool {
    if pid <= 0 { return false }
    if kill(pid, 0) == 0 { return true }
    return errno == EPERM
}

/// Waits for `pid` to exit via kqueue (instant <1ms wakeup) while invoking `onTick` every 250ms
/// so explicit reopen clicks during a silent Quit install reveal progress immediately.
func waitForPidExit(_ pid: pid_t, timeoutSeconds: Double, onTick: (() -> Void)? = nil) -> Bool {
    if pid <= 0 { return true }
    if !isProcessAlive(pid) { return true }

    let deadline = Date().addingTimeInterval(timeoutSeconds)
    let kq = kqueue()
    if kq >= 0 {
        defer { close(kq) }
        var change = kevent(
            ident: UInt(pid),
            filter: Int16(EVFILT_PROC),
            flags: UInt16(EV_ADD | EV_ONESHOT),
            fflags: UInt32(NOTE_EXIT),
            data: 0,
            udata: nil
        )
        var event = kevent()
        var registered = false
        while Date() < deadline {
            let remaining = deadline.timeIntervalSinceNow
            if remaining <= 0 { break }
            let slice = min(0.25, remaining)
            let sec = Int(slice)
            let nsec = Int((slice - Double(sec)) * 1_000_000_000.0)
            var ts = timespec(tv_sec: sec, tv_nsec: nsec)
            let rc: Int32
            if !registered {
                rc = kevent(kq, &change, 1, &event, 1, &ts)
                registered = true
            } else {
                rc = kevent(kq, nil, 0, &event, 1, &ts)
            }
            if rc > 0 { return true }
            if rc < 0 && errno == ESRCH { return true }
            if !isProcessAlive(pid) { return true }
            onTick?()
        }
        return !isProcessAlive(pid)
    }

    while Date() < deadline {
        if !isProcessAlive(pid) { return true }
        onTick?()
        usleep(50_000)
    }
    return !isProcessAlive(pid)
}

func readSession(_ path: String) -> UpdateSession? {
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: path)) else { return nil }
    return try? JSONDecoder().decode(UpdateSession.self, from: data)
}

func writeSession(_ path: String, _ session: UpdateSession) {
    let encoder = JSONEncoder()
    guard let data = try? encoder.encode(session) else { return }
    let tmp = "\(path).helper.\(getpid()).tmp"
    do {
        try data.write(to: URL(fileURLWithPath: tmp), options: .atomic)
        _ = rename(tmp, path)
    } catch {
        unlink(tmp)
    }
}

/// Serialized atomic read-modify-write using the same `.lock` protocol as `session.ts`.
func mutateSession(_ path: String, removeIfSilent: Bool = false, _ transform: (inout UpdateSession) -> Void) -> UpdateSession? {
    let lockPath = "\(path).lock"
    var lockAcquired = false
    let deadline = Date().addingTimeInterval(0.35)
    while Date() < deadline {
        let fd = open(lockPath, O_CREAT | O_EXCL | O_WRONLY, 0o600)
        if fd >= 0 {
            let pidStr = "\(getpid())\n"
            _ = pidStr.withCString { Darwin.write(fd, $0, strlen($0)) }
            close(fd)
            lockAcquired = true
            break
        }
        if errno != EEXIST { break }
        var st = stat()
        if stat(lockPath, &st) == 0 {
            let age = Date().timeIntervalSince1970 - Double(st.st_mtimespec.tv_sec)
            if age > 5.0 {
                unlink(lockPath)
                continue
            }
        }
        usleep(12_000)
    }
    defer {
        if lockAcquired { unlink(lockPath) }
    }
    guard lockAcquired, var session = readSession(path) else { return nil }
    transform(&session)
    if removeIfSilent && !session.reopenAfterInstall && session.explicitReopenRequested != true {
        unlink(path)
    } else {
        writeSession(path, session)
    }
    return session
}

func updateSessionStage(_ path: String, stage: String, detail: String? = nil, errorMessage: String? = nil) -> UpdateSession? {
    return mutateSession(path) { session in
        let now = nowMs()
        if session.stage != stage {
            session.stageStartedAt = now
        }
        session.stage = stage
        session.updatedAt = now
        session.progressUpdatedAt = now
        session.helperPid = getpid()
        if let detail { session.detail = detail }
        if let errorMessage { session.errorMessage = errorMessage }
    }
}

func writeRollbackRecord(_ path: String?, _ record: RollbackRecord) {
    guard let path, !path.isEmpty else { return }
    if let data = try? JSONEncoder().encode(record) {
        try? data.write(to: URL(fileURLWithPath: path), options: .atomic)
    }
}

final class HelperProgressController: NSObject {
    private var window: NSWindow?
    private var spinner: NSProgressIndicator?
    private var titleLabel: NSTextField?
    private var detailLabel: NSTextField?
    private var reopenButton: NSButton?
    private var logsButton: NSButton?
    private var quitButton: NSButton?
    private var fallbackAppPath: String?
    private var logDir: String?
    private var onUserDismissed: (() -> Void)?

    init(fallbackAppPath: String?, logDir: String?) {
        self.fallbackAppPath = fallbackAppPath
        self.logDir = logDir
        super.init()
    }

    func showIfNeeded(
        title: String,
        detail: String,
        showRecovery: Bool = false,
        failed: Bool = false,
        onDismiss: (() -> Void)? = nil
    ) {
        DispatchQueue.main.async {
            if let onDismiss {
                self.onUserDismissed = onDismiss
            }
            if self.window == nil {
                let app = NSApplication.shared
                app.setActivationPolicy(.accessory)
                let frame = NSRect(x: 0, y: 0, width: 410, height: 184)
                let win = NSWindow(
                    contentRect: frame,
                    styleMask: [.titled, .fullSizeContentView],
                    backing: .buffered,
                    defer: false
                )
                win.titleVisibility = .hidden
                win.titlebarAppearsTransparent = true
                win.isMovableByWindowBackground = true
                win.isReleasedWhenClosed = false
                win.center()

                let content = NSView(frame: frame)
                let spin = NSProgressIndicator(frame: NSRect(x: 193, y: 132, width: 24, height: 24))
                spin.style = .spinning
                spin.controlSize = .regular
                spin.startAnimation(nil)
                content.addSubview(spin)

                let titleField = NSTextField(labelWithString: title)
                titleField.frame = NSRect(x: 20, y: 98, width: 370, height: 22)
                titleField.alignment = .center
                titleField.font = NSFont.systemFont(ofSize: 13.5, weight: .semibold)
                content.addSubview(titleField)

                let detailField = NSTextField(labelWithString: detail)
                detailField.frame = NSRect(x: 20, y: 54, width: 370, height: 40)
                detailField.alignment = .center
                detailField.font = NSFont.systemFont(ofSize: 11.5)
                detailField.textColor = NSColor.secondaryLabelColor
                detailField.lineBreakMode = .byWordWrapping
                content.addSubview(detailField)

                let reopenBtn = NSButton(title: "Reopen Scient", target: self, action: #selector(self.handleReopen))
                reopenBtn.bezelStyle = .rounded
                reopenBtn.keyEquivalent = "\r"
                reopenBtn.frame = NSRect(x: 34, y: 16, width: 124, height: 28)
                content.addSubview(reopenBtn)

                let logsBtn = NSButton(title: "Open Logs", target: self, action: #selector(self.handleOpenLogs))
                logsBtn.bezelStyle = .rounded
                logsBtn.frame = NSRect(x: 168, y: 16, width: 108, height: 28)
                content.addSubview(logsBtn)

                let quitBtn = NSButton(title: "Quit", target: self, action: #selector(self.handleQuit))
                quitBtn.bezelStyle = .rounded
                quitBtn.frame = NSRect(x: 286, y: 16, width: 90, height: 28)
                content.addSubview(quitBtn)

                win.contentView = content
                win.makeKeyAndOrderFront(nil)
                self.window = win
                self.spinner = spin
                self.titleLabel = titleField
                self.detailLabel = detailField
                self.reopenButton = reopenBtn
                self.logsButton = logsBtn
                self.quitButton = quitBtn
            }

            self.titleLabel?.stringValue = title
            self.detailLabel?.stringValue = detail
            self.spinner?.isHidden = failed
            if failed {
                self.spinner?.stopAnimation(nil)
            } else {
                self.spinner?.startAnimation(nil)
            }
            self.reopenButton?.isHidden = !(showRecovery && failed && self.fallbackAppPath != nil)
            self.logsButton?.isHidden = !(showRecovery && self.logDir != nil)
            self.quitButton?.isHidden = !showRecovery
            self.window?.orderFront(nil)
        }
    }

    @objc private func handleReopen() {
        if let appPath = fallbackAppPath {
            _ = launchAppBundle(targetApp: appPath, quiet: false, hide: false)
        }
        close()
        onUserDismissed?()
    }

    @objc private func handleOpenLogs() {
        if let dir = logDir {
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: dir)])
        }
    }

    @objc private func handleQuit() {
        close()
        onUserDismissed?()
    }

    func close() {
        DispatchQueue.main.async {
            self.window?.close()
            self.window = nil
        }
    }
}

func preflightSwapPermissions(stagedApp: String, targetApp: String) -> String? {
    let targetParent = (targetApp as NSString).deletingLastPathComponent
    if isSymlink(stagedApp) { return "Refusing to swap from a symbolic link" }
    if isSymlink(targetApp) { return "Refusing to swap a symbolic link target" }
    if isSymlink(targetParent) { return "Refusing to swap through a symbolic link parent directory" }

    var stagedStat = stat()
    guard lstat(stagedApp, &stagedStat) == 0, (stagedStat.st_mode & S_IFMT) == S_IFDIR else {
        return "Staged application bundle is missing or not a directory"
    }
    var targetStat = stat()
    guard lstat(targetApp, &targetStat) == 0, (targetStat.st_mode & S_IFMT) == S_IFDIR else {
        return "Target application bundle is missing or not a directory"
    }
    var parentStat = stat()
    guard lstat(targetParent, &parentStat) == 0, (parentStat.st_mode & S_IFMT) == S_IFDIR else {
        return "Install directory is missing or not a directory"
    }
    if access(targetParent, W_OK | X_OK) != 0 {
        return "Install directory is not writable: \(targetParent)"
    }
    if access(targetApp, W_OK) != 0 {
        return "Target application bundle is not writable: \(targetApp)"
    }
    let euid = geteuid()
    if (parentStat.st_mode & S_ISVTX) != 0 && targetStat.st_uid != euid && parentStat.st_uid != euid && euid != 0 {
        return "Target application bundle is owned by another user in a sticky directory"
    }
    return nil
}

/// Atomically exchanges `stagedApp` with `targetApp` without ever leaving `targetApp` absent:
/// 1. Preflights permissions, symlinks, and sticky-bit ownership.
/// 2. Stages onto the same volume as `targetApp` (`swapPartner`) while `targetApp` stays untouched.
/// 3. Re-verifies `swapPartner` on the target volume before swapping.
/// 4. Writes rollback intent record BEFORE swapping.
/// 5. Performs single-syscall atomic exchange `renamex_np(swapPartner, targetApp, RENAME_SWAP)`
///    (with safe fallback if the filesystem does not support `RENAME_SWAP`).
/// 6. Updates rollback record to `"swapped"`.
func swapAppBundles(
    stagedApp: String,
    targetApp: String,
    expectedVersion: String,
    referenceApp: String?,
    allowUnsigned: Bool,
    fromVersion: String,
    rollbackPath: String?
) -> (ok: Bool, backupPath: String?, error: String?) {
    if let permError = preflightSwapPermissions(stagedApp: stagedApp, targetApp: targetApp) {
        return (false, nil, permError)
    }

    let fm = FileManager.default
    let swapPartner = "\(targetApp).scient-previous.\(getpid())"
    _ = try? fm.removeItem(atPath: swapPartner)

    // Stage onto the target volume FIRST while targetApp remains completely intact!
    var placedOnTargetVolume = false
    if rename(stagedApp, swapPartner) == 0 {
        placedOnTargetVolume = true
    } else if errno == EXDEV {
        let rc = runProcess("/usr/bin/ditto", [stagedApp, swapPartner])
        placedOnTargetVolume = (rc == 0)
    }

    guard placedOnTargetVolume else {
        let err = String(cString: strerror(errno))
        _ = try? fm.removeItem(atPath: swapPartner)
        return (false, nil, "Could not stage update onto target volume: \(err)")
    }

    // Re-verify the bundle ON THE TARGET VOLUME before touching targetApp!
    let verified = verifyBundle(
        appPath: swapPartner,
        expectedVersion: expectedVersion,
        referenceAppPath: referenceApp,
        allowUnsigned: allowUnsigned
    )
    guard verified.ok else {
        _ = try? fm.removeItem(atPath: swapPartner)
        return (false, nil, verified.error ?? "Post-copy native verification failed")
    }

    // Write rollback intent record BEFORE performing the atomic swap!
    writeRollbackRecord(
        rollbackPath,
        RollbackRecord(
            schemaVersion: 1,
            phase: "swapping",
            fromVersion: fromVersion,
            targetVersion: expectedVersion,
            targetAppPath: targetApp,
            backupAppPath: swapPartner,
            swappedAtMs: nowMs()
        )
    )

    // Single-syscall atomic exchange: targetApp becomes new bundle, swapPartner becomes old bundle!
    if renamex_np(swapPartner, targetApp, UInt32(RENAME_SWAP)) == 0 {
        writeRollbackRecord(
            rollbackPath,
            RollbackRecord(
                schemaVersion: 1,
                phase: "swapped",
                fromVersion: fromVersion,
                targetVersion: expectedVersion,
                targetAppPath: targetApp,
                backupAppPath: swapPartner,
                swappedAtMs: nowMs()
            )
        )
        return (true, swapPartner, nil)
    }

    let swapErrno = errno
    if swapErrno != ENOTSUP && swapErrno != EINVAL {
        let err = String(cString: strerror(swapErrno))
        _ = try? fm.removeItem(atPath: swapPartner)
        if let rollbackPath { _ = try? fm.removeItem(atPath: rollbackPath) }
        return (false, nil, "Atomic bundle swap failed: \(err)")
    }

    // Fallback for non-APFS/HFS+ volumes that do not support RENAME_SWAP:
    let fallbackBackup = "\(targetApp).scient-backup.\(getpid())"
    _ = try? fm.removeItem(atPath: fallbackBackup)
    guard rename(targetApp, fallbackBackup) == 0 else {
        let err = String(cString: strerror(errno))
        _ = try? fm.removeItem(atPath: swapPartner)
        if let rollbackPath { _ = try? fm.removeItem(atPath: rollbackPath) }
        return (false, nil, "Could not move existing app aside: \(err)")
    }
    if rename(swapPartner, targetApp) != 0 {
        let err = String(cString: strerror(errno))
        _ = rename(fallbackBackup, targetApp)
        _ = try? fm.removeItem(atPath: swapPartner)
        if let rollbackPath { _ = try? fm.removeItem(atPath: rollbackPath) }
        return (false, nil, "Could not move staged update into place: \(err)")
    }
    writeRollbackRecord(
        rollbackPath,
        RollbackRecord(
            schemaVersion: 1,
            phase: "swapped",
            fromVersion: fromVersion,
            targetVersion: expectedVersion,
            targetAppPath: targetApp,
            backupAppPath: fallbackBackup,
            swappedAtMs: nowMs()
        )
    )
    return (true, fallbackBackup, nil)
}

func restoreBackup(targetApp: String, backupPath: String) -> Bool {
    let fm = FileManager.default
    guard fm.fileExists(atPath: backupPath) else { return false }
    if renamex_np(backupPath, targetApp, UInt32(RENAME_SWAP)) == 0 {
        _ = try? fm.removeItem(atPath: backupPath)
        return true
    }
    let failedPath = "\(targetApp).scient-failed.\(getpid())"
    _ = try? fm.removeItem(atPath: failedPath)
    _ = rename(targetApp, failedPath)
    let ok = rename(backupPath, targetApp) == 0
    if ok {
        _ = try? fm.removeItem(atPath: failedPath)
    }
    return ok
}

func findRunningAppPid(for targetApp: String) -> pid_t? {
    let targetUrl = URL(fileURLWithPath: targetApp).standardizedFileURL
    for app in NSWorkspace.shared.runningApplications {
        if let bundleUrl = app.bundleURL?.standardizedFileURL, bundleUrl == targetUrl {
            return app.processIdentifier
        }
    }
    return nil
}

/// Launches `targetApp` via LaunchServices and distinguishes:
/// - `.launched(pid)` when macOS returned a running PID
/// - `.definitiveFailure(msg)` when LaunchServices returned an explicit launch error
/// - `.uncertainRunningOrSlow` when the 15s wait elapsed without an explicit error (NEVER roll back!)
func launchAppBundle(targetApp: String, quiet: Bool, hide: Bool, createNewInstance: Bool = true) -> LaunchResult {
    let config = NSWorkspace.OpenConfiguration()
    config.activates = !quiet
    config.hides = hide
    config.createsNewApplicationInstance = createNewInstance
    if quiet {
        config.arguments = ["--scient-quiet-relaunch"]
    }
    let sem = DispatchSemaphore(value: 0)
    var launchedPid: pid_t? = nil
    var launchError: String? = nil
    NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: targetApp), configuration: config) { app, error in
        launchedPid = app?.processIdentifier
        if let error {
            launchError = error.localizedDescription
        }
        sem.signal()
    }
    let waited = sem.wait(timeout: .now() + 15.0)
    if let pid = launchedPid, pid > 0 {
        return .launched(pid: pid)
    }
    if let launchError {
        return .definitiveFailure(launchError)
    }
    if waited == .timedOut {
        if let running = findRunningAppPid(for: targetApp) {
            return .launched(pid: running)
        }
        return .uncertainRunningOrSlow
    }
    return .definitiveFailure("LaunchServices returned neither an application nor an error.")
}

func describeSessionForUi(_ session: UpdateSession) -> (title: String, detail: String, showRecovery: Bool, failed: Bool) {
    let elapsedMs = max(0, nowMs() - session.stageStartedAt)
    let longWait = elapsedMs >= 15_000
    switch session.stage {
    case "failed":
        return (
            "Update could not finish",
            session.errorMessage ?? "Scient could not finish installing the update.",
            true,
            true
        )
    case "launching":
        return (
            "Launching Scient \(session.targetVersion)…",
            longWait
                ? "Still working. Starting the new version is taking longer than usual."
                : "Your projects and open threads will reopen automatically.",
            longWait,
            false
        )
    case "starting-backend":
        return (
            "Starting Scient backend…",
            longWait
                ? "Still working. Preparing your local workspace…"
                : "Connecting to your workspace…",
            longWait,
            false
        )
    case "restoring-workspace":
        return (
            "Restoring your workspace…",
            "Opening your saved projects and tabs…",
            longWait,
            false
        )
    default:
        return (
            "Installing Scient \(session.targetVersion)…",
            longWait
                ? "Still working. Finishing update installation…"
                : "Scient will reopen automatically once installation finishes.",
            longWait,
            false
        )
    }
}

func parseFlags(_ args: [String]) -> [String: String] {
    var result: [String: String] = [:]
    var i = 0
    while i < args.count {
        let arg = args[i]
        if arg.hasPrefix("--") {
            let key = String(arg.dropFirst(2))
            if i + 1 < args.count && !args[i + 1].hasPrefix("--") {
                result[key] = args[i + 1]
                i += 2
            } else {
                result[key] = "true"
                i += 1
            }
        } else {
            i += 1
        }
    }
    return result
}

func printJson<T: Encodable>(_ value: T) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(value), let text = String(data: data, encoding: .utf8) {
        print(text)
    }
}

let rawArgs = Array(CommandLine.arguments.dropFirst())
guard let command = rawArgs.first else {
    fputs("Usage: scient-update-helper <verify|stage|apply|progress> [options]\n", stderr)
    exit(2)
}
let flags = parseFlags(Array(rawArgs.dropFirst()))

switch command {
case "verify":
    guard let bundle = flags["bundle"], let expectedVersion = flags["expected-version"] else {
        fputs("verify requires --bundle and --expected-version\n", stderr)
        exit(2)
    }
    let receipt = verifyBundle(
        appPath: bundle,
        expectedVersion: expectedVersion,
        referenceAppPath: flags["reference-app"],
        allowUnsigned: flags["allow-unsigned"] == "true"
    )
    printJson(receipt)
    exit(receipt.ok ? 0 : 1)

case "stage":
    guard let zipPath = flags["zip"], let stageDir = flags["stage-dir"], let expectedVersion = flags["expected-version"] else {
        fputs("stage requires --zip, --stage-dir, and --expected-version\n", stderr)
        exit(2)
    }
    if flags["normal-priority"] != "true" {
        lowerToBackgroundPriority()
    }
    let fm = FileManager.default
    _ = try? fm.removeItem(atPath: stageDir)
    do {
        try fm.createDirectory(atPath: stageDir, withIntermediateDirectories: true)
    } catch {
        printJson(VerifyReceipt(ok: false, bundleId: nil, version: nil, teamId: nil, signed: false, error: "Could not create stage dir: \(error.localizedDescription)"))
        exit(1)
    }
    let dittoStatus = runProcess("/usr/bin/ditto", ["-x", "-k", zipPath, stageDir])
    guard dittoStatus == 0, let stagedApp = findStagedAppBundle(in: stageDir) else {
        _ = try? fm.removeItem(atPath: stageDir)
        printJson(VerifyReceipt(ok: false, bundleId: nil, version: nil, teamId: nil, signed: false, error: "Failed to unpack update archive (ditto status \(dittoStatus))"))
        exit(1)
    }
    let receipt = verifyBundle(
        appPath: stagedApp,
        expectedVersion: expectedVersion,
        referenceAppPath: flags["reference-app"],
        allowUnsigned: flags["allow-unsigned"] == "true"
    )
    if !receipt.ok {
        _ = try? fm.removeItem(atPath: stageDir)
        printJson(receipt)
        exit(1)
    }
    let stageReceipt = StageReceipt(
        schemaVersion: 1,
        version: expectedVersion,
        zipPath: zipPath,
        stagedAppPath: stagedApp,
        bundleId: receipt.bundleId ?? "",
        teamId: receipt.teamId,
        signed: receipt.signed,
        verifiedAtMs: nowMs()
    )
    let receiptPath = (stageDir as NSString).appendingPathComponent("stage-receipt.json")
    if let encoded = try? JSONEncoder().encode(stageReceipt) {
        try? encoded.write(to: URL(fileURLWithPath: receiptPath), options: .atomic)
    }
    printJson(stageReceipt)
    exit(0)

case "progress":
    guard let sessionPath = flags["session"] else {
        fputs("progress requires --session\n", stderr)
        exit(2)
    }
    let fallbackApp = flags["fallback-app"]
    let logDir = flags["log-dir"]
    let noUi = flags["no-ui"] == "true"
    let progressUi = noUi ? nil : HelperProgressController(fallbackAppPath: fallbackApp, logDir: logDir)

    let runProgressWatch = {
        let deadline = Date().addingTimeInterval(600.0)
        var dismissed = false
        while Date() < deadline && !dismissed {
            guard let session = readSession(sessionPath) else {
                break
            }
            // Electron owns progress from adoption. A display helper is never the installer.
            if session.stage == "usable" || session.newAppPid != nil || session.helperPid.map(isProcessAlive) == true {
                break
            }
            if let owner = session.progressHelperPid, owner != getpid(), isProcessAlive(owner) { break }
            if session.stage == "installing", !isProcessAlive(session.ownerPid),
               let app = fallbackApp, readBundleInfo(app)?.version == session.targetVersion,
               findRunningAppPid(for: app) == nil {
                if session.explicitReopenRequested != true && !session.reopenAfterInstall { break }
                // Squirrel handles requested restarts itself. Only claim a later reopen on quit.
                if session.explicitReopenRequested == true && session.installerWillRelaunch != true {
                    var claimed = false
                    _ = mutateSession(sessionPath) { current in
                        guard current.attemptId == session.attemptId, current.stage == "installing",
                              current.newAppPid == nil, current.helperPid == nil,
                              current.installerWillRelaunch != true else { return }
                        current.stage = "launching"
                        current.stageStartedAt = nowMs()
                        current.progressUpdatedAt = current.stageStartedAt
                        claimed = true
                    }
                    if claimed {
                        let result = launchAppBundle(targetApp: app, quiet: false, hide: false, createNewInstance: false)
                        if case .definitiveFailure(let message) = result {
                            _ = mutateSession(sessionPath) { current in
                                guard current.attemptId == session.attemptId, current.newAppPid == nil else { return }
                                current.stage = "failed"
                                current.errorMessage = message
                            }
                        }
                    }
                }
            }
            if session.visibleProgress || session.explicitReopenRequested == true || session.stage == "failed" {
                let ui = describeSessionForUi(session)
                progressUi?.showIfNeeded(
                    title: ui.title,
                    detail: ui.detail,
                    showRecovery: ui.showRecovery,
                    failed: ui.failed,
                    onDismiss: { dismissed = true }
                )
                if ui.failed && noUi {
                    break
                }
            }
            usleep(250_000)
        }
        progressUi?.close()
        exit(0)
    }

    if noUi {
        runProgressWatch()
    } else {
        DispatchQueue.global(qos: .userInitiated).async {
            runProgressWatch()
        }
        NSApplication.shared.run()
    }

case "apply":
    guard
        let sessionPath = flags["session"],
        let targetApp = flags["target-app"],
        let stagedApp = flags["staged-app"],
        let expectedVersion = flags["expected-version"]
    else {
        fputs("apply requires --session, --target-app, --staged-app, and --expected-version\n", stderr)
        exit(2)
    }
    let oldPid = Int32(flags["old-pid"] ?? "0") ?? 0
    let allowUnsigned = flags["allow-unsigned"] == "true"
    let noUi = flags["no-ui"] == "true"
    let referenceApp = flags["reference-app"] ?? targetApp
    let rollbackPath = flags["rollback-record"]
    let logDir = flags["log-dir"]

    let progressUi = noUi ? nil : HelperProgressController(fallbackAppPath: targetApp, logDir: logDir)

    let failAndRecover = { (errorMessage: String, appIsIntact: Bool) -> Never in
        let failedSession = updateSessionStage(sessionPath, stage: "failed", errorMessage: errorMessage)
        let wantsReopen = (failedSession?.reopenAfterInstall ?? true) || (failedSession?.explicitReopenRequested == true)
        var relaunchedOld = false
        if wantsReopen && appIsIntact {
            // Post-exit failure must NEVER leave Scient closed when the user asked to reopen!
            switch launchAppBundle(targetApp: targetApp, quiet: false, hide: false) {
            case .launched, .uncertainRunningOrSlow:
                relaunchedOld = true
            case .definitiveFailure:
                relaunchedOld = false
            }
        }
        if !noUi && !relaunchedOld && (failedSession?.visibleProgress == true || wantsReopen) {
            let sem = DispatchSemaphore(value: 0)
            progressUi?.showIfNeeded(
                title: "Update could not finish",
                detail: errorMessage,
                showRecovery: true,
                failed: true,
                onDismiss: { sem.signal() }
            )
            _ = sem.wait(timeout: .now() + 120.0)
        }
        progressUi?.close()
        exit(1)
    }

    let runApplyWork = {
        var session = updateSessionStage(sessionPath, stage: "installing", detail: "Installing Scient \(expectedVersion)…")
        if let s = session, (s.visibleProgress || s.explicitReopenRequested == true) {
            let ui = describeSessionForUi(s)
            progressUi?.showIfNeeded(title: ui.title, detail: ui.detail, showRecovery: ui.showRecovery, failed: false)
        }

        // Wait cleanly for old Electron app to exit (instant wakeup via kqueue), polling session
        // every 250ms so clicking Scient during a silent Quit reveals native progress immediately.
        if oldPid > 0 {
            let exited = waitForPidExit(oldPid, timeoutSeconds: 45.0) {
                if let latest = readSession(sessionPath), (latest.visibleProgress || latest.explicitReopenRequested == true) {
                    let ui = describeSessionForUi(latest)
                    progressUi?.showIfNeeded(title: ui.title, detail: ui.detail, showRecovery: ui.showRecovery, failed: false)
                }
            }
            if !exited {
                // Old app is still alive; do not relaunch a duplicate, just fail session cleanly.
                failAndRecover("Previous Scient process did not exit in time.", false)
            }
        }

        session = readSession(sessionPath) ?? session
        if let s = session, (s.visibleProgress || s.explicitReopenRequested == true) {
            let ui = describeSessionForUi(s)
            progressUi?.showIfNeeded(title: ui.title, detail: ui.detail, showRecovery: ui.showRecovery, failed: false)
        }

        // Re-verify staged bundle BEFORE touching targetApp.
        let verified = verifyBundle(
            appPath: stagedApp,
            expectedVersion: expectedVersion,
            referenceAppPath: referenceApp,
            allowUnsigned: allowUnsigned
        )
        guard verified.ok else {
            failAndRecover(verified.error ?? "Native verification failed.", true)
        }

        // Same-volume pre-copy + re-verify + rollback intent + single-syscall RENAME_SWAP.
        let swap = swapAppBundles(
            stagedApp: stagedApp,
            targetApp: targetApp,
            expectedVersion: expectedVersion,
            referenceApp: referenceApp,
            allowUnsigned: allowUnsigned,
            fromVersion: session?.fromVersion ?? "",
            rollbackPath: rollbackPath
        )
        guard swap.ok else {
            failAndRecover(swap.error ?? "Could not swap application bundle.", true)
        }

        // Re-read session right after swap: ordinary Quit stays closed unless user explicitly reopened!
        let postSwapSession = mutateSession(sessionPath, removeIfSilent: true) { _ in } ?? readSession(sessionPath) ?? session
        let wantsReopen = (postSwapSession?.reopenAfterInstall ?? true) || (postSwapSession?.explicitReopenRequested == true)
        if !wantsReopen {
            progressUi?.close()
            exit(0)
        }

        let launchingSession = updateSessionStage(sessionPath, stage: "launching", detail: "Starting Scient \(expectedVersion)…")
        if let s = launchingSession, (s.visibleProgress || s.explicitReopenRequested == true) {
            let ui = describeSessionForUi(s)
            progressUi?.showIfNeeded(title: ui.title, detail: ui.detail, showRecovery: ui.showRecovery, failed: false)
        }

        let quiet = (postSwapSession?.preserveQuietRelaunch == true) && (postSwapSession?.explicitReopenRequested != true)
        let hide = quiet && (postSwapSession?.quietWindowMode == "hidden" || postSwapSession?.quietWindowMode == "windowless")
        let launchResult = launchAppBundle(targetApp: targetApp, quiet: quiet, hide: hide)

        var launchedPid: pid_t? = nil
        switch launchResult {
        case .launched(let pid):
            launchedPid = pid
        case .uncertainRunningOrSlow:
            // NEVER revert the bundle underneath a slow or potentially running target app!
            if let s = readSession(sessionPath), (s.visibleProgress || s.explicitReopenRequested == true) {
                progressUi?.showIfNeeded(
                    title: "Launching Scient \(expectedVersion)…",
                    detail: "Still working. macOS is taking longer than usual to launch the new version.",
                    showRecovery: true,
                    failed: false
                )
            }
        case .definitiveFailure(let reason):
            var restored = false
            if let backupPath = swap.backupPath {
                restored = restoreBackup(targetApp: targetApp, backupPath: backupPath)
                if restored, let rollbackPath {
                    _ = try? FileManager.default.removeItem(atPath: rollbackPath)
                }
            }
            failAndRecover(
                "Updated Scient could not launch (\(reason)). Restored previous version.",
                restored
            )
        }

        // Wait until the new app claims the session (or exits) so native progress handoff is seamless.
        let handoffDeadline = Date().addingTimeInterval(120.0)
        while Date() < handoffDeadline {
            if let latest = readSession(sessionPath) {
                if latest.newAppPid != nil || latest.stage == "starting-backend" || latest.stage == "restoring-workspace" || latest.stage == "usable" {
                    break
                }
                if latest.visibleProgress || latest.explicitReopenRequested == true {
                    let ui = describeSessionForUi(latest)
                    progressUi?.showIfNeeded(title: ui.title, detail: ui.detail, showRecovery: ui.showRecovery, failed: false)
                }
            } else {
                break
            }
            if let pid = launchedPid, !isProcessAlive(pid) {
                break
            }
            usleep(100_000)
        }

        progressUi?.close()
        exit(0)
    }

    if noUi {
        runApplyWork()
    } else {
        DispatchQueue.global(qos: .userInitiated).async {
            runApplyWork()
        }
        NSApplication.shared.run()
    }

default:
    fputs("Unknown command: \(command)\n", stderr)
    exit(2)
}
