import Foundation

enum Wire {
    static let clientId = "orna-ios-v1"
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
    var storeOnlinePdfs: Bool? = nil
    var onlinePdfPreference: String? = nil
    var shelfVersion: Int? = nil
    var shelfScope: String? = nil
    let syncLocalPdfs: Bool
    let plan: String
    let resetVersion: Int
}
struct ShelfQuery: Encodable, Equatable {
    let view = "shelf"
    var after: Int? = nil
    var since: Int? = nil
    var scope: String? = nil
    var key: String? = nil
}

struct ShelfCategory: Codable, Hashable, Identifiable {
    // The catalog uses the opaque key for tombstones. Books reference the stable id.
    let key, id, name: String

    static func ordered(_ rows: [Self]) -> [Self] {
        var values = [String: Self]()
        for row in rows { values[row.id] = row }
        return values.values.sorted {
            let order = $0.name.localizedStandardCompare($1.name)
            return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
        }
    }

    static func merging(_ current: [Self], delta: LibraryPage) -> [Self] {
        let removed = Set(delta.removedKeys ?? [])
        return ordered(current.filter { !removed.contains($0.key) } + (delta.categories ?? []))
    }
}

enum ReadingStatus: String, Codable, CaseIterable {
    case unread, reading, finished

    var label: String {
        switch self {
        case .unread: return "待读"
        case .reading: return "阅读中"
        case .finished: return "已读"
        }
    }
}

struct LibraryPage: Codable {
    var categories: [ShelfCategory]? = nil
    var storeOnlinePdfs: Bool? = nil
    var shelfVersion: Int? = nil
    var shelfScope: String? = nil
    var removedKeys: [String]? = nil
    var catalogCursor: Int? = nil
    var delta: Bool? = nil
    var catalogChanges: Int? = nil
    var progressHints: [ProgressHint]? = nil
    let records: [LibraryRow]
    let nextCursor: Int
    let hasMore: Bool
    let plan, onlinePdfPreference: String
    let syncLocalPdfs: Bool
    let resetVersion: Int
    var books: [Book] {
        records.filter { ["online_pdf", "local_pdf", "web"].contains($0.source) }.map {
            Book($0, plan: plan, syncLocal: syncLocalPdfs, cloudFirst: onlinePdfPreference == "cloud")
        }
    }
}
struct LibraryRow: Codable, Hashable {
    var fileVersion: String? = nil
    var coverVersion: String? = nil
    var progressKey: String? = nil
    var key, title, source: String
    var url: String?
    var createdAt, revision: Int
    var page, pageCount, operationAt: Int?
    var stored, cover: Bool
    var localId, categoryId: String?
    var lastReadAt, readingStatusAt: Int?
    var readingStatus: ReadingStatus?
}

struct Book: Identifiable, Hashable {
    enum Source: Hashable { case cloud, origin(URL) }
    struct SourceFailure: Hashable {
        enum Kind: Hashable {
            case tooLarge, tooManyPages, invalidPDF, missing, storageInactive, inaccessible, rateLimited, network
        }
        let source: Source
        let kind: Kind

        init(source: Source, kind: Kind) {
            self.source = source
            self.kind = kind
        }

        init(source: Source, error: Error) {
            self.source = source
            switch (error as? ServiceError)?.error {
            case "pdf_too_large": kind = .tooLarge
            case "too_many_pages": kind = .tooManyPages
            case "invalid_pdf": kind = .invalidPDF
            case "pdf_missing": kind = .missing
            case "pdf_storage_inactive", "pdf_storage_not_entitled": kind = .storageInactive
            case "source_unavailable": kind = .inaccessible
            case "rate_limited": kind = .rateLimited
            default: kind = .network
            }
        }

        var title: String {
            switch kind {
            case .tooLarge: return "文件过大"
            case .tooManyPages: return "页数过多"
            case .invalidPDF: return "PDF 无法解析"
            case .missing: return "暂无云端文件"
            case .storageInactive: return "云端文件同步不可用"
            case .rateLimited: return "下载请求过于频繁"
            case .inaccessible, .network: return source == .cloud ? "云端文件暂不可用" : "原链接暂不可用"
            }
        }

