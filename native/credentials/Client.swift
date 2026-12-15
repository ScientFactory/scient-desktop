import Foundation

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
