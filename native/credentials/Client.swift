import Foundation
import Security

// The standard item belongs to the desktop, not the XPC service. Never fetch
// its contents here. A failed keyring read is not evidence of absence.
func standardItem(_ account: String, _ value: Data?,
                  lookup: (CFDictionary) -> OSStatus = { SecItemCopyMatching($0, nil) },
                  insert: (CFDictionary) -> OSStatus = { SecItemAdd($0, nil) }) -> Int32 {
    guard account.count == 64, account.allSatisfy({ $0.isHexDigit }) else { return -3 }
    var query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "Scient Accounts",
        kSecAttrAccount as String: account
    ]
    if let value {
        guard Data(base64Encoded: value)?.count == 32 else { return -1 }
        query[kSecValueData as String] = value
        switch insert(query as CFDictionary) {
        case errSecSuccess: return 0
        case errSecDuplicateItem: return -7
        default: return -3
        }
    }
    query[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
    return lookup(query as CFDictionary) == errSecItemNotFound ? 0 : -3
}

@_cdecl("scient_standard_item")
public func standardItemRequest(_ account: UnsafePointer<CChar>, _ input: UnsafeRawPointer?,
                                _ count: Int32) -> Int32 {
    guard count == 0 || (count == 44 && input != nil) else { return -1 }
    let data = count == 0 ? nil : input.map { Data(bytes: $0, count: Int(count)) }
    return standardItem(String(cString: account), data)
}

// Called on Koffi workers. Serialize the connection and invalidate it after a
// transport error so a new foreground open can establish another session.
private let lock = NSLock()
private var session: NSXPCConnection?

@_cdecl("scient_vault")
public func request(_ op: Int32, _ account: UnsafePointer<CChar>, _ name: UnsafePointer<CChar>,
                    _ bytes: UnsafeRawPointer?, _ count: Int32, _ output: UnsafeMutableRawPointer) -> Int32 {
    lock.lock()
    defer { lock.unlock() }
    return autoreleasepool {
        // Request and transport failures must never identify a damaged record (-1).
        guard count >= 0, count < Int32.max - 29, let rule = requirement(Identity.service) else { return -3 }
        if session == nil {
            let connection = NSXPCConnection(serviceName: Identity.service)
            connection.setCodeSigningRequirement(rule)
            connection.remoteObjectInterface = NSXPCInterface(with: VaultProtocol.self)
            connection.resume()
            session = connection
        }
        var status: Int32 = 0
        var result: Data?
        let proxy = session?.synchronousRemoteObjectProxyWithErrorHandler { _ in status = -2 } as? VaultProtocol
        let input = bytes.map { Data(bytes: $0, count: Int(count)) } ?? Data()
        proxy?.perform(op, account: String(cString: account), name: String(cString: name), data: input) { value, code in
            result = value
            status = code
        }
        if status == -2 {
            session?.invalidate()
            session = nil
            return -2
        }
        if status < 0 { return status }
        guard let result, result.count <= Int(count) + 29 else { return -3 }
        result.copyBytes(to: output.assumingMemoryBound(to: UInt8.self), count: result.count)
        return Int32(result.count)
    }
}
