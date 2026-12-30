import Foundation

extension ModelTests {
    static func persistentCovers() async throws {
        let server = Fixture(), model = server.model()
        server.row.fileVersion = "edition1"
        await model.start()
        await model.open(model.books[0])
        let file = model.document!.file
        let bytes = Data("preview".utf8)
        model.thumbnail(bytes, file: file)
        model.closeDocument()
        let closed = await model.cachedThumbnail(file: file)
        check(closed == nil, "a closed Reader cannot access its cover")

        let next = MobileModel()
        await next.start()
        let original = next.books[0]
        let image = await next.cover(original)
        check(image != nil && !next.needsThumbnail(original) && server.coverReads == 0,
              "the new shelf retrieves the first page from disk without a cloud cover")
        await next.open(original)
        let hit = await next.cachedThumbnail(file: next.document!.file)
        check(hit == bytes, "reuse the exact JPEG in the outline")
        next.closeDocument()
        server.row.title = "Renamed"
        server.row.page = 50
        await next.refresh()
        let renamed = await next.cover(next.books[0])
        check(renamed === image, "title and progress are independent of the cached edition")
        server.row.fileVersion = "edition2"
        await next.refresh()
        let stale = await next.cover(original), replacement = await next.cover(next.books[0])
        check(stale == nil && replacement == nil, "do not show an earlier edition to either consumer")

        server.row.cover = true
        server.row.coverVersion = "jacket"
        await next.refresh()
        let book = next.books[0]
        async let tile = next.cover(book)
        async let stack = next.cover(book)
        let pair = await (tile, stack)
        check(pair.0 != nil && pair.0 === pair.1 && server.coverReads == 1, "coalesce simultaneous cover requests")
        let restarted = MobileModel()
        await restarted.start()
        let remote = await restarted.cover(restarted.books[0])
        check(remote != nil && server.coverReads == 1, "a matching cloud cover survives a restart")
        server.row.createdAt += 1
        await restarted.refresh()
        let changed = restarted.books[0]
        let key = restarted.coverKey(changed)!
        server.duringCover = { await restarted.signOut() }
        let late = await restarted.cover(changed)
        let saved = await CoverCache().read(key)
        check(late == nil && saved == nil && server.coverReads == 2, "a late reply cannot repopulate the cache after logout")
    }

    static func coverCacheLimits() async throws {
        let server = Fixture(), fm = FileManager.default
        let data = Data("fixture".utf8)
        func key(_ name: String, user: String = "reader") -> CoverCache.Key {
            var row = server.row
            row.key = name
            let book = Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
            return CoverCache.Key(book, server.token("a", "b", user: user))!
        }
        for (count, bytes) in [(2, 100), (20, data.count * 2)] {
            let directory = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? fm.removeItem(at: directory) }
            let cache = CoverCache(directory: directory, maxCount: count, maxBytes: bytes)
            let a = key("a"), b = key("b"), c = key("c")
            cache.save(data, for: a)
            cache.save(data, for: b)
            check(await cache.read(a) == data, "touch an older entry")
            cache.save(data, for: c)
            check(await cache.read(b) == nil, "evict the oldest entry by count or total bytes")
            check(await cache.read(a) == data, "keep a recently used entry")
            check(await cache.read(key("a", user: "other")) == nil, "isolate accounts with the same record and device")
            server.resetVersion += 1
            check(await cache.read(key("a")) == nil, "isolate reset generations")
            cache.remove(a.book)
            check(await cache.read(a) == nil, "retire a deleted record")
            let files = try fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
            guard let file = files.first(where: { $0.lastPathComponent != "index" }) else {
                check(false, "expected the remaining compressed image")
                continue
            }
            try Data(count: data.count).write(to: file)
            check(await cache.read(c) == nil, "same-length corrupt images are cache misses")
        }
    }
}
