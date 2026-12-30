import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

// A cache entry is never a reading URL. Only the transfer layer can materialize
// one, after validating the live /content response against the catalog version.
struct PDFCopy {
    static let maxBytes = 128 * 1024 * 1024
    let file: URL
    let checksum: Data?
    var restoredFrom: URL? = nil
    var ranges: PDFRanges? = nil

    static func checksum(of file: URL) -> Data? {
        guard let bytes = try? Data(contentsOf: file, options: .mappedIfSafe) else { return nil }
        #if canImport(CryptoKit)
        return Data(SHA256.hash(data: bytes))
        #else
        // The Linux model harness has no CryptoKit. Its scratch files only
        // live for one process, so a new process always gets a cache miss.
        var hash = Hasher()
        bytes.withUnsafeBytes { hash.combine(bytes: $0) }
        return withUnsafeBytes(of: hash.finalize()) { Data($0) }
        #endif
    }
}

struct PDFCandidate {
    let file: URL
    let bytes: Int
    let checksum: Data

    // Runs off the main actor. Copy, then verify, so an eviction or damaged
    // cache cannot affect an active reader. Never leave a partial copy behind.
    func restore(to target: URL) -> PDFCopy? {
        let fm = FileManager.default
        do {
            guard (1...PDFCopy.maxBytes).contains(bytes),
                  try file.resourceValues(forKeys: [.fileSizeKey]).fileSize == bytes else { return nil }
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: file, to: target)
            #if os(iOS)
            try fm.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
            #endif
            if PDFCopy.checksum(of: target) == checksum {
                return PDFCopy(file: target, checksum: checksum, restoredFrom: file)
            }
        } catch {}
        try? fm.removeItem(at: target)
        return nil
    }
}

@MainActor
final class PDFCache {
    private struct Key: Codable, Equatable {
        let account, book, source, version: String
        let reset, created: Int

        init?(_ book: Book, _ auth: Credential) {
            guard book.sources.contains(.cloud), let version = book.row.fileVersion, !version.isEmpty else { return nil }
            account = auth.user.id
            reset = auth.resetVersion
            self.book = book.id
            created = book.createdAt
            source = book.row.source
            self.version = version
        }
    }
    private struct Entry: Codable {
        let key: Key
        let id: UUID
        let bytes: Int
        let checksum: Data
    }

    private let fm = FileManager.default
    private let directory: URL
    private let maxCount, maxBytes: Int
    private var entries: [Entry] = []
    private var index: URL { directory.appendingPathComponent("index") }
    private func url(_ entry: Entry) -> URL { directory.appendingPathComponent(entry.id.uuidString) }

    nonisolated static var location: URL {
        #if os(iOS)
        let root = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        #else
        let root = FileManager.default.temporaryDirectory
        #endif
        return root.appendingPathComponent("OrnaPDFs", isDirectory: true)
    }

    init(directory: URL = PDFCache.location, maxCount: Int = 32, maxBytes: Int = 256 * 1024 * 1024) {
        self.directory = directory
        self.maxCount = maxCount
        self.maxBytes = maxBytes
        guard fm.fileExists(atPath: directory.path) else { return }
        do {
            let saved = try JSONDecoder().decode([Entry].self, from: Data(contentsOf: index))
            guard saved.count <= maxCount, saved.allSatisfy({ (1...PDFCopy.maxBytes).contains($0.bytes) }),
                  saved.reduce(0, { $0 + $1.bytes }) <= maxBytes else { clear(); return }
            entries = saved.filter { fm.fileExists(atPath: url($0).path) }
            // An interruption between cloning the PDF and writing the index
            // must not leave unaccounted bytes in the cache.
            let live = Set(entries.map { $0.id.uuidString }).union(["index"])
            for name in try fm.contentsOfDirectory(atPath: directory.path) where !live.contains(name) {
                try fm.removeItem(at: directory.appendingPathComponent(name))
            }
        } catch { clear() }
    }

    func candidate(_ book: Book, _ auth: Credential) -> PDFCandidate? {
        guard let key = Key(book, auth), let entry = entries.first(where: { $0.key == key }) else { return nil }
        return PDFCandidate(file: url(entry), bytes: entry.bytes, checksum: entry.checksum)
    }

    // PDF.js has parsed the document. An APFS clone has its own inode and
    // protection, without copying up to 128 MiB on the main thread.
    func keep(_ copy: PDFCopy, book: Book, auth: Credential) {
        guard let key = Key(book, auth), let checksum = copy.checksum,
              let bytes = try? copy.file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              maxCount > 0, bytes > 0, bytes <= maxBytes else { invalidate(book); return }
        // A hit already has its own verified reading copy. Only update the
        // eviction order. A fresh download must still replace a corrupt entry.
        if let source = copy.restoredFrom,
           let index = entries.firstIndex(where: { $0.key == key && url($0) == source }) {
            if index != entries.count - 1 {
                var next = entries
                let hit = next.remove(at: index)
                next.append(hit)
                replace(with: next)
            }
            return
        }
        do {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
            let entry = Entry(key: key, id: UUID(), bytes: bytes, checksum: checksum)
            #if canImport(Darwin)
            guard clonefile(copy.file.path, url(entry).path, 0) == 0 else { return }
            #else
            try fm.copyItem(at: copy.file, to: url(entry))
            #endif
            #if os(iOS)
            try fm.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url(entry).path)
            #endif
            var next = entries.filter { $0.key.book != book.id }
            next.append(entry)
            var total = next.reduce(0) { $0 + $1.bytes }
            while next.count > maxCount || total > maxBytes { total -= next.removeFirst().bytes }
            replace(with: next)
        } catch { clear() }
    }

    func retain(_ books: [String: Book], auth: Credential) {
        replace(with: entries.filter { entry in books[entry.key.book].flatMap { Key($0, auth) } == entry.key })
    }

    func invalidate(_ book: Book, auth: Credential? = nil) {
        let valid = auth.flatMap { Key(book, $0) }
        replace(with: entries.filter { $0.key.book != book.id || $0.key == valid })
    }

    func clear() {
        entries.removeAll()
        try? fm.removeItem(at: directory)
    }

    private func replace(with next: [Entry]) {
        guard !entries.elementsEqual(next, by: { $0.id == $1.id }) else { return }
        let live = Set(next.map(\.id))
        var options: Data.WritingOptions = [.atomic]
        #if os(iOS)
        options.insert(.completeFileProtection)
        #endif
        do {
            for entry in entries where !live.contains(entry.id) && fm.fileExists(atPath: url(entry).path) {
                try fm.removeItem(at: url(entry))
            }
            try JSONEncoder().encode(next).write(to: index, options: options)
            entries = next
        } catch { clear() }
    }
}
