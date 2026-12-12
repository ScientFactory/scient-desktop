import Foundation
import CryptoKit
import AppKit

// One key per connection, forgotten when the server exits. No operation returns
// the key, accepts a Keychain service name, or chooses another app's identity.
final class Session: NSObject, VaultProtocol {
    private var opened: (String, SymmetricKey)?
    private let queue = DispatchQueue(label: "scient.credentials.vault")

    func perform(_ operation: Int32, account: String, name: String, data: Data,
                 reply: @escaping (Data?, Bool) -> Void) {
        queue.async {
            do {
                guard account.count == 64, account.allSatisfy({ $0.isHexDigit }) else { throw VaultFailure.invalid }
                if operation == 0 || operation == 1 || operation == 4 {
                    if Identity.client != "com.scientfactory.scient" {
                        let installed = FileManager.default.homeDirectoryForCurrentUser
                            .appendingPathComponent(".scient-next/userdata").path
                        let protected = SHA256.hash(data: Data(installed.utf8)).map { String(format: "%02x", $0) }.joined()
                        guard account.lowercased() != protected else { throw VaultFailure.invalid }
                    }
                    if let (owner, _) = self.opened {
                        guard owner == account else { throw VaultFailure.invalid }
                        reply(Data(), false)
                        return
                    }
                    let key = try Vault.key(account: account, create: operation == 1, silent: operation == 4)
                    self.opened = (account, key)
                    reply(Data(), false)
                    return
                }
                guard let (owner, key) = self.opened else {
                    reply(nil, true)
                    return
                }
                guard account == owner,
                      operation == 2 || operation == 3 else { throw VaultFailure.invalid }
                reply(try Vault.transform(data, named: name, with: key, encrypt: operation == 2), false)
            } catch {
                reply(nil, false)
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
