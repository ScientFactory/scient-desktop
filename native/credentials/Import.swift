import CryptoKit
import Foundation
import LocalAuthentication

// Developer-only, single-use transfer. No UI automation and no "remember" for
// a command run from a mutable checkout. The Mac authenticates the owner.
@main enum Import {
    struct Transfer: Codable {
        let account: String
        let generation: Data?
        let key: Data
        let records: [String: Data]
    }

    static func authorize() async throws {
        let context = LAContext()
        defer { context.invalidate() }
        let allowed = try await context.evaluatePolicy(.deviceOwnerAuthentication,
            localizedReason: "Copy saved Scient accounts into your local development apps")
        guard allowed else { throw VaultFailure.unavailable }
    }

    static func main() async {
        do {
            let input = FileHandle.standardInput.readDataToEndOfFile()
            let transfer = try JSONDecoder().decode(Transfer.self, from: input)
            guard transfer.key.count == 32, transfer.records["accounts-vault"] != nil else {
                throw VaultFailure.invalid
            }
            let destination = SymmetricKey(data: transfer.key)
            let home = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".scient-next/userdata").path
            let account = SHA256.hash(data: Data(home.utf8)).map { String(format: "%02x", $0) }.joined()
            // The caller may have a custom HOME. Never let it choose a different Keychain item.
            guard transfer.account == account else { exit(2) }
            let generation = transfer.generation ?? Data()
            guard transfer.generation == nil || generation.count == 16 else { exit(2) }
            let item = SHA256.hash(data: Data(home.utf8) + generation).map { String(format: "%02x", $0) }.joined()
            let source: SymmetricKey
            do {
                try await authorize()
                source = try Vault.key(account: item, create: false)
            } catch {
                exit(1)
            }
            let output = try rewrap(transfer.records, source: source, destination: destination)
            FileHandle.standardOutput.write(try JSONEncoder().encode(output))
        } catch {
            exit(3)
        }
    }

    static func rewrap(_ records: [String: Data], source: SymmetricKey, destination: SymmetricKey) throws -> [String: Data] {
        var output = [String: Data]()
        for (name, value) in records {
            guard name.range(of: #"^(accounts-(vault|state|activity|value-[0-9a-f-]{36})|connector-[0-9a-f-]{36}|custom-model-.+)$"#,
                             options: .regularExpression) != nil else { throw VaultFailure.invalid }
            let plain = try Vault.transform(value, named: name, with: source, encrypt: false)
            output[name] = try Vault.transform(plain, named: name, with: destination, encrypt: true)
        }
        return output
    }
}
