import Foundation
import Security

/// Keep the account-scoped observations in the same atomic Keychain record
/// across access-token rotations and same-account sign-in.
struct SavedSession: Codable {
    var credential: Credential
    var rotation: Rotation?
    var pending = PendingPages()
    private var outbox: ReadingOutbox?
    var activity: ReadingOutbox {
        get { outbox ?? ReadingOutbox() }
        set { outbox = newValue }
    }

    func overlay(_ book: Book) -> Book { activity.overlay(pending.overlay(book)) }
    // Optional for sessions written by previous versions.
    private var rejected: [String: RejectedPage]?

    struct RejectedPage: Codable {
        let change: Change
        let fileVersion: String?
        let countMismatch: Bool
        var pendingSince: Int?
    }

    init(credential: Credential, recovering old: SavedSession? = nil) {
        self.credential = credential
        if let old, old.credential.user.id == credential.user.id,
           old.credential.resetVersion == credential.resetVersion {
            pending = old.pending
            outbox = old.outbox
            rejected = old.rejected
        }
    }

    var oldestProgressAt: Int? {
        let failed = rejected?.values.lazy.map { $0.pendingSince ?? $0.change.operationAt }.min()
        return [pending.oldestPendingAt, failed].compactMap { $0 }.min()
    }

    var latestFailure: RejectedPage? {
        rejected?.values.max(by: { $0.change.operationAt < $1.change.operationAt })
    }

    func hasFailure(for key: String) -> Bool { rejected?[key] != nil }

    mutating func capture(_ book: Book, page: Int, at time: Int, confirmed: Book) -> Bool {
        let failure = rejected?[book.id]
        let since = failure?.change.createdAt == book.createdAt ? failure?.pendingSince ?? failure?.change.operationAt : nil
        pending.capture(book, page: page, at: time, retrySince: since)
        guard let change = pending.entries[book.id], change.page == page else { return false }
        if rejected?[book.id]?.countMismatch == true, let limit = confirmed.pageCount, page > limit {
            // Keep the latest local turn without repeating a known invalid write.
            reject(change, book: confirmed, countMismatch: true)
        } else {
            rejected?.removeValue(forKey: book.id)
        }
        return true
    }

    mutating func reject(_ change: Change, book: Book, countMismatch: Bool) {
        guard pending.entries[change.key]?.mutationId == change.mutationId else { return }
        if rejected == nil { rejected = [:] }
        rejected?[change.key] = RejectedPage(change: change, fileVersion: book.row.fileVersion,
                                             countMismatch: countMismatch, pendingSince: pending.since(change))
        pending.discard(change.key)
    }

    mutating func discard(_ key: String) {
        pending.discard(key)
        activity.discard(key)
        rejected?.removeValue(forKey: key)
    }

    mutating func reconcile(_ books: [String: Book]) {
        pending.reconcile(Array(books.values))
        activity.reconcile(books)
        guard let rejected else { return }
        for key in rejected.keys {
            if let book = books[key] { reconsiderFailure(for: book) }
            else { discard(key) }
        }
    }

    // Only authoritative catalog metadata can unlock a rejected observation.
    // Never forward the renderer's page count or apply the page to a new PDF.
    mutating func reconsiderFailure(for book: Book) {
        guard let failure = rejected?[book.id] else { return }
        let change = failure.change
        guard change.createdAt == book.createdAt, failure.fileVersion == book.row.fileVersion,
              !book.sources.isEmpty, pending.entries[book.id] == nil,
              (book.operationAt ?? 0) < change.operationAt,
              book.row.revision <= change.baseRevision || book.operationAt != nil else {
            rejected?.removeValue(forKey: book.id)
            return
        }
        guard failure.countMismatch, let count = book.pageCount, change.page <= count else { return }
        rejected?.removeValue(forKey: book.id)
        pending.capture(book, page: change.page, at: change.operationAt, retrySince: failure.pendingSince)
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
