import Foundation
import Security

/// Credentials, an in-flight rotation and unsent pages belong to one login.
struct SavedSession: Codable {
    var credential: Credential
    var rotation: Rotation?
    var pending = PendingPages()

    init(credential: Credential, recovering old: SavedSession? = nil) {
        self.credential = credential
        if let old, old.credential.user.id == credential.user.id,
           old.credential.resetVersion == credential.resetVersion {
            pending = old.pending
        }
    }
}

enum Vault {
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.swordlab.orna.mobile",
         kSecAttrAccount as String: "current"]
    }
    static func load() throws -> SavedSession? {
        var params = query
        params[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(params as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw ServiceError("vault") }
        return try JSONDecoder().decode(SavedSession.self, from: data)
    }
    static func store(_ session: SavedSession) throws {
        let fields: [String: Any] = [
            kSecValueData as String: try JSONEncoder().encode(session),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        var status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            let params = query.merging(fields) { _, new in new }
            status = SecItemAdd(params as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw ServiceError("vault") }
    }
    static func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ServiceError("vault") }
    }
}
