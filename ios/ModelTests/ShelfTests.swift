import Foundation

extension ModelTests {
    private static func row(_ key: String, page: Int = 42, revision: Int = 1) -> String {
        """
        {"key":"\(key)","progress_key":"pos-\(key)","source":"online_pdf","title":"\(key)",
         "page":\(page),"revision":\(revision),"created_at":1,"operation_at":\(revision * 10),
         "stored":true,"cover":false}
        """
    }

    private static func page(_ version: Int, cursor: Int = 9, records: [String] = [], delta: Bool = false,
                             hints: String = "[]", removed: String = "[]", changes: Int = 0,
                             plan: String = "pro", more: Bool = false) throws -> LibraryPage {
        try Wire.decode(LibraryPage.self, Data("""
        {"plan":"\(plan)","sync_local_pdfs":\(plan == "pro"),"online_pdf_preference":"cloud",
         "store_online_pdfs":true,"reset_version":1,"records":[\(records.joined(separator: ","))],
         "next_cursor":\(cursor),"has_more":\(more),"shelf_version":\(version),"catalog_cursor":\(cursor),
         "delta":\(delta),"catalog_changes":\(changes),"progress_hints":\(hints),"removed_keys":\(removed)}
        """.utf8))
    }

    private static func pagingDuringDownload() async throws {
        let server = Fixture(), model = server.model()
        server.pages["library?after=0"] = try page(100, cursor: 8, records: [row("other")], more: true)
        server.pages["library?after=8"] = try page(100, records: [row("book")])
        server.pages["library?key=other"] = try page(100, records: [row("other", page: 46, revision: 2)])
        var opening: Task<Void, Never>?
        var downloading = false
        server.duringDownload = {
            downloading = true
            while model.busy { await Task.yield() }
        }
        server.afterSnapshot = {
            server.afterSnapshot = {
                guard let book = model.initialPreview.first else { fatalError("missing preview") }
                opening = Task { await model.open(book) }
                for _ in 0..<1000 where !downloading { await Task.yield() }
                check(downloading, "download starts before the last page arrives")
            }
        }
        await model.start()
        await opening?.value
        check(model.document?.book.page == 46 && model.books.count == 2, "full shelf retains the verified download")
        await model.signOut()
    }

    static func pendingOnAnotherBook() async throws {
        for sameBook in [false, true] {
            let server = Fixture(), model = server.model(pending: true)
            server.pages["library?after=0"] = try page(1, records: [row("book"), row("other")])
            server.pages["library?key=other"] = try page(2, records: [row("other", page: 63, revision: 2)])
            let target = sameBook ? "book" : "other"
            var opening: Task<Void, Never>?
            server.beforeWrite = {
                guard let selected = model.books.first(where: { $0.id == target }) else {
                    check(false, "missing target on shelf")
                    return
                }
                opening = Task { await model.open(selected) }
                for _ in 0..<1000 where model.document == nil { await Task.yield() }
                if sameBook {
                    check(!server.paths.contains("library?key=book"), "wait for this book's pending write")
                } else {
                    check(model.document?.book.page == 63 && model.syncPending,
                          "open another book at its live page before the previous write finishes")
                }
            }
            await model.start()
            for _ in 0..<1000 where opening == nil { await Task.yield() }
            await opening?.value
            for _ in 0..<1000 where model.syncPending { await Task.yield() }
            check(model.document?.book.page == (sameBook ? 57 : 63) && server.writes.map(\.page) == [57] &&
                  !model.syncPending, "keep each book's progress and send exactly once")
            await model.signOut()
        }
    }

