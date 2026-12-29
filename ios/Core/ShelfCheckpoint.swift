import Foundation

struct ProgressHint: Codable {
    let key: String
    let revision: Int
}

/// The position revisions here describe the last completed enumeration.
/// Neither a single-book read nor a delayed write acknowledgement advances it.
struct ShelfCheckpoint {
    let version: Int
    let scope: String?
    let cursor: Int
    private let positions: [String: (id: String, revision: Int)]

    init?(_ page: LibraryPage, books: [String: Book]) {
        guard let version = page.shelfVersion, let cursor = page.catalogCursor,
              version >= 0, cursor >= 0 else { return nil }
        if let scope = page.shelfScope, !["library", "export", "library-web", "export-web"].contains(scope) { return nil }
        self.scope = page.shelfScope
        self.version = version
        self.cursor = cursor
        var index = [String: (String, Int)]()
        for (id, book) in books where !book.isWeb {
            guard let key = book.row.progressKey, index[key] == nil else { return nil }
            index[key] = (id, book.row.revision)
        }
        positions = index
    }

    var query: String {
        "library?after=\(cursor)&since=\(version)" + (scope.map { "&scope=\($0)" } ?? "")
    }

    /// The server ranks candidates by update time, which can tie. Accept
    /// incremental results only if distinct changes explain the *entire* gap.
    /// A missed candidate or repeated catalog edit requires a full snapshot.
    func lookups(for page: LibraryPage) -> [String: Int]? {
        guard page.shelfScope == scope, page.delta == true, !page.hasMore, let end = page.shelfVersion, end >= version,
              let next = page.catalogCursor, next >= cursor,
              let count = page.catalogChanges, let removed = page.removedKeys,
              count >= page.records.count + removed.count, count <= end - version,
              let hints = page.progressHints else { return nil }
        var missing = end - version - count
        var lookups = [String: Int]()
        for hint in hints {
            guard let old = positions[hint.key], hint.revision > old.revision else { continue }
            guard lookups[old.id] == nil, hint.revision - old.revision <= missing else { return nil }
            missing -= hint.revision - old.revision
            lookups[old.id] = hint.revision
        }
        return missing == 0 ? lookups : nil
    }
}