        var detail: String {
            let file = source == .cloud ? "云端副本" : "原链接中的文件"
            switch kind {
            case .tooLarge: return "\(file)超过读取上限。原站下载和云端按需读取均支持最大 1 GiB。"
            case .tooManyPages: return "\(file)超过 20,000 页，请在原设备上打开。"
            case .invalidPDF: return "\(file)可能已损坏，请在原设备上检查 PDF 后重试。"
            case .missing: return "找不到这份 PDF 的云端副本，请在原设备上检查文件同步状态。"
            case .storageInactive: return "请在原设备上检查文件同步设置和云端存储权益。"
            case .rateLimited: return "下载请求过于频繁，请稍后重试。"
            case .inaccessible where source != .cloud: return "原链接无法直接读取，可能需要在原网站登录。"
            case .inaccessible, .network: return "暂时无法下载\(file)，请检查网络连接后重试。"
            }
        }

        var canRetry: Bool { kind != .tooLarge && kind != .tooManyPages }
    }
    var chapter: String?
    var author: String?
    var sourceFailure: SourceFailure?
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
    // A URL may be enrolled again after deletion. Keep the server's revision
    // for conflict checks, but never restore a page from the previous enrollment.
    var page: Int? {
        if let at = operationAt, at < createdAt { return nil }
        return row.page
    }
    var pageCount: Int? { row.pageCount }
    var operationAt: Int? { row.operationAt }
    var categoryId: String? { row.categoryId }
    var lastReadAt: Int? { row.lastReadAt }
    // Match validOperationTime in the shared extension. A bad timestamp must
    // not hide a different, valid observation for this book.
    private func readingTime(_ value: Int?) -> Int? {
        guard let value, (1...9_007_199_254_740_991).contains(value), value >= createdAt else { return nil }
        return value
    }
    private var pageAction: Int? {
        guard !isWeb, let page, (1...10_000_000).contains(page) else { return nil }
        return readingTime(operationAt)
    }
    var recentReadingAt: Int? {
        let timestamp = max(readingTime(lastReadAt) ?? 0, pageAction ?? 0)
        return timestamp > 0 ? timestamp : nil
    }
    var readingStatus: ReadingStatus {
        if let status = row.readingStatus, status != .unread { return status }
        // An explicit reset to unread wins over earlier page observations.
        if (page ?? 0) > 1, let pageAction, pageAction > (row.readingStatusAt ?? 0) { return .reading }
        return .unread
    }
    var createdAt: Int { row.createdAt }
    var local: Bool { row.source == "local_pdf" }
    var hasCover: Bool { row.cover }
    var isWeb: Bool { row.source == "web" }
    var webURL: URL? { isWeb ? row.url.flatMap(SharedItem.link) : nil }
    var unavailableReason: String? {
        if isWeb { return webURL == nil ? "网页链接不可用" : nil }
        if let sourceFailure { return sourceFailure.title }
        if local {
            if plan != "pro" { return "仅原设备可读" }
            if !syncLocal { return "本地文件同步未开启" }
            if !row.stored { return "暂无云端文件" }
        }
        return sources.isEmpty ? "原链接不可用" : nil
    }
    var sources: [Source] {
        if isWeb { return [] }
        if local { return plan == "pro" && syncLocal && row.stored ? [.cloud] : [] }
        var list: [Source] = row.stored ? [.cloud] : []
        if let address = row.url, let url = URL(string: address),
           url.scheme?.lowercased() == "https", url.host?.isEmpty == false,
           url.user == nil, url.password == nil {
            list.insert(.origin(url), at: cloudFirst ? list.count : 0)
        }
        return list
    }
    var readFraction: Double? {
        guard let page, page > 0, let pageCount, pageCount >= page else { return nil }
        return Double(page) / Double(pageCount)
    }

    var percentageText: String? {
        guard let fraction = readFraction else { return nil }
        let percent = page == pageCount ? 100 : min(99, Int((fraction * 100).rounded()))
        return "\(percent)%"
    }

    // The model keeps books in recent-first order regardless of the visible sort.
    static func resumeCandidate(in books: [Book]) -> Book? {
        books.first { !$0.isWeb && $0.recentReadingAt != nil && $0.unavailableReason == nil }
    }

    var alternateSource: Source? {
        guard let failed = sourceFailure?.source else { return nil }
        return sources.first { $0 != failed }
    }

