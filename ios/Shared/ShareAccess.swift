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

    // Keep only shelf names and counts for the deferred, expired-token path.
    private struct CachedShelves: Codable {
        let owner: ShareOwner
        let rows: [ShareShelf]
    }

    private static var shelfCache: URL? { inbox?.root.appendingPathComponent("categories.json") }

    func saveShelves(_ rows: [ShareShelf]) {
        guard let path = Self.shelfCache, let data = try? JSONEncoder().encode(CachedShelves(owner: owner, rows: rows)),
              Self.load()?.owner == owner else { return }
        try? FileManager.default.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: path, options: [.atomic, .completeFileProtection])
        var url = path
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }

    var cachedShelves: [ShareShelf] {
        guard let path = Self.shelfCache, let data = try? Data(contentsOf: path),
              let saved = try? JSONDecoder().decode(CachedShelves.self, from: data),
              saved.owner == owner, !saved.rows.isEmpty else {
            return [ShareShelf(id: nil, name: "未分类", count: 0)]
        }
        return saved.rows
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
        if let cache = shelfCache { try? FileManager.default.removeItem(at: cache) }
    }
    #endif
}
