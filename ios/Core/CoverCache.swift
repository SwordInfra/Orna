import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

// Only compressed thumbnails are cached. Neither a saved shelf nor a cache
// entry grants access to a book. The model first checks the live catalog.
final class CoverCache {
    static let maxJPEG = 128 * 1024

    struct Key: Codable, Hashable {
        let book: String
        let digest: Data

        init?(_ item: Book, _ auth: Credential) {
            guard !item.sources.isEmpty else { return nil }
            let row = item.row
            // Keep the URL and account out of the index. Use an array to
            // distinguish missing fields, separators and different editions.
            let parts: [String?] = [
                auth.user.id, auth.deviceId, String(auth.resetVersion),
                item.id, String(item.createdAt), row.source, row.localId, row.url,
                String(row.stored), row.fileVersion, String(row.cover), row.coverVersion
            ]
            guard let bytes = try? JSONEncoder().encode(parts) else { return nil }
            book = item.id
            digest = CoverCache.checksum(bytes)
        }
    }

    private struct Entry: Codable {
        let key: Key
        let name: UUID
        let bytes: Int
        let checksum: Data
    }

    #if os(iOS)
    static let location = URL.cachesDirectory.appendingPathComponent("OrnaCovers", isDirectory: true)
    #else
    static let location = FileManager.default.temporaryDirectory.appendingPathComponent("OrnaCovers", isDirectory: true)
    #endif
    // Enqueue writes, cleanup and reads in the same order as the model's
    // permission checks. Never scan files or write the index on the UI thread.
    private static let queue = DispatchQueue(label: "dev.swordlab.orna.covers", qos: .utility)
    private let directory: URL
    private let maxCount, maxBytes: Int
    private let fm = FileManager.default
    private var entries: [Entry] = []
    private var index: URL { directory.appendingPathComponent("index") }
    private func url(_ entry: Entry) -> URL { directory.appendingPathComponent(entry.name.uuidString) }

    init(directory: URL = CoverCache.location, maxCount: Int = 512, maxBytes: Int = 32 * 1024 * 1024) {
        self.directory = directory
        self.maxCount = maxCount
        self.maxBytes = maxBytes
        Self.queue.async { self.restore() }
    }

    private static func checksum(_ bytes: Data) -> Data {
        #if canImport(CryptoKit)
        return Data(SHA256.hash(data: bytes))
        #else
        // The Linux fixture uses one process and a disposable directory.
        var hash = Hasher()
        hash.combine(bytes)
        return withUnsafeBytes(of: hash.finalize()) { Data($0) }
        #endif
    }

    private func restore() {
        guard fm.fileExists(atPath: directory.path) else { return }
        do {
            let saved = try PropertyListDecoder().decode([Entry].self, from: Data(contentsOf: index))
            guard saved.count <= maxCount, saved.allSatisfy({ (1...Self.maxJPEG).contains($0.bytes) }),
                  saved.reduce(0, { $0 + $1.bytes }) <= maxBytes else { purge(); return }
            entries = saved.filter { fm.fileExists(atPath: url($0).path) }
            let live = Set(entries.map { $0.name.uuidString }).union(["index"])
            for name in try fm.contentsOfDirectory(atPath: directory.path) where !live.contains(name) {
                try fm.removeItem(at: directory.appendingPathComponent(name))
            }
        } catch { purge() }
    }

    func read(_ key: Key) async -> Data? {
        await withCheckedContinuation { continuation in
            Self.queue.async { [self] in
                guard let i = entries.firstIndex(where: { $0.key == key }) else {
                    continuation.resume(returning: nil)
                    return
                }
                let hit = entries[i], file = url(hit)
                guard (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) == hit.bytes,
                      let data = try? Data(contentsOf: file), data.count == hit.bytes,
                      Self.checksum(data) == hit.checksum else {
                    replace(entries.filter { $0.name != hit.name })
                    continuation.resume(returning: nil)
                    return
                }
                // Persist the new eviction order on the next write.
                entries.remove(at: i)
                entries.append(hit)
                continuation.resume(returning: data)
            }
        }
    }

    func save(_ data: Data, for key: Key) {
        guard maxCount > 0, (1...Self.maxJPEG).contains(data.count), data.count <= maxBytes else { return }
        Self.queue.async { [self] in
            let entry = Entry(key: key, name: UUID(), bytes: data.count, checksum: Self.checksum(data))
            do {
                try fm.createDirectory(at: directory, withIntermediateDirectories: true)
                try write(data, to: url(entry))
                var next = entries.filter { $0.key.book != key.book }
                next.append(entry)
                var bytes = next.reduce(0) { $0 + $1.bytes }
                while next.count > maxCount || bytes > maxBytes { bytes -= next.removeFirst().bytes }
                replace(next)
            } catch { try? fm.removeItem(at: url(entry)) }
        }
    }

    func retain(_ books: [String: Book], auth: Credential) {
        Self.queue.async { [self] in
            replace(entries.filter { item in books[item.key.book].flatMap { Key($0, auth) } == item.key })
        }
    }

    func remove(_ book: String) {
        Self.queue.async { [self] in replace(entries.filter { $0.key.book != book }) }
    }

    func clear() {
        Self.queue.async { self.purge() }
    }

    private func purge() {
        entries.removeAll()
        try? fm.removeItem(at: directory)
    }

    private func write(_ data: Data, to path: URL) throws {
        #if os(iOS)
        try data.write(to: path, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: path, options: .atomic)
        #endif
    }

    private func replace(_ next: [Entry]) {
        guard !entries.elementsEqual(next, by: { $0.name == $1.name }) else { return }
        let live = Set(next.map(\.name))
        do {
            for entry in entries where !live.contains(entry.name) && fm.fileExists(atPath: url(entry).path) {
                try fm.removeItem(at: url(entry))
            }
            try write(PropertyListEncoder().encode(next), to: index)
            entries = next
        } catch { purge() }
    }
}
