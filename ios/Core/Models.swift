import Foundation

enum Wire {
    static func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return try d.decode(type, from: data)
    }
    static func encode<T: Encodable>(_ value: T) throws -> Data {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        return try e.encode(value)
    }
}

struct AccountUser: Codable, Equatable {
    let id, name, email: String
}
struct Credential: Codable {
    let accessToken, refreshToken, deviceId: String
    let expiresAt: Int
    let user: AccountUser
    let plan: String
    let resetVersion: Int
}
struct Rotation: Codable {
    let refreshToken, nextAccessToken, nextRefreshToken: String
}
struct Admission: Decodable {
    let syncLocalPdfs: Bool
    let plan: String
    let resetVersion: Int
}
struct LibraryPage: Decodable {
    let records: [LibraryRow]
    let nextCursor: Int
    let hasMore: Bool
    let plan, onlinePdfPreference: String
    let syncLocalPdfs: Bool
    let resetVersion: Int
    var books: [Book] {
        records.filter { ["online_pdf", "local_pdf"].contains($0.source) }.map {
            Book($0, plan: plan, syncLocal: syncLocalPdfs, cloudFirst: onlinePdfPreference == "cloud")
        }
    }
}
struct LibraryRow: Decodable, Hashable {
    var key, title, source: String
    var url: String?
    var createdAt, revision: Int
    var page, pageCount, operationAt: Int?
    var stored, cover: Bool
}

struct Book: Identifiable, Hashable {
    enum Source: Equatable { case cloud, origin(URL) }
    var chapter: String?
    var author: String?
    var sourceFailure: String?
    var row: LibraryRow
    let plan: String
    let syncLocal, cloudFirst: Bool

    init(_ row: LibraryRow, plan: String, syncLocal: Bool, cloudFirst: Bool) {
        self.row = row
        self.plan = plan
        self.syncLocal = syncLocal
        self.cloudFirst = cloudFirst
    }
    var id: String { row.key }
    var title: String { row.title }
    var page: Int? { row.page }
    var pageCount: Int? { row.pageCount }
    var operationAt: Int? { row.operationAt }
    var createdAt: Int { row.createdAt }
    var local: Bool { row.source == "local_pdf" }
    var hasCover: Bool { row.cover }
    var unavailableReason: String? {
        if let sourceFailure { return sourceFailure }
        if local {
            if plan != "pro" { return "仅原设备可读" }
            if !syncLocal { return "本地文件同步未开启" }
            if !row.stored { return "暂无云端文件" }
        }
        return sources.isEmpty ? "原链接不可用" : nil
    }
    var sources: [Source] {
        if local { return plan == "pro" && syncLocal && row.stored ? [.cloud] : [] }
        var list: [Source] = row.stored ? [.cloud] : []
        if let address = row.url, let url = URL(string: address),
           url.scheme?.lowercased() == "https", url.host?.isEmpty == false,
           url.user == nil, url.password == nil {
            list.insert(.origin(url), at: cloudFirst ? list.count : 0)
        }
        return list
    }
    func canResume(_ previous: Book) -> Bool {
        id == previous.id && createdAt == previous.createdAt && row.source == previous.row.source && !sources.isEmpty
    }

    // The shared catalog has no author. Preserve only what this login read
    // from this generation of the PDF, and never send it in a progress write.
    func retainingDetails(from previous: Book?) -> Book {
        guard let previous, id == previous.id, createdAt == previous.createdAt else { return self }
        var copy = self
        if previous.page == page { copy.chapter = previous.chapter }
        copy.author = previous.author
        if copy.row.pageCount == nil { copy.row.pageCount = previous.pageCount }
        return copy
    }

    static func recent(_ a: Self, _ b: Self) -> Bool {
        let x = a.operationAt ?? a.createdAt, y = b.operationAt ?? b.createdAt
        return x == y ? a.id < b.id : x > y
    }
}

struct Position: Decodable {
    let page, revision: Int
    let operationAt: Int?
}
struct ProgressResult: Decodable {
    let status: String
    let record: Position?
}
struct Change: Codable, Equatable {
    let key: String
    let createdAt, page, operationAt: Int
    var baseRevision: Int
    var mutationId = UUID().uuidString.lowercased()
}

struct PendingPages: Codable {
    private(set) var entries: [String: Change] = [:]

    mutating func capture(_ book: Book, page: Int, at time: Int) {
        guard page > 0, page <= (book.pageCount ?? 10_000_000), page != book.page else { return }
        entries[book.id] = Change(key: book.id, createdAt: book.createdAt, page: page,
                                  operationAt: time, baseRevision: book.row.revision)
    }
    mutating func merge(_ key: String, remote: Position) {
        guard var change = entries[key], remote.revision >= change.baseRevision else { return }
        if let t = remote.operationAt, t >= change.operationAt {
            entries.removeValue(forKey: key)
        } else if remote.revision > change.baseRevision {
            guard remote.operationAt != nil else { entries.removeValue(forKey: key); return }
            change.baseRevision = remote.revision
            change.mutationId = UUID().uuidString.lowercased()
            entries[key] = change
        }
    }
    mutating func discard(_ key: String) { entries.removeValue(forKey: key) }

    mutating func reconcile(_ books: [Book]) {
        let known = Set(books.map(\.id))
        entries = entries.filter { known.contains($0.key) }
        for book in books where entries[book.id] != nil {
            guard entries[book.id]?.createdAt == book.createdAt, !book.sources.isEmpty else {
                discard(book.id)
                continue
            }
            if let page = book.page {
                merge(book.id, remote: Position(page: page, revision: book.row.revision, operationAt: book.operationAt))
            }
        }
    }
    func overlay(_ book: Book) -> Book {
        var copy = book
        if let c = entries[book.id], c.createdAt == book.createdAt {
            if c.page != book.page { copy.chapter = nil }
            copy.row.page = c.page
            copy.row.operationAt = c.operationAt
        }
        return copy
    }
}
