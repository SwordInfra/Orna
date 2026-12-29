import Foundation
import Security

/// The extension can submit using a currently valid device token, never rotate
/// it or see saved progress. The main Keychain record stays app-private.
struct ShareAccess: Codable, Equatable {
    static let group = "group.dev.swordlab.orna"
    let owner: ShareOwner
    let email: String
    let token: String
    let expiresAt: Int
    let plan: String
    let syncLocal: Bool

    init(_ auth: Credential, plan: String, syncLocal: Bool) {
        owner = ShareOwner(auth)
        email = auth.user.email
        token = auth.accessToken
        expiresAt = auth.expiresAt
        self.plan = plan
        self.syncLocal = syncLocal
    }

    static var inbox: ShareInbox? {
        guard let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) else { return nil }
        return ShareInbox(root: root.appendingPathComponent("SharedBooks", isDirectory: true))
    }

    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.swordlab.orna.share",
         kSecAttrAccount as String: "active",
         kSecAttrAccessGroup as String: group]
    }

    static func load() -> Self? {
        var query = Self.query
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    #if !SHARE_EXTENSION
    func publish() {
        guard Self.load() != self, let data = try? JSONEncoder().encode(self) else { return }
        let fields: [String: Any] = [kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(Self.query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            SecItemAdd(Self.query.merging(fields) { _, new in new } as CFDictionary, nil)
        }
    }

    static func clear() {
        SecItemDelete(query as CFDictionary)
        inbox?.clear()
    }
    #endif
}
