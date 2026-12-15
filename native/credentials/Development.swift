import CryptoKit
import Foundation
import LocalAuthentication

// Runs only on explicit request from the registered identity checkout. No
// installed credentials, service names or Keychain account ids are accepted.
@main enum Development {
    struct Registration: Decodable { let checkout: String }
    struct Grant: Decodable {
        let id: String
        let root: String
        let identity: String
        let sequence: Int
        let revoked: Bool?
    }
    struct Request: Decodable {
        let grant: String?
        let sequence: Int?
        let action: String
        let checkout: String
        let key: Data
        let source: [String:Data]
        let target: [String:Data]
    }
    struct Reply: Encodable { let source: [String:Data]; let target: [String:Data] }
    struct Save: Decodable { let records: [String:Data] }

    static func send<T: Encodable>(_ value:T) throws {
        FileHandle.standardOutput.write(try JSONEncoder().encode(value) + Data([10]))
    }
    static func receive<T: Decodable>(_ type:T.Type) throws -> T {
        guard let line = readLine() else { throw VaultFailure.invalid }
        return try JSONDecoder().decode(type, from: Data(line.utf8))
    }
    static func open(_ state:URL, records:[String:Data]) throws -> SymmetricKey {
        let marker = try Data(contentsOf: state.appendingPathComponent("secrets/accounts-vault.bin"))
        guard marker.count == 46, marker.first == 2, records["accounts-vault"] == marker.suffix(29)
        else { throw VaultFailure.invalid }
        let account = SHA256.hash(data: Data(state.path.utf8) + marker.dropFirst().prefix(16))
            .map { String(format:"%02x", $0) }.joined()
        let key = try Vault.key(account: account, create:false, development:true)
        guard try Vault.transform(marker.suffix(29), named:"accounts-vault", with:key, encrypt:false).isEmpty
        else { throw VaultFailure.invalid }
        return key
    }
    static func convert(_ records:[String:Data], _ from:SymmetricKey, _ to:SymmetricKey) throws -> [String:Data] {
        var output = [String:Data]()
        for (name, bytes) in records {
            guard name.range(of: #"^(accounts-(vault|state|activity|value-[0-9a-f-]{36})|connector-[0-9a-f-]{36}|custom-model-[^/]+)$"#,options:.regularExpression) != nil else { throw VaultFailure.invalid }
            let plain = try Vault.transform(bytes,named:name,with:from,encrypt:false)
            let sealed = try Vault.transform(plain,named:name,with:to,encrypt:true)
            guard try Vault.transform(sealed,named:name,with:to,encrypt:false) == plain else { throw VaultFailure.invalid }
            output[name] = sealed
        }
        return output
    }
    static func main() async {
        do {
            let req = try receive(Request.self)
            let fm = FileManager.default
            let root = fm.homeDirectoryForCurrentUser.appendingPathComponent(".scient-next/dev-identity")
            let registration = try JSONDecoder().decode(Registration.self, from: Data(contentsOf:root.appendingPathComponent("dev-identity-home.json")))
            let home = URL(fileURLWithPath:registration.checkout).appendingPathComponent(".scient-next/scient-next-dev")
            let checkout = URL(fileURLWithPath:req.checkout).standardizedFileURL
            let target = checkout.appendingPathComponent(".scient-next/scient-next-dev")
            let local = req.action == "refresh"
            guard req.key.count==32, ["trust","sync","refresh"].contains(req.action),
                  home.resolvingSymlinksInPath().path == root.appendingPathComponent("scient-next-dev").path,
                  checkout.path == req.checkout, !req.checkout.unicodeScalars.contains(where:CharacterSet.controlCharacters.contains),
                  local ? req.checkout == registration.checkout : target.resolvingSymlinksInPath().path == target.path
            else { throw VaultFailure.invalid }
            func verifyGrant() throws {
                guard req.action == "sync" else { return }
                let digest = SHA256.hash(data: Data(req.checkout.utf8)).map { String(format:"%02x",$0) }.joined()
                let file = root.appendingPathComponent("worktree-grants/\(digest).json")
                let grant = try JSONDecoder().decode(Grant.self, from: Data(contentsOf:file))
                let attrs = try fm.attributesOfItem(atPath:checkout.path)
                guard let device = attrs[.systemNumber] as? NSNumber,
                      let inode = attrs[.systemFileNumber] as? NSNumber,
                      grant.identity == "\(device):\(inode)", grant.root == req.checkout,
                      grant.id == req.grant, grant.sequence == req.sequence, grant.revoked != true
                else { throw VaultFailure.denied }
            }
            try verifyGrant()
            let context = LAContext()
            let purpose = req.action == "trust" ? "Trust this checkout for development identity updates" : "Refresh the protected development vault"
            guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason:purpose + " at " + checkout.path)
            else { throw VaultFailure.denied }
            context.invalidate()
            if req.action == "trust" { try send(true);return }
            try verifyGrant()
            let transfer = SymmetricKey(data:req.key)
            let destination = try open(local ? home : target, records:req.target)
            var source = [String:Data]()
            if !local && !req.source.isEmpty {
                source = try convert(req.source,open(home,records:req.source),transfer)
            }
            try send(Reply(source:source,target:try convert(req.target, destination, transfer)))
            let save = try receive(Save.self)
            try verifyGrant()
            try send(convert(save.records,transfer,destination))
        } catch { exit(1) }
    }
}
