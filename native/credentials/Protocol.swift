import Foundation
import Security

@objc(ScientVaultProtocol) protocol VaultProtocol {
    func perform(_ operation: Int32, account: String, name: String, data: Data,
                 reply: @escaping (Data?, Int32) -> Void)
}

// Require the other end's signing team AND the specific binary identifier. Never
// substitute a pid, path or a string supplied by the client for an XPC requirement.
func requirement(_ identifier: String) -> String? {
    var code: SecCode?
    var signed: SecStaticCode?
    var details: CFDictionary?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
          SecCodeCopyStaticCode(code, [], &signed) == errSecSuccess, let signed,
          SecCodeCopySigningInformation(signed, SecCSFlags(rawValue: kSecCSSigningInformation), &details) == errSecSuccess,
          let team = (details as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String
    else { return nil }
    return "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(team)\""
}
