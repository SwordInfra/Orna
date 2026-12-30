import Foundation

extension ModelTests {
    private static func readAndClose(_ model: MobileModel) async {
        await model.open(model.books[0])
        guard let document = model.document else { check(false, "expected a readable PDF"); return }
        model.metadata(author: nil, pages: 200, file: document.file)
        model.closeDocument()
        check(!FileManager.default.fileExists(atPath: document.file.path), "delete the temporary reading file")
    }

    static func authorizedPDFCache() async throws {
        let server = Fixture(), model = server.model()
        server.row.fileVersion = "first"
        server.row.url = nil
        await model.start()
        await readAndClose(model)
        let firstCache = PDFCache().candidate(model.books[0], Vault.saved!.credential)
        await readAndClose(model)
        let nextCache = PDFCache().candidate(model.books[0], Vault.saved!.credential)
        check(firstCache != nil && firstCache?.file == nextCache?.file,
              "reopening a validated file avoids replacing the same cache entry")
        check(server.downloads.count == 1 && server.probes == 1 &&
              server.paths.filter { $0 == "library?key=book" }.count == 2,
              "two online book checks need just one full transfer")
        let restart = MobileModel()
        await restart.start()
        await readAndClose(restart)
        check(server.downloads.count == 1 && server.probes == 2, "revalidate across launch")
        server.offline = true
        await restart.open(restart.books[0])
        check(restart.document == nil, "never authorize a cached document offline")
        server.offline = false
        server.row.fileVersion = "other"
        await readAndClose(restart)
        check(server.downloads.count == 2 && server.probes == 2, "replace files even at equal length")
        server.row.createdAt += 1
        await restart.refresh()
        await readAndClose(restart)
        check(server.downloads.count == 3, "a recreated book never inherits a prior copy")
        server.row.fileVersion = nil
        await readAndClose(restart)
        await readAndClose(restart)
        check(server.downloads.count == 5, "an unversioned server requires full transfers")
        await restart.signOut()

        let local = Fixture(), reader = local.model()
        local.row.fileVersion = "permanent"
        local.row.source = "local_pdf"
        await reader.start()
        await readAndClose(reader)
        await reader.open(reader.books[0])
        let file = reader.document!.file
        reader.metadata(author: nil, pages: 200, file: file)
        let cache = PDFCache()
        let saved = cache.candidate(reader.books[0], Vault.saved!.credential)!
        try Data("damaged".utf8).write(to: saved.file)
        let active = try Data(contentsOf: file)
        check(active == Data("fixture".utf8), "a cache replacement cannot change the active reader")
        reader.closeDocument()
        await readAndClose(reader)
        check(local.downloads.count == 2, "detect same-size corruption and retry the network")
        local.downloadErrors[.cloud] = "pdf_storage_not_entitled"
        await reader.open(reader.books[0])
        check(reader.document == nil && local.probes == 3, "a denied object cannot be read from disk")
        local.downloadErrors = [:]
        await readAndClose(reader)
        local.plan = "plus"
        local.syncLocal = false
        await reader.heartbeat()
        await reader.open(reader.books[0])
        check(reader.document == nil && local.probes == 3 && noPDFs(), "Pro to Plus evicts the local original")
        await reader.signOut()
    }