    static func unfinishedShelf() async throws {
        try await pagingDuringDownload()
        for mode in ["ready", "removed", "suspend", "interrupt"] {
            let server = Fixture(), model = server.model(pending: true)
            server.failWrites = true
            server.pages["library?after=0"] = try page(100, cursor: 8, records: [row("other")], more: true)
            server.pages["library?after=8"] = try page(100, cursor: 9, records: [row("book")], more: mode == "interrupt")
            server.pages["library?key=other"] = try page(100, records: mode == "removed" ? [] : [row("other", page: 46, revision: 2)])
            server.afterSnapshot = {
                server.afterSnapshot = {
                    guard let book = model.initialPreview.first else { fatalError("missing preview") }
                    await model.open(book)
                    if mode == "removed" {
                        check(model.document == nil && server.downloads.isEmpty, "recheck removal before downloading")
                        return
                    }
                    check(model.document?.book.page == 46 && model.busy, "resume from the verified page before pagination ends")
                    check(model.readingKey == ["reader", book.id, String(book.createdAt)],
                          "early open uses the verified account and book for appearance settings")
                    if let file = model.document?.file { model.observe(47, file: file) }
                    check(Vault.saved?.pending.entries["book"]?.page == 57 && server.writes.isEmpty,
                          "no reconciliation or upload of unseen rows")
                    if mode == "suspend" { model.suspend() }
                    if mode == "interrupt" { server.offline = true }
                }
            }
            await model.start()
            if mode != "removed" {
                check((model.document != nil) == (mode == "ready"), "only a valid foreground reader survives")
                check(Vault.saved?.pending.entries["other"]?.page == 47 && Vault.saved?.pending.entries["book"]?.page == 57,
                      "preserve both observations")
            }
            await model.signOut()
        }
        let server = Fixture(), model = server.model(pending: true)
        server.failWrites = true
        server.pages["library?after=0"] = try page(100, cursor: 8, records: [row("other")], more: true)
        server.pages["library?after=8"] = try page(100, records: [row("book")])
        server.afterSnapshot = { server.offline = true }
        await model.start()
        check(model.user == nil && model.initialPreview.isEmpty && Vault.saved?.pending.entries["book"]?.page == 57,
              "an interrupted snapshot cannot remove pending pages for unseen records")
        server.offline = false
        server.afterSnapshot = {
            server.afterSnapshot = {
                check(model.initialPreview.map(\.id) == ["other"] && model.user == nil &&
                      server.writes.isEmpty && model.syncPending, "no unsolicited writes while loading the rest")
            }
        }
        await model.retrySavedSession()
        check(model.initialPreview.isEmpty && model.books.count == 2 &&
              model.books.first(where: { $0.id == "book" })?.page == 57, "publish only a reconciled complete snapshot")
        await model.signOut()
    }

    static func shareWhileReading() async throws {
        let lookup = "library?key=book", delta = "library?after=9&since=100&scope=library-web"
        let web = """
        {"key":"shared","title":"Article","source":"web","url":"https://example.org/story",
         "created_at":200,"revision":0,"stored":false,"cover":false}
        """
        for mode in ["import", "closeDuringCheck", "manualRefresh", "progressOnly", "logout"] {
            let server = Fixture(), model = server.model()
            var initial = try page(100, records: [row("book")])
            initial.shelfScope = "library-web"
            server.pages["library?after=0"] = initial
            server.pages[lookup] = initial
            await model.start()
            await model.open(model.books[0])
            check(model.document != nil, "open the reader before switching apps")
            server.paths = []
            model.suspend()
            var latest = try page(101, cursor: mode == "progressOnly" ? 9 : 10, records: [row("book")])
            latest.shelfScope = initial.shelfScope
            server.pages[lookup] = latest
            var added = try page(101, cursor: 10, records: [web], delta: true, changes: 1)
            added.shelfScope = initial.shelfScope
            server.pages[delta] = added
            if mode == "closeDuringCheck" { server.afterSnapshot = { model.closeDocument() } }
            await model.resume()
            if mode != "closeDuringCheck" {
                check(server.paths == [lookup] && model.document != nil, "verify only the open PDF on resume")
                model.closeDocument()
            }
            if mode == "manualRefresh" { await model.refresh() }
            if mode == "logout" { await model.signOut() }
            if mode == "progressOnly" || mode == "logout" {
                for _ in 0..<20 { await Task.yield() }
                check(server.paths == [lookup] && !model.books.contains(where: { $0.id == "shared" }),
                      "page turns and a superseded account never trigger a deferred shelf pull")
            } else {
                for _ in 0..<1000 where model.books.count != 2 || model.busy { await Task.yield() }
                check(server.paths == [lookup, delta] && model.books.sorted(by: Book.newest).first?.id == "shared",
                      "a single catalog delta exposes the imported page as soon as reading ends")
            }
            if mode != "logout" { await model.signOut() }
        }
    }

