import Foundation
import Dispatch
#if canImport(CryptoKit)
import CryptoKit
#endif

// Hints and bytes only. The caller must verify the live grant, version and
// total length before asking for bytes. Never persist credentials or URLs.
actor PDFBlockCache {
    static let shared = PDFBlockCache()

    struct Key: Codable, Hashable, Sendable {
        fileprivate struct Identity: Codable, Hashable, Sendable {
            let account, book, source: String
            let reset, created: Int
            let cloud: Bool
            let location: Data
        }
        fileprivate let id: Identity
        // One key per open. A late transfer from an older open must not roll
        // the current version back, even if it finishes after a clear.
        fileprivate let opened = DispatchTime.now().uptimeNanoseconds
        private enum CodingKeys: String, CodingKey { case id }

        init(book: Book, auth: Credential, source: Book.Source) {
            var address = ""
            if case .origin(let url) = source { address = url.absoluteString }
            let locations = [book.row.url ?? "", book.row.localId ?? "", address]
            id = Identity(account: auth.user.id, book: book.id, source: book.row.source,
                          reset: auth.resetVersion, created: book.createdAt, cloud: source == .cloud,
                          location: PDFBlockCache.digest(Data(locations.joined(separator: "\0").utf8)))
        }

        static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
        func hash(into hasher: inout Hasher) { hasher.combine(id) }
    }

    struct Info: Codable, Equatable, Sendable {
        let version: String
        let length: Int

        func size(at index: Int) -> Int? {
            guard (1...PDFRanges.maxBytes).contains(length), !version.isEmpty, version.utf8.count <= 2048,
                  index >= 0, index <= (length - 1) / PDFRanges.chunkSize else { return nil }
            return min(PDFRanges.chunkSize, length - index * PDFRanges.chunkSize)
        }
    }

    private struct Block: Codable {
        let key: Key.Identity
        let info: Info
        let index: Int
        let file: UUID
        let checksum: Data
        let saved: Date
        var bytes: Int { info.size(at: index) ?? 0 }
    }
    private struct Session {
        let opened: UInt64
        var pinned: Info?
        var expectedVersion: String?
    }

    private let directory: URL
    private let maxBytes: Int
    private let fm = FileManager.default
    private let lifetime: TimeInterval = 30 * 24 * 3600
    private var blocks: [Block] = [] // Least recently used first.
    private var loaded = false
    private var sessions: [Key.Identity: Session] = [:]
    private var cutoff: UInt64 = 0
    private var indexFile: URL { directory.appendingPathComponent("index") }
    private func url(_ block: Block) -> URL { directory.appendingPathComponent(block.file.uuidString) }

    init(directory: URL = PDFCache.location.deletingLastPathComponent().appendingPathComponent("OrnaPDFBlocks"),
         maxBytes: Int = 128 * 1024 * 1024) {
        self.directory = directory
        self.maxBytes = maxBytes
    }

    private static func digest(_ data: Data, context: Data = Data()) -> Data {
        #if canImport(CryptoKit)
        var hash = SHA256()
        hash.update(data: context)
        hash.update(data: data)
        return Data(hash.finalize())
        #else
        // Only the Linux test harness lacks CryptoKit. Its hashes are process-local.
        var hash = Hasher()
        hash.combine(context)
        data.withUnsafeBytes { hash.combine(bytes: $0) }
        return withUnsafeBytes(of: hash.finalize()) { Data($0) }
        #endif
    }

    // A damaged index must not be able to assign otherwise intact bytes to
    // another book, edition or offset. Keep this encoding stable across launches.
    private func checksum(_ data: Data, for id: Key.Identity, info: Info, index: Int) throws -> Data {
        let fields = [id.account, id.book, id.source, String(id.reset), String(id.created),
                      String(id.cloud), id.location.base64EncodedString(), info.version, String(info.length), String(index)]
        return Self.digest(data, context: try JSONEncoder().encode(fields))
    }

    private func checkedData(_ file: URL, limit: Int) throws -> Data {
        let attributes = try fm.attributesOfItem(atPath: file.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular,
              let bytes = attributes[.size] as? NSNumber, (1...limit).contains(bytes.intValue) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        #if os(iOS)
        let protection = attributes[.protectionKey]
        guard protection as? FileProtectionType == .complete ||
              protection as? String == FileProtectionType.complete.rawValue else {
            throw CocoaError(.fileReadNoPermission)
        }
        #endif
        return try Data(contentsOf: file)
    }

    private func write(_ data: Data, to file: URL, options: Data.WritingOptions) throws {
        var flags = options
        #if os(iOS)
        flags.insert(.completeFileProtection)
        #endif
        try data.write(to: file, options: flags)
    }

    private func load() {
        if !loaded {
            loaded = true
            guard fm.fileExists(atPath: directory.path) else { return }
            do {
                let raw = try checkedData(indexFile, limit: 2 * 1024 * 1024)
                let saved = try JSONDecoder().decode([Block].self, from: raw)
                guard saved.count <= 256, Set(saved.map(\.file)).count == saved.count,
                      saved.allSatisfy({ $0.bytes > 0 }), saved.reduce(0, { $0 + $1.bytes }) <= maxBytes else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                var versions: [Key.Identity: Info] = [:]
                var indices: [Key.Identity: Set<Int>] = [:]
                for block in saved {
                    guard indices[block.key, default: []].insert(block.index).inserted else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    if let prior = versions[block.key], prior != block.info { throw CocoaError(.fileReadCorruptFile) }
                    versions[block.key] = block.info
                    if fm.fileExists(atPath: url(block).path) { blocks.append(block) }
                }
                let live = Set(blocks.map { $0.file.uuidString }).union(["index"])
                for item in try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
                    where !live.contains(item.lastPathComponent) { try fm.removeItem(at: item) }
            } catch { discardFiles() }
        }
        let now = Date()
        prune { !(0...lifetime).contains(now.timeIntervalSince($0.saved)) }
    }

    private func discardFiles() {
        blocks.removeAll()
        try? fm.removeItem(at: directory)
    }

    private func persist() {
        do { try write(JSONEncoder().encode(blocks), to: indexFile, options: .atomic) }
        catch { discardFiles() }
    }

    private func prune(_ expired: (Block) -> Bool) {
        let count = blocks.count
        blocks.removeAll { block in
            guard expired(block) else { return false }
            try? fm.removeItem(at: url(block))
            return true
        }
        if blocks.count != count { persist() }
    }

    private func current(_ key: Key) -> Bool {
        guard !Task.isCancelled else { return false }
        load()
        if let latest = sessions[key.id] {
            if latest.opened == key.opened { return true }
            if latest.opened > key.opened { return false }
        }
        guard key.opened > cutoff else { return false }
        if sessions.count >= 512, let oldest = sessions.min(by: { $0.value.opened < $1.value.opened }) {
            cutoff = max(cutoff, oldest.value.opened)
            sessions.removeValue(forKey: oldest.key)
        }
        sessions[key.id] = Session(opened: key.opened)
        return true
    }

    func info(_ key: Key, expectedVersion: String? = nil) -> Info? {
        guard current(key) else { return nil }
        if let expectedVersion { sessions[key.id]?.expectedVersion = expectedVersion }
        guard let info = blocks.first(where: { $0.key == key.id })?.info else { return nil }
        // An origin 304 is useful only if every block survived eviction.
        if !key.id.cloud && !complete(key, info) { return nil }
        return info
    }

    func read(_ key: Key, version: String, length: Int, index: Int) -> Data? {
        let info = Info(version: version, length: length)
        guard current(key), let size = info.size(at: index),
              let position = blocks.firstIndex(where: { $0.key == key.id && $0.info == info && $0.index == index })
        else { return nil }
        let block = blocks[position]
        guard let data = try? checkedData(url(block), limit: size), data.count == size,
              (try? checksum(data, for: key.id, info: info, index: index)) == block.checksum else {
            prune { $0.file == block.file }
            return nil
        }
        sessions[key.id]?.pinned = info
        let hit = blocks.remove(at: position)
        blocks.append(hit)
        return data
    }

    func save(_ data: Data, for key: Key, version: String, length: Int, index: Int) {
        let info = Info(version: version, length: length)
        guard info.size(at: index) == data.count, data.count <= maxBytes, current(key) else { return }
        if let pinned = sessions[key.id]?.pinned, pinned != info { return }
        guard let hash = try? checksum(data, for: key.id, info: info, index: index) else { return }
        // A 200 may reuse its previous weak validator. Retire all old blocks
        // before the first write so a cancelled replacement cannot mix editions.
        if !key.id.cloud && sessions[key.id]?.pinned == nil {
            prune { $0.key == key.id }
        }
        sessions[key.id]?.pinned = info
        let block = Block(key: key.id, info: info, index: index, file: UUID(), checksum: hash, saved: Date())
        do {
            try fm.createDirectory(at: directory, withIntermediateDirectories: true)
            try write(data, to: url(block), options: .withoutOverwriting)
        } catch {
            try? fm.removeItem(at: url(block))
            return
        }
        // Publish the new file before retiring the previous edition or block.
        blocks.removeAll { old in
            guard old.key == key.id && (old.info != info || old.index == index) else { return false }
            try? fm.removeItem(at: url(old))
            return true
        }
        blocks.append(block)
        var total = blocks.reduce(0) { $0 + $1.bytes }
        while blocks.count > 256 || total > maxBytes {
            let old = blocks.removeFirst()
            total -= old.bytes
            try? fm.removeItem(at: url(old))
        }
        persist()
    }

    private func complete(_ key: Key, _ info: Info) -> Bool {
        info.size(at: 0) != nil && info.length <= maxBytes &&
            blocks.filter { $0.key == key.id && $0.info == info }.count == (info.length - 1) / PDFRanges.chunkSize + 1
    }

    // Whole-file origins may be reused only when every verified block is present.
    func restore(_ key: Key, version: String, length: Int, to target: URL) -> Bool {
        let info = Info(version: version, length: length)
        guard current(key), complete(key, info) else { return false }
        do {
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            try write(Data(), to: target, options: .withoutOverwriting)
        } catch { return false }
        do {
            let file = try FileHandle(forWritingTo: target)
            defer { try? file.close() }
            for index in 0...((length - 1) / PDFRanges.chunkSize) {
                guard let data = read(key, version: version, length: length, index: index) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                try file.write(contentsOf: data)
            }
            try Task.checkCancellation()
            return true
        } catch {
            sessions[key.id]?.pinned = nil
            try? fm.removeItem(at: target)
            return false
        }
    }

    func remove(_ key: Key) {
        guard current(key) else { return }
        sessions[key.id] = Session(opened: DispatchTime.now().uptimeNanoseconds)
        prune { $0.key == key.id }
    }

    func clear() {
        cutoff = DispatchTime.now().uptimeNanoseconds
        sessions.removeAll()
        loaded = true
        discardFiles()
    }

    func retain(_ books: [String: Book], auth: Credential) {
        load()
        cutoff = DispatchTime.now().uptimeNanoseconds
        func allowed(_ id: Key.Identity, version: String?) -> Bool {
            guard let book = books[id.book], !id.cloud || (version != nil && book.row.fileVersion == version) else {
                return false
            }
            return book.sources.contains { Key(book: book, auth: auth, source: $0).id == id }
        }
        sessions = sessions.filter { allowed($0.key, version: $0.value.pinned?.version ?? $0.value.expectedVersion) }
        prune { !allowed($0.key, version: $0.info.version) }
    }
}
