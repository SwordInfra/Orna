import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

/// A single device session owns the shelf. The queue orders saves, logout and
/// restart without putting file I/O or snapshot decoding on the UI thread.
struct ShelfSnapshot {
    let checkpoint: ShelfCheckpoint?
    let books: [String: Book]
    private let page: LibraryPage
    var categories: [ShelfCategory] { page.categories ?? [] }

    private struct Archive: Codable {
        let schema: Int
        let account, device: String
        let count: Int
        let page: LibraryPage
    }

    private static let queue = DispatchQueue(label: "dev.swordlab.orna.shelf")
    #if os(iOS)
    private static let directory = URL.cachesDirectory
    #else
    private static let directory = FileManager.default.temporaryDirectory
    #endif
    static let file = directory.appendingPathComponent("OrnaShelf.cache")

    static func clear() {
        queue.async { try? FileManager.default.removeItem(at: file) }
    }

    static func save(_ first: LibraryPage, books: [String: Book], for auth: Credential) {
        guard first.shelfScope == "library-web", let cursor = first.catalogCursor,
              first.storeOnlinePdfs != nil else { clear(); return }
        queue.async {
            let complete = LibraryPage(categories: first.categories, storeOnlinePdfs: first.storeOnlinePdfs, shelfVersion: first.shelfVersion,
                shelfScope: first.shelfScope, catalogCursor: cursor, records: books.values.map(\.row),
                nextCursor: cursor, hasMore: false, plan: first.plan, onlinePdfPreference: first.onlinePdfPreference,
                syncLocalPdfs: first.syncLocalPdfs, resetVersion: first.resetVersion)
            let archive = Archive(schema: 2, account: auth.user.id, device: auth.deviceId, count: books.count, page: complete)
            do {
                var data = try PropertyListEncoder().encode(archive)
                #if canImport(CryptoKit)
                data.append(contentsOf: SHA256.hash(data: data))
                #endif
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                #if os(iOS)
                try data.write(to: file, options: [.atomic, .completeFileProtection])
                #else
                try data.write(to: file, options: .atomic)
                #endif
            } catch { try? FileManager.default.removeItem(at: file) }
        }
    }

    static func load(for auth: Credential) async -> Self? {
        await withCheckedContinuation { continuation in
            queue.async {
                let snapshot = read(for: auth)
                if snapshot == nil { try? FileManager.default.removeItem(at: file) }
                continuation.resume(returning: snapshot)
            }
        }
    }

    private static func read(for auth: Credential) -> Self? {
        guard var data = try? Data(contentsOf: file) else { return nil }
        #if canImport(CryptoKit)
        let digest = data.suffix(SHA256.byteCount)
        guard digest.elementsEqual(SHA256.hash(data: data.dropLast(SHA256.byteCount))) else { return nil }
        data.removeLast(SHA256.byteCount)
        #endif
        guard let archive = try? PropertyListDecoder().decode(Archive.self, from: data),
              archive.schema == 2, archive.account == auth.user.id, archive.device == auth.deviceId else { return nil }
        let page = archive.page
        guard page.resetVersion == auth.resetVersion, page.shelfScope == "library-web", !page.hasMore,
              page.records.count == archive.count, page.storeOnlinePdfs != nil else { return nil }
        var books = [String: Book]()
        for book in page.books { books[book.id] = book }
        let base = ShelfCheckpoint(page, books: books)
        guard books.count == archive.count, let cursor = page.catalogCursor, cursor >= 0,
              base != nil || page.shelfVersion == nil else { return nil }
        return Self(checkpoint: base, books: books, page: page)
    }

    func matches(_ current: LibraryPage) -> Bool {
        current.plan == page.plan && current.syncLocalPdfs == page.syncLocalPdfs &&
        current.storeOnlinePdfs == page.storeOnlinePdfs && current.onlinePdfPreference == page.onlinePdfPreference
    }
}