    static func incrementalShelf() async throws {
        let server = Fixture(), model = server.model()
        let first = "library?after=0", since100 = "library?after=9&since=100"
        server.shelfVersion = 100
        server.pages[first] = try page(100, records: [row("book"), row("other")])
        server.pages[since100] = try page(100, delta: true)
        await model.start()
        await model.heartbeat()
        check(server.paths == [first, "account/heartbeat"], "unchanged shelf still checks admission without another catalog read")
        server.paths = []
        await model.refresh()
        check(server.paths == [since100] && model.books.count == 2, "unchanged pull-to-refresh retains the snapshot")

        server.paths = []
        server.shelfVersion = 101
        server.pages[since100] = try page(101, delta: true, hints: #"[{"key":"pos-book","revision":2}]"#)
        server.pages["library?key=book"] = try page(101, records: [row("book", page: 57, revision: 2)])
        await model.heartbeat()
        check(server.paths == ["account/heartbeat", since100, "library?key=book"] && model.books.count == 2 &&
              model.books.first(where: { $0.id == "book" })?.page == 57,
              "a progress-only delta looks up just the changed book")

        server.paths = []
        let remove = "library?after=9&since=101"
        server.pages[remove] = try page(102, cursor: 10, delta: true, removed: #"["book"]"#, changes: 1)
        await model.refresh()
        check(server.paths == [remove] && model.books.map(\.id) == ["other"], "apply deletions without dropping unchanged rows")

        server.paths = []
        let add = "library?after=10&since=102"
        server.pages[add] = try page(103, cursor: 11, records: [row("new")], delta: true, changes: 1)
        await model.refresh()
        check(server.paths == [add] && Set(model.books.map(\.id)) == ["other", "new"], "advance the catalog cursor after deletion")

        server.paths = []
        let unknown = "library?after=11&since=103"
        server.pages[unknown] = try page(104, cursor: 11, delta: true, hints: #"[{"key":"unknown","revision":1}]"#)
        server.pages[first] = try page(104, cursor: 11, records: [row("other", page: 31, revision: 2)])
        await model.refresh()
        check(server.paths == [unknown, first] && model.books.count == 1 && model.books.first?.page == 31,
              "unaccounted changes fall back to a complete snapshot")

        server.paths = []
        server.plan = "plus"
        server.syncLocal = false
        server.shelfVersion = 104
        server.pages[first] = try page(104, cursor: 11, records: [row("other", page: 31, revision: 2)], plan: "plus")
        await model.heartbeat()
        check(server.paths == ["account/heartbeat", first] && model.plan == "plus",
              "a permission change invalidates a matching checkpoint")
        await model.signOut()
    }
}

extension ModelTests {
    static func shelfScope() async throws {
        let server = Fixture(), model = server.model()
        let first = "library?after=0", since = "library?after=9&since=100"
        var snapshot = try page(100, records: [row("book")])
        snapshot.shelfScope = nil
        server.pages[first] = snapshot
        server.shelfVersion = 100
        server.shelfScope = "library-web"
        snapshot.shelfScope = "library-web"
        server.pages[since] = snapshot
        await model.start()
        await model.heartbeat()
        check(server.paths == [first, "account/heartbeat", since],
              "an equal number in a different version scope must still refresh the shelf")

        var delta = try page(101, delta: true, hints: #"[{"key":"pos-book","revision":2}]"#)
        delta.shelfScope = "library-web"
        server.pages[since + "&scope=library-web"] = delta
        let lookup = "library?key=book"
        var latest = try page(101, records: [row("book", page: 44, revision: 2)])
        latest.shelfScope = "export"
        server.pages[lookup] = latest
        latest.shelfScope = "library-web"
        server.pages[first] = latest
        server.paths = []
        await model.refresh()
        check(server.paths == [since + "&scope=library-web", lookup, first],
              "a changed scope during a progress lookup requires a fresh snapshot")
        await model.signOut()
    }
}
