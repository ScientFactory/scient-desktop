import CryptoKit
import Foundation
import Security

enum VaultFailure: Int32, Error {
    case invalid = -1, unavailable = -3, missing = -4, interaction = -5, denied = -6, duplicate = -7
    static func check(_ status: OSStatus) throws {
        switch status {
        case errSecSuccess: return
        case errSecItemNotFound: throw VaultFailure.missing
        case errSecInteractionNotAllowed: throw VaultFailure.interaction
        case errSecAuthFailed, errSecUserCanceled: throw VaultFailure.denied
        case errSecDuplicateItem: throw VaultFailure.duplicate
        default: throw VaultFailure.unavailable
        }
    }
}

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
        try VaultFailure.check(status)
        guard status == errSecSuccess, let data = result as? Data else { throw VaultFailure.unavailable }
        return data
    }

    static func key(account: String, create: Bool, silent: Bool = false,
                    development: Bool = false) throws -> SymmetricKey {
        var query = item(development ? "Scient Accounts (Development)" : "Scient Accounts", account)
        if create {
            guard !silent else { throw VaultFailure.invalid }
            let key = SymmetricKey(size: .bits256)
            query[kSecValueData as String] = key.withUnsafeBytes { Data($0).base64EncodedData() }
            try VaultFailure.check(SecItemAdd(query as CFDictionary, nil))
            return key
        }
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
        guard let bytes = Data(base64Encoded: try read(query)), bytes.count == 32 else {
            throw VaultFailure.invalid
        }
        return SymmetricKey(data: bytes)
    }
}
