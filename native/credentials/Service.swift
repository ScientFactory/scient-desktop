import Foundation
import CryptoKit
import AppKit
import LocalAuthentication

@main final class Service: NSObject, NSXPCListenerDelegate {
    static func main() {
        let listener = NSXPCListener.service()
        let delegate = Service()
        listener.delegate = delegate
        withExtendedLifetime(delegate) { listener.resume() }
    }

    func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        // Electron's signed executable can also run arbitrary scripts. Require
        // a direct child of the running desktop app from this bundle.
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard let rule = requirement(Identity.client),
              connection.effectiveUserIdentifier == getuid(),
              proc_pidinfo(connection.processIdentifier, PROC_PIDTBSDINFO, 0, &info, size) == size,
              let parent = NSRunningApplication.runningApplications(withBundleIdentifier: Identity.client)
                .first(where: { $0.processIdentifier == pid_t(info.pbi_ppid) }),
              parent.bundleURL?.standardizedFileURL == Bundle.main.bundleURL.deletingLastPathComponent()
                .deletingLastPathComponent().deletingLastPathComponent().standardizedFileURL
        else { return false }
        // A service listener supports requirements only on the accepted connection.
        connection.setCodeSigningRequirement(rule)
        connection.exportedInterface = NSXPCInterface(with: VaultProtocol.self)
        let development = Identity.client != "com.scientfactory.scient"
        connection.exportedObject = Session(keyForAccount: { account, create, silent in
            try Vault.key(account: account, create: create, silent: silent, development: development)
        }, confirmMove: { approval, done in
            let context = LAContext()
            let reason: String
            switch approval {
            case .upgrade:
                reason = "Move this Scient vault to a new Keychain key"
            case .restore:
                reason = "Allow older Scient apps and the CLI to open this vault using standard Keychain access"
            case .reuse:
                reason = "Reuse an existing standard key that Scient cannot verify for this vault. Anyone with that key and the vault files could read your accounts. Cancel if unsure."
            }
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { allowed, _ in
                done(allowed)
                context.invalidate()
            }
        })
        connection.resume()
        return true
    }
}
