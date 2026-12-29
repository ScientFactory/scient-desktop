import Foundation
import CryptoKit

// One key per connection, forgotten when the server exits. No operation returns
// the key, accepts a Keychain service name, or chooses another app's identity.
final class Session: NSObject, VaultProtocol {
    private let keyForAccount: (String, Bool, Bool) throws -> SymmetricKey
    enum Approval: Int32 { case upgrade = 6, restore = 7, reuse = 8 }
    private let confirmMove: (Approval, @escaping (Bool) -> Void) -> Void

    init(keyForAccount: @escaping (String, Bool, Bool) throws -> SymmetricKey,
         confirmMove: @escaping (Approval, @escaping (Bool) -> Void) -> Void) {
        self.keyForAccount = keyForAccount
        self.confirmMove = confirmMove
        super.init()
    }

    private var opened: (String, SymmetricKey)?
    private let queue = DispatchQueue(label: "scient.credentials.vault")

    func perform(_ operation: Int32, account: String, name: String, data: Data,
                 reply: @escaping (Data?, Int32) -> Void) {
        queue.async {
            do {
                guard account.count == 64, account.allSatisfy({ $0.isHexDigit }) else { throw VaultFailure.unavailable }
                if operation == 5 {
                    // Always read the item again, even if this process still has an open session.
                    let fresh = try self.keyForAccount(account, false, true)
                    let check = try Vault.transform(data, named: "accounts-vault", with: fresh, encrypt: false)
                    guard check.isEmpty else { throw VaultFailure.invalid }
                    reply(Data(), 0)
                    return
                }
                if let approval = Approval(rawValue: operation) {
                    self.confirmMove(approval) { allowed in
                        reply(allowed ? Data() : nil, allowed ? 0 : VaultFailure.denied.rawValue)
                    }
                    return
                }
                if operation == 0 || operation == 1 || operation == 4 {
                    if let (owner, _) = self.opened {
                        guard operation != 1, owner == account else { throw VaultFailure.invalid }
                        reply(Data(), 0)
                        return
                    }
                    let key = try self.keyForAccount(account, operation == 1, operation == 4)
                    self.opened = (account, key)
                    reply(Data(), 0)
                    return
                }
                guard let (owner, key) = self.opened else {
                    reply(nil, -2)
                    return
                }
                guard account == owner,
                      operation == 2 || operation == 3 else { throw VaultFailure.unavailable }
                reply(try Vault.transform(data, named: name, with: key, encrypt: operation == 2), 0)
            } catch let failure as VaultFailure {
                reply(nil, failure.rawValue)
            } catch {
                reply(nil, VaultFailure.invalid.rawValue)
            }
        }
    }
}
