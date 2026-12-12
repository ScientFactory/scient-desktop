import Foundation
import CryptoKit
import AppKit
import LocalAuthentication

// One key per connection, forgotten when the server exits. No operation returns
// the key, accepts a Keychain service name, or chooses another app's identity.
final class Session: NSObject, VaultProtocol {
    private var opened: (String, SymmetricKey)?
    private let queue = DispatchQueue(label: "scient.credentials.vault")

    func perform(_ operation: Int32, account: String, name: String, data: Data,
                 reply: @escaping (Data?, Int32) -> Void) {
        queue.async {
            do {
                guard account.count == 64, account.allSatisfy({ $0.isHexDigit }) else { throw VaultFailure.invalid }
                let development = Identity.client != "com.scientfactory.scient"
                if operation == 5 {
                    // Always read the item again, even if this process still has an open session.
                    let fresh = try Vault.key(account: account, create: false, silent: true, development: development)
                    let check = try Vault.transform(data, named: "accounts-vault", with: fresh, encrypt: false)
                    guard check.isEmpty else { throw VaultFailure.invalid }
                    reply(Data(), 0)
                    return
                }
                if operation == 6 {
                    let context = LAContext()
                    context.evaluatePolicy(.deviceOwnerAuthentication,
                        localizedReason: "Move this Scient vault to a new Keychain key") { allowed, _ in
                        reply(allowed ? Data() : nil, allowed ? 0 : VaultFailure.denied.rawValue)
                        context.invalidate()
                    }
                    return
                }
                if operation == 0 || operation == 1 || operation == 4 {
                    if let (owner, _) = self.opened {
                        guard operation != 1, owner == account else { throw VaultFailure.invalid }
                        reply(Data(), 0)
                        return
                    }
                    let key = try Vault.key(account: account, create: operation == 1, silent: operation == 4, development: development)
                    self.opened = (account, key)
                    reply(Data(), 0)
                    return
                }
                guard let (owner, key) = self.opened else {
                    reply(nil, -2)
                    return
                }
                guard account == owner,
                      operation == 2 || operation == 3 else { throw VaultFailure.invalid }
                reply(try Vault.transform(data, named: name, with: key, encrypt: operation == 2), 0)
            } catch let failure as VaultFailure {
                reply(nil, failure.rawValue)
            } catch {
                reply(nil, VaultFailure.invalid.rawValue)
            }
        }
    }
}

@main final class Service: NSObject, NSXPCListenerDelegate {
    static func main() {
        let listener = NSXPCListener.service()
        let delegate = Service()
        listener.delegate = delegate
        withExtendedLifetime(delegate) { listener.resume() }
    }

    func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
        // Electron's signed executable can also run arbitrary scripts. Only the
        // desktop's own backend child may open a connection.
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
        connection.exportedObject = Session()
        connection.resume()
        return true
    }
}