    static func cancelledBlock() async throws {
        let server = Fixture(), model = server.model()
        server.row.fileVersion = "ranges"
        await model.start()
        server.ranges = PDFRanges(length: PDFRanges.chunkSize + 1, read: { _ in Data() },
                                   readAuthorized: { _, _ in
            await MainActor.run { model.closeDocument() }
            return Data([42])
        })
        await model.open(model.books[0])
        guard let active = model.document else { check(false, "open ranged fixture"); return }
        model.metadata(author: nil, pages: 200, file: active.file)
        do {
            _ = try await model.readBlock(1, file: active.file)
            check(false, "discard block returned after navigating back")
        } catch is CancellationError {}
        check(model.document == nil && !FileManager.default.fileExists(atPath: active.file.path),
              "late block cannot reopen a closed reader")
        server.ranges = PDFRanges(length: PDFRanges.chunkSize + 1, read: { _ in Data() },
                                   readAuthorized: { _, _ in throw ServiceError("pdf_storage_not_entitled") })
        await model.open(model.books[0])
        guard let second = model.document else { check(false, "reopen ranged fixture"); return }
        check(server.probes == 0, "first block never persisted as a whole PDF")
        do {
            _ = try await model.readBlock(1, file: second.file)
            check(false, "denied block cannot return data")
        } catch let issue as ServiceError {
            check(issue.invalidatesPDF && model.document == nil, "denial closes the affected document")
        }
        await model.signOut()
    }

    private static func noPDFs() -> Bool {
        let contents = try? FileManager.default.contentsOfDirectory(atPath: PDFCache.location.path)
        return (contents ?? []).allSatisfy { $0 == "index" }
    }

    static func cacheBoundaries() async {
        for change in ["origin", "reset", "revoked", "deleted", "logout", "sync"] {
            let server = Fixture(), model = server.model()
            server.row.fileVersion = "original"
            await model.start()
            await readAndClose(model)
            check(!noPDFs(), "populate cache before \(change)")
            switch change {
            case "origin":
                server.cloudFirst = false
                await readAndClose(model)
                check(server.downloads.map(\.0) == [.cloud, .origin(URL(string: server.row.url!)!)],
                      "a cached cloud file must not skip a preferred origin")
                await model.signOut()
            case "reset":
                server.resetVersion += 1
                await model.open(model.books[0])
            case "revoked", "sync":
                server.admissionError = change == "sync" ? "sync_mode_inactive" : "sign_in_required"
                await model.heartbeat()
            case "deleted":
                server.pages["library?key=book"] = LibraryPage(storeOnlinePdfs: true, records: [],
                    nextCursor: 1, hasMore: false, plan: "pro", onlinePdfPreference: "cloud",
                    syncLocalPdfs: true, resetVersion: 1)
                await model.open(model.books[0])
            default: await model.signOut()
            }
            check(noPDFs() && model.document == nil && server.probes == 0, "revoke cached content on \(change)")
            await model.signOut()
        }
    }

    static func cacheLimits() throws {
        let server = Fixture(), fm = FileManager.default
        server.row.fileVersion = "first"
        let auth = server.token("a", "b")
        let file = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: file) }
        try Data("fixture".utf8).write(to: file)
        let copy = PDFCopy(file: file, checksum: PDFCopy.checksum(of: file))
        func book(_ key: String) -> Book {
            var row = server.row
            row.key = key
            return Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
        }
        for (count, bytes) in [(2, 100), (20, 16)] {
            let cache = PDFCache(maxCount: count, maxBytes: bytes)
            for key in ["a", "b"] { cache.keep(copy, book: book(key), auth: auth) }
            let restored = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? fm.removeItem(at: restored) }
            guard let hit = cache.candidate(book("a"), auth)?.restore(to: restored) else {
                check(false, "expected a validated hit")
                return
            }
            cache.keep(hit, book: book("a"), auth: auth)
            cache.keep(copy, book: book("c"), auth: auth)
            check(cache.candidate(book("a"), auth) != nil && cache.candidate(book("b"), auth) == nil &&
                  cache.candidate(book("c"), auth) != nil, "evict least recent by count or bytes")
            check(cache.candidate(book("c"), server.token("a", "b", user: "another")) == nil,
                  "scope to the signed-in account")
            server.resetVersion += 1
            check(cache.candidate(book("c"), server.token("a", "b")) == nil, "scope to the reset generation")
            cache.clear()
            check(fm.fileExists(atPath: file.path), "eviction preserves the reader file")
        }
    }
}
