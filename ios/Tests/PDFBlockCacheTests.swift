import XCTest
@testable import OrnaCore

final class PDFBlockCacheTests: XCTestCase {
    private typealias Key = PDFBlockCache.Key
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private let chunk = Data(repeating: 97, count: PDFRanges.chunkSize)
    private let tail = Data([98, 99, 100])
    private var length: Int { chunk.count + tail.count }

    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: directory.path) {
            try FileManager.default.removeItem(at: directory)
        }
    }

    private func account(_ id: String = "reader", reset: Int = 7) -> Credential {
        Credential(accessToken: "access-secret", refreshToken: "refresh-secret", deviceId: "device", expiresAt: 1,
                   user: AccountUser(id: id, name: "", email: ""), plan: "pro", resetVersion: reset)
    }

    private func book(_ id: String = "book", created: Int = 11, version: String = "v1") -> Book {
        let row = LibraryRow(fileVersion: version, key: id, title: "Title", source: "online_pdf",
                             url: "https://example.org/a.pdf?ticket=url-secret", createdAt: created,
                             revision: 1, stored: true, cover: false)
        return Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
    }

    private func key(_ item: Book? = nil, auth: Credential? = nil) -> Key {
        Key(book: item ?? book(), auth: auth ?? account(), source: .cloud)
    }

    func testPersistenceIsolationAndExactRangeValidation() async throws {
        let cache = PDFBlockCache(directory: directory)
        let original = key()
        await cache.save(chunk, for: original, version: "v1", length: length, index: 0)
        await cache.save(tail, for: original, version: "v1", length: length, index: 1)
        let manifest = try String(contentsOf: directory.appendingPathComponent("index"), encoding: .utf8)
        for secret in ["access-secret", "refresh-secret", "url-secret", "example.org"] {
            XCTAssertFalse(manifest.contains(secret))
        }

        let reopened = PDFBlockCache(directory: directory)
        let fresh = key()
        let info = await reopened.info(fresh)
        XCTAssertEqual(info, PDFBlockCache.Info(version: "v1", length: length))
        let first = await reopened.read(fresh, version: "v1", length: length, index: 0)
        let last = await reopened.read(fresh, version: "v1", length: length, index: 1)
        XCTAssertEqual(first, chunk)
        XCTAssertEqual(last, tail)
        var changed = book()
        changed.row.url = "https://example.org/other.pdf"
        let origin = Key(book: book(), auth: account(), source: .origin(try XCTUnwrap(URL(string: "https://example.org/a.pdf"))))
        for foreign in [key(auth: account("other")), key(auth: account(reset: 8)), key(book("other")),
                        key(book(created: 12)), key(changed), origin] {
            let hit = await reopened.info(foreign)
            XCTAssertNil(hit)
        }
        for (version, bytes, index) in [("v2", length, 0), ("v1", length + 1, 0), ("v1", length, 2),
                                        ("v1", length, -1), ("v1", length, Int.max)] {
            let miss = await reopened.read(fresh, version: version, length: bytes, index: index)
            XCTAssertNil(miss)
        }
    }

    func testLateResponsesCannotReplaceNewVersionOrReviveClearedData() async {
        let cache = PDFBlockCache(directory: directory)
        let old = key()
        await cache.save(chunk, for: old, version: "v1", length: length, index: 0)
        let new = key(book(version: "v2"))
        XCTAssertEqual(old, new)
        await cache.save(tail, for: new, version: "v2", length: length, index: 1)
        await cache.save(chunk, for: old, version: "v1", length: length, index: 0)
        await cache.remove(old)
        let current = await cache.info(new)
        let absent = await cache.read(new, version: "v2", length: length, index: 0)
        XCTAssertEqual(current?.version, "v2")
        XCTAssertNil(absent)
        await cache.remove(new)
        await cache.save(tail, for: new, version: "v2", length: length, index: 1)
        let afterRemove = await cache.info(key())
        XCTAssertNil(afterRemove)

        let pending = key()
        await cache.clear()
        await cache.save(tail, for: pending, version: "v1", length: length, index: 1)
        let afterClear = await cache.info(key())
        XCTAssertNil(afterClear)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
    }

    func testIncompleteOrCorruptBlocksCannotProduceAReadingCopy() async throws {
        let cache = PDFBlockCache(directory: directory)
        let item = book()
        let source = try XCTUnwrap(item.sources.last)
        let origin = Key(book: item, auth: account(), source: source)
        let version = "full:\"tag\""
        let target = directory.appendingPathComponent("restored.pdf")
        await cache.save(chunk, for: origin, version: version, length: length, index: 0)
        let incomplete = await cache.restore(origin, version: version, length: length, to: target)
        XCTAssertFalse(incomplete)
        XCTAssertFalse(FileManager.default.fileExists(atPath: target.path))
        await cache.save(tail, for: origin, version: version, length: length, index: 1)
        let restored = await cache.restore(origin, version: version, length: length, to: target)
        XCTAssertTrue(restored)
        XCTAssertEqual(try Data(contentsOf: target), chunk + tail)
        let duplicate = await cache.restore(origin, version: version, length: length, to: target)
        XCTAssertFalse(duplicate)
        XCTAssertEqual(try Data(contentsOf: target), chunk + tail)
        try FileManager.default.removeItem(at: target)

        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        let last = try XCTUnwrap(files.first { (try? Data(contentsOf: $0)) == tail })
        try Data([98, 99, 101]).write(to: last)
        let corrupt = await cache.restore(origin, version: version, length: length, to: target)
        XCTAssertFalse(corrupt)
        XCTAssertFalse(FileManager.default.fileExists(atPath: target.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: last.path))
    }

    func testInterruptedOriginReplacementCannotReuseAnOldTailWithTheSameValidator() async throws {
        let cache = PDFBlockCache(directory: directory)
        let item = book()
        let source = try XCTUnwrap(item.sources.last)
        let first = Key(book: item, auth: account(), source: source)
        let tag = "full:W/\"same\""
        await cache.save(chunk, for: first, version: tag, length: length, index: 0)
        await cache.save(tail, for: first, version: tag, length: length, index: 1)
        let before = await cache.info(first)
        XCTAssertEqual(before?.length, length)
        let second = Key(book: item, auth: account(), source: source)
        let replacement = Data(repeating: 42, count: chunk.count)
        await cache.save(replacement, for: second, version: tag, length: length, index: 0)
        let reopened = PDFBlockCache(directory: directory)
        let fresh = Key(book: item, auth: account(), source: source)
        let partial = await reopened.info(fresh)
        XCTAssertNil(partial)
        let restored = await reopened.restore(fresh, version: tag, length: length,
                                              to: directory.appendingPathComponent("mixed.pdf"))
        XCTAssertFalse(restored)
    }

    func testCatalogArrivesWhileOpeningSameVersion() async {
        let cache = PDFBlockCache(directory: directory)
        let original = key()
        _ = await cache.info(original, expectedVersion: "v1")
        await cache.retain(["book": book()], auth: account())
        await cache.save(tail, for: original, version: "v1", length: length, index: 1)
        let hit = await cache.read(key(), version: "v1", length: length, index: 1)
        XCTAssertEqual(hit, tail)
    }

    func testInvalidBoundsCapacityEvictionAndCatalogRevocation() async {
        let cache = PDFBlockCache(directory: directory, maxBytes: chunk.count)
        let original = key()
        for (version, bytes, index) in [("", 3, 0), ("v1", 0, 0), ("v1", length, 0), ("v1", 3, 1),
                                        ("v1", Int.max, 0), ("v1", 3, Int.min)] {
            await cache.save(tail, for: original, version: version, length: bytes, index: index)
        }
        let invalid = await cache.info(original)
        XCTAssertNil(invalid)
        await cache.save(chunk, for: original, version: "v1", length: length, index: 0)
        await cache.save(tail, for: original, version: "v1", length: length, index: 1)
        await cache.retain(["book": book()], auth: account())
        let evicted = await cache.read(original, version: "v1", length: length, index: 0)
        let retained = await cache.read(original, version: "v1", length: length, index: 1)
        XCTAssertNil(evicted)
        XCTAssertEqual(retained, tail)
        await cache.retain(["book": book(version: "v2")], auth: account())
        await cache.save(tail, for: original, version: "v1", length: length, index: 1)
        let revoked = await cache.info(key())
        XCTAssertNil(revoked)
    }

    func testExpiryAndOrphanCleanupAfterRestart() async throws {
        let cache = PDFBlockCache(directory: directory)
        await cache.save(tail, for: key(), version: "v1", length: length, index: 1)
        let index = directory.appendingPathComponent("index")
        var rows = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: index)) as? [[String: Any]])
        rows[0]["saved"] = 0
        try JSONSerialization.data(withJSONObject: rows).write(to: index)
        let orphan = directory.appendingPathComponent(UUID().uuidString)
        try tail.write(to: orphan)
        let reopened = PDFBlockCache(directory: directory)
        let expired = await reopened.info(key())
        XCTAssertNil(expired)
        let names = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        XCTAssertEqual(names, ["index"])
    }

    func testManifestCorruptionCannotRelabelIntactBytes() async throws {
        let cache = PDFBlockCache(directory: directory)
        await cache.save(tail, for: key(), version: "v1", length: length, index: 1)
        let index = directory.appendingPathComponent("index")
        var rows = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: index)) as? [[String: Any]])
        rows[0]["info"] = ["version": "v2", "length": length] as [String: Any]
        try JSONSerialization.data(withJSONObject: rows).write(to: index)
        let restarted = PDFBlockCache(directory: directory)
        let swapped = await restarted.read(key(), version: "v2", length: length, index: 1)
        XCTAssertNil(swapped)
    }
}
