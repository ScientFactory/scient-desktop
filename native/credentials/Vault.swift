import CryptoKit
import Foundation
import Security

enum VaultFailure: Error { case invalid, unavailable, missing }

enum Vault {
    // Matches AccountVault.ts, including the record name as authenticated data.
    static func transform(_ value: Data, named name: String, with key: SymmetricKey, encrypt: Bool) throws -> Data {
        guard key.bitCount == 256, !name.isEmpty else { throw VaultFailure.invalid }
        let aad = Data(name.utf8)
        if encrypt {
            let box = try AES.GCM.seal(value, using: key, authenticating: aad)
            return Data([1]) + Data(box.nonce) + box.tag + box.ciphertext
        }
        guard value.count >= 29, value.first == 1 else { throw VaultFailure.invalid }
        let payload = value.dropFirst()
        let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: payload.prefix(12)),
                                        ciphertext: payload.dropFirst(28),
                                        tag: payload.dropFirst(12).prefix(16))
        return try AES.GCM.open(box, using: key, authenticating: aad)
    }

    static func item(_ service: String, _ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    static func read(_ query: [String: Any]) throws -> Data {
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound { throw VaultFailure.missing }
        guard status == errSecSuccess, let data = result as? Data else { throw VaultFailure.unavailable }
        return data
    }

    static func key(account: String, create: Bool, silent: Bool = false) throws -> SymmetricKey {
        var query = item("Scient Accounts", account)
        if silent {
            guard !create else { throw VaultFailure.invalid }
            // This is a login Keychain item. Disable UI for the legacy API as
            // well as SecItem on this worker during a background lookup.
            query[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
            guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else {
                throw VaultFailure.unavailable
            }
        }
        defer { if silent { SecKeychainSetUserInteractionAllowed(true) } }
        do {
            guard let bytes = Data(base64Encoded: try read(query)), bytes.count == 32 else {
                throw VaultFailure.invalid
            }
            return SymmetricKey(data: bytes)
        } catch VaultFailure.missing where create {
            let key = SymmetricKey(size: .bits256)
            query[kSecValueData as String] = key.withUnsafeBytes { Data($0).base64EncodedData() }
            // Add only. A race, a denial or a malformed item must never replace a key.
            guard SecItemAdd(query as CFDictionary, nil) == errSecSuccess else { throw VaultFailure.unavailable }
            return key
        }
    }
}
