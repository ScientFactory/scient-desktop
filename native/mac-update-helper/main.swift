import AppKit
import Darwin
import Foundation
import Security

// SCIENT-OWNED: Native macOS update helper for reversible staging, Apple Security.framework
// verification, kqueue exit waiting, atomic APFS bundle swap, independent progress window,
// quiet relaunch preservation, and crash-rollback protection.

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
    var visibleProgress: Bool
    var preserveQuietRelaunch: Bool
    var quietWindowMode: String?
    var startedAt: Int64
    var stageStartedAt: Int64
    var updatedAt: Int64
    var expiresAt: Int64
    var ownerPid: Int32
    var helperPid: Int32?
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
    let fromVersion: String
    let targetVersion: String
    let targetAppPath: String
    let backupAppPath: String
    let swappedAtMs: Int64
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

    // Strict, deep signature validation including nested binaries and resources.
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

    // Signed reference app MUST match TeamIdentifier (prevents cross-signer replacement).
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

func waitForPidExit(_ pid: pid_t, timeoutSeconds: Double) -> Bool {
    if pid <= 0 { return true }
    if kill(pid, 0) != 0 && errno == ESRCH { return true }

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
        let sec = Int(timeoutSeconds)
        let nsec = Int((timeoutSeconds - Double(sec)) * 1_000_000_000.0)
        var ts = timespec(tv_sec: sec, tv_nsec: nsec)
        let rc = kevent(kq, &change, 1, &event, 1, &ts)
        if rc > 0 { return true }
        if rc < 0 && errno == ESRCH { return true }
        if kill(pid, 0) != 0 && errno == ESRCH { return true }
        return false
    }

    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while Date() < deadline {
        if kill(pid, 0) != 0 && errno == ESRCH { return true }
        usleep(25_000)
    }
    return kill(pid, 0) != 0 && errno == ESRCH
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

func updateSessionStage(_ path: String, stage: String, detail: String? = nil, errorMessage: String? = nil) -> UpdateSession? {
    guard var session = readSession(path) else { return nil }
    let now = nowMs()
    if session.stage != stage {
        session.stageStartedAt = now
    }
    session.stage = stage
    session.updatedAt = now
    session.helperPid = getpid()
    if let detail { session.detail = detail }
    if let errorMessage { session.errorMessage = errorMessage }
    writeSession(path, session)
    return session
}

final class HelperProgressController {
    private var window: NSWindow?
    private var titleLabel: NSTextField?
    private var detailLabel: NSTextField?

    func showIfNeeded(title: String, detail: String) {
        DispatchQueue.main.async {
            if self.window == nil {
                let app = NSApplication.shared
                app.setActivationPolicy(.accessory)
                let frame = NSRect(x: 0, y: 0, width: 380, height: 150)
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
                let spinner = NSProgressIndicator(frame: NSRect(x: 178, y: 98, width: 24, height: 24))
                spinner.style = .spinning
                spinner.controlSize = .regular
                spinner.startAnimation(nil)
                content.addSubview(spinner)

                let titleField = NSTextField(labelWithString: title)
                titleField.frame = NSRect(x: 20, y: 62, width: 340, height: 22)
                titleField.alignment = .center
                titleField.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
                content.addSubview(titleField)

                let detailField = NSTextField(labelWithString: detail)
                detailField.frame = NSRect(x: 20, y: 24, width: 340, height: 34)
                detailField.alignment = .center
                detailField.font = NSFont.systemFont(ofSize: 11.5)
                detailField.textColor = NSColor.secondaryLabelColor
                detailField.lineBreakMode = .byWordWrapping
                content.addSubview(detailField)

                win.contentView = content
                win.makeKeyAndOrderFront(nil)
                self.window = win
                self.titleLabel = titleField
                self.detailLabel = detailField
            } else {
                self.titleLabel?.stringValue = title
                self.detailLabel?.stringValue = detail
                self.window?.orderFront(nil)
            }
        }
    }

    func close() {
        DispatchQueue.main.async {
            self.window?.close()
            self.window = nil
        }
    }
}

func swapAppBundles(stagedApp: String, targetApp: String) -> (ok: Bool, backupPath: String?, error: String?) {
    let fm = FileManager.default
    let targetParent = (targetApp as NSString).deletingLastPathComponent
    guard !isSymlink(targetApp), !isSymlink(targetParent) else {
        return (false, nil, "Refusing to swap through a symbolic link")
    }
    guard fm.isWritableFile(atPath: targetParent) else {
        return (false, nil, "Install directory is not writable: \(targetParent)")
    }

    let backupPath = "\(targetApp).scient-previous.\(getpid())"
    _ = try? fm.removeItem(atPath: backupPath)

    // 1. Atomic move of existing app to sibling backup path.
    if fm.fileExists(atPath: targetApp) {
        if rename(targetApp, backupPath) != 0 {
            let err = String(cString: strerror(errno))
            return (false, nil, "Could not move existing app aside: \(err)")
        }
    }

    // 2. Move staged app into target path (instant rename on same APFS volume, clonefile/copy fallback cross-volume).
    var installed = false
    if rename(stagedApp, targetApp) == 0 {
        installed = true
    } else if errno == EXDEV {
        let rc = runProcess("/usr/bin/ditto", [stagedApp, targetApp])
        installed = (rc == 0)
    }

    if !installed {
        let err = String(cString: strerror(errno))
        // Roll back immediately so the user never loses their working app!
        _ = try? fm.removeItem(atPath: targetApp)
        if fm.fileExists(atPath: backupPath) {
            _ = rename(backupPath, targetApp)
        }
        return (false, nil, "Could not move staged update into place: \(err)")
    }

    return (true, fm.fileExists(atPath: backupPath) ? backupPath : nil, nil)
}