    func canResume(_ previous: Book) -> Bool {
        id == previous.id && createdAt == previous.createdAt && row.source == previous.row.source && !sources.isEmpty
    }

    // The shared catalog has no author. Preserve only what this login read
    // from this generation of the PDF, and never send it in a progress write.
    func retainingDetails(from previous: Book?) -> Book {
        guard let previous, id == previous.id, createdAt == previous.createdAt,
              row.source == previous.row.source, row.fileVersion == previous.row.fileVersion,
              row.url == previous.row.url else { return self }
        var copy = self
        if let failure = previous.sourceFailure, previous.sources == sources, sources.contains(failure.source) {
            copy.sourceFailure = failure
        }
        if previous.page == page { copy.chapter = previous.chapter }
        copy.author = previous.author
        if copy.row.pageCount == nil { copy.row.pageCount = previous.pageCount }
        return copy
    }

    private var readingKey: String {
        if local { return "local:" + (row.localId ?? id) }
        return (isWeb ? "web:" : "pdf:") + (row.url ?? id)
    }

    // New imports belong at the top of the shelf, without becoming reading activity.
    static func newest(_ a: Self, _ b: Self) -> Bool {
        if a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
        return recent(a, b)
    }

    static func recent(_ a: Self, _ b: Self) -> Bool {
        // Match the extension's stable tie-breaker, independent of local row ids.
        let x = a.recentReadingAt ?? 0, y = b.recentReadingAt ?? 0
        if x != y { return x > y }
        if x == 0, a.createdAt != b.createdAt { return a.createdAt > b.createdAt }
        let left = a.readingKey, right = b.readingKey
        return left.utf16.elementsEqual(right.utf16) ? a.id < b.id : left.utf16.lexicographicallyPrecedes(right.utf16)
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
struct ProgressWrite: Encodable {
    let key, recordKey, deviceId, mutationId: String
    let createdAt, page, operationAt, baseRevision: Int

    init(key: String, deviceId: String, change: Change) {
        self.key = key
        self.deviceId = deviceId
        recordKey = change.key
        mutationId = change.mutationId
        createdAt = change.createdAt
        page = change.page
        operationAt = change.operationAt
        baseRevision = change.baseRevision
    }
}

struct ProgressReply: Decodable {
    struct Result: Decodable {
        let key, status: String
        let record: Position?
    }
    let results: [Result]
}

struct Change: Codable, Equatable {
    let key: String
    let createdAt, page, operationAt: Int
    var baseRevision: Int
    var mutationId = UUID().uuidString.lowercased()
}

struct PendingPages: Codable {
    private(set) var entries: [String: Change] = [:]

    // Keep first unsynced time local, outside the change sent to the server.
    // Optional so existing Keychain queues decode without a migration.
    private var started: [String: Int]?
    static let warningDelay = 10 * 60 * 1000

    func since(_ change: Change) -> Int { started?[change.key] ?? change.operationAt }

    var oldestPendingAt: Int? { entries.values.lazy.map { since($0) }.min() }

    mutating func capture(_ book: Book, page: Int, at time: Int, retrySince: Int? = nil) {
        guard page > 0, page <= (book.pageCount ?? 10_000_000),
              page != book.page || time > (book.operationAt ?? 0) else { return }
        if started == nil { started = [:] }
        if let previous = entries[book.id], previous.createdAt == book.createdAt {
            let first = since(previous)
            started?[book.id] = first
        } else {
            started?[book.id] = retrySince
        }
        entries[book.id] = Change(key: book.id, createdAt: book.createdAt, page: page,
                                  operationAt: time, baseRevision: book.row.revision)
    }
    mutating func merge(_ key: String, remote: Position) {
        guard var change = entries[key], remote.revision >= change.baseRevision else { return }
        if let t = remote.operationAt, t >= change.operationAt {
            discard(key)
        } else if remote.revision > change.baseRevision {
            guard remote.operationAt != nil else { discard(key); return }
            change.baseRevision = remote.revision
            change.mutationId = UUID().uuidString.lowercased()
            entries[key] = change
        }
    }
    mutating func discard(_ key: String) {
        entries.removeValue(forKey: key)
        started?.removeValue(forKey: key)
    }

    mutating func reconcile(_ books: [Book]) {
        let known = Set(books.map(\.id))
        for key in entries.keys where !known.contains(key) { discard(key) }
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