func restoreBackup(targetApp: String, backupPath: String) -> Bool {
    let fm = FileManager.default
    guard fm.fileExists(atPath: backupPath) else { return false }
    let failedPath = "\(targetApp).scient-failed.\(getpid())"
    _ = try? fm.removeItem(atPath: failedPath)
    _ = rename(targetApp, failedPath)
    let ok = rename(backupPath, targetApp) == 0
    if ok {
        _ = try? fm.removeItem(atPath: failedPath)
    }
    return ok
}

func launchAppBundle(targetApp: String, quiet: Bool, hide: Bool) -> pid_t? {
    let config = NSWorkspace.OpenConfiguration()
    config.activates = !quiet
    config.hides = hide
    config.createsNewApplicationInstance = true
    if quiet {
        config.arguments = ["--scient-quiet-relaunch"]
    }
    let sem = DispatchSemaphore(value: 0)
    var launchedPid: pid_t? = nil
    NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: targetApp), configuration: config) { app, _ in
        launchedPid = app?.processIdentifier
        sem.signal()
    }
    _ = sem.wait(timeout: .now() + 15.0)
    return launchedPid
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
    fputs("Usage: scient-update-helper <verify|stage|apply> [options]\n", stderr)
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

    let progressUi = noUi ? nil : HelperProgressController()
    let runApplyWork = {
        var session = updateSessionStage(sessionPath, stage: "installing", detail: "Installing Scient \(expectedVersion)…")
        if let s = session, s.visibleProgress {
            progressUi?.showIfNeeded(
                title: "Installing Scient \(expectedVersion)…",
                detail: "Scient will reopen automatically once installation finishes."
            )
        }

        // Wait cleanly for old Electron app to exit (instant wakeup via kqueue).
        if oldPid > 0 && !waitForPidExit(oldPid, timeoutSeconds: 45.0) {
            _ = updateSessionStage(sessionPath, stage: "failed", errorMessage: "Previous Scient process did not exit in time.")
            progressUi?.close()
            exit(1)
        }

        // Re-read session in case user clicked Dock/file while old app was exiting.
        session = readSession(sessionPath) ?? session
        if let s = session, s.visibleProgress {
            progressUi?.showIfNeeded(
                title: "Installing Scient \(expectedVersion)…",
                detail: "Applying verified update…"
            )
        }

        // Re-verify staged bundle right before swap (never bypass native verification).
        let verified = verifyBundle(
            appPath: stagedApp,
            expectedVersion: expectedVersion,
            referenceAppPath: referenceApp,
            allowUnsigned: allowUnsigned
        )
        guard verified.ok else {
            _ = updateSessionStage(sessionPath, stage: "failed", errorMessage: verified.error ?? "Native verification failed.")
            progressUi?.close()
            exit(1)
        }

        let swap = swapAppBundles(stagedApp: stagedApp, targetApp: targetApp)
        guard swap.ok else {
            _ = updateSessionStage(sessionPath, stage: "failed", errorMessage: swap.error ?? "Could not swap application bundle.")
            progressUi?.close()
            exit(1)
        }

        if let backupPath = swap.backupPath, let rollbackPath {
            let record = RollbackRecord(
                schemaVersion: 1,
                fromVersion: session?.fromVersion ?? "",
                targetVersion: expectedVersion,
                targetAppPath: targetApp,
                backupAppPath: backupPath,
                swappedAtMs: nowMs()
            )
            if let data = try? JSONEncoder().encode(record) {
                try? data.write(to: URL(fileURLWithPath: rollbackPath), options: .atomic)
            }
        }

        // Re-read session right after swap: ordinary Quit stays closed unless user explicitly reopened!
        let postSwapSession = readSession(sessionPath) ?? session
        if postSwapSession?.reopenAfterInstall == false {
            _ = try? FileManager.default.removeItem(atPath: sessionPath)
            progressUi?.close()
            exit(0)
        }

        _ = updateSessionStage(sessionPath, stage: "launching", detail: "Starting Scient \(expectedVersion)…")
        if postSwapSession?.visibleProgress == true {
            progressUi?.showIfNeeded(
                title: "Starting Scient \(expectedVersion)…",
                detail: "Your projects and open threads will reopen automatically."
            )
        }

        let quiet = postSwapSession?.preserveQuietRelaunch == true
        let hide = quiet && (postSwapSession?.quietWindowMode == "hidden" || postSwapSession?.quietWindowMode == "windowless")
        guard let launchedPid = launchAppBundle(targetApp: targetApp, quiet: quiet, hide: hide) else {
            if let backupPath = swap.backupPath {
                _ = restoreBackup(targetApp: targetApp, backupPath: backupPath)
            }
            _ = updateSessionStage(sessionPath, stage: "failed", errorMessage: "Updated Scient could not launch; restored previous version.")
            progressUi?.close()
            exit(1)
        }

        // Wait until the new app claims the session (or exits quickly) so progress handoff is seamless.
        let handoffDeadline = Date().addingTimeInterval(20.0)
        while Date() < handoffDeadline {
            if let latest = readSession(sessionPath) {
                if latest.newAppPid != nil || latest.stage == "starting-backend" || latest.stage == "restoring-workspace" || latest.stage == "usable" {
                    break
                }
            } else {
                // Session already completed and removed!
                break
            }
            if kill(launchedPid, 0) != 0 && errno == ESRCH {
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
