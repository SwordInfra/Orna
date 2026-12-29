import Foundation

extension ModelTests {
    static func restartShelf() async {
        for count in [0, 80, 1000] {
            let server = Fixture(), first = server.model()
            let (since, rows) = populate(server, count: count)
            server.shelfDelay = 15
            let start = Date()
            await first.start()
            let cold = Date().timeIntervalSince(start)
            let requests = server.paths.count
            check(requests == max(1, (count+79)/80) && first.books.count == count, "fully load \(count) PDFs")
            server.paths = []
            let second = MobileModel()
            server.afterSnapshot = {
                check(second.books.isEmpty && second.user == nil && second.initialPreview.isEmpty,
                      "no snapshot may be published before admission")
            }
            let restart = Date()
            await second.start()
            let warm = Date().timeIntervalSince(restart)
            check(server.paths == [since] && second.books.count == count && second.user != nil && !second.busy,
                  "restart \(count) PDFs with one authorized delta")
            print("Shelf \(count) PDFs, 15 ms simulated per request: cold \(requests) / \(Int(cold*1000)) ms, restart \(server.paths.count) / \(Int(warm*1000)) ms")
            if let book = second.books.first {
                server.pages["library?key=book"] = shelfPage([rows[0]], total: count)
                await second.open(book)
                check(server.paths.last == "library?key=book" && second.document?.book.id == "book",
                      "resume still verifies the current book")
            }
            await second.signOut()
            server.paths = []
            let next = server.model()
            await next.start()
            check(server.paths.first == "library?after=0", "logout discards the snapshot")
            await next.signOut()
        }
    }

    static func restoredDelta() async {
        let server = Fixture(), first = server.model(pending: true)
        server.failWrites = true
        let (since, rows) = populate(server, count: 81)
        await first.start()
        await first.refresh()
        server.paths = []
        var changed = shelfPage([], total: rows.count, delta: true)
        changed.shelfVersion = 101
        changed.catalogChanges = 1
        changed.removedKeys = [rows[80].key]
        server.pages[since] = changed
        let restored = MobileModel()
        await restored.start()
        check(restored.books.count == 80 && !restored.books.contains { $0.id == rows[80].key },
              "apply deletions against the complete cached shelf")
        check(restored.books.first?.page == 57 && restored.syncPending, "overlay pending progress after reconciliation")
        await restored.signOut()
    }

    static func restoreBoundaries() async throws {
        for change in ["account", "reset", "revoked", "offline", "settings", "scope", "incomplete",
                       "damage", "changedDuringPaging", "unknownProgress", "rollback"] {
            let server = Fixture(), first = server.model()
            let (since, rows) = populate(server, count: 81)
            if change == "incomplete" { server.afterSnapshot = { server.offline = true } }
            if change == "changedDuringPaging" { server.pages["library?after=80"]?.shelfVersion = 101 }
            await first.start()
            server.paths = []
            server.offline = false
            var delta = shelfPage([], total: rows.count, delta: true)
            switch change {
            case "account": Vault.saved?.credential = server.token("a", "r", user: "different")
            case "reset":
                server.resetVersion = 2
                Vault.saved?.credential = server.token("a", "r")
            case "revoked": server.admissionError = "sign_in_required"
            case "offline": server.offline = true
            case "settings": delta.storeOnlinePdfs = false
            case "scope": delta.shelfScope = "export"
            case "rollback": delta.shelfVersion = 99
            case "unknownProgress":
                delta.shelfVersion = 101
                delta.progressHints = [ProgressHint(key: "unknown", revision: 2)]
            case "damage":
                let saved = await ShelfSnapshot.load(for: Vault.saved!.credential)
                check(saved != nil, "damage test requires a saved snapshot")
                try Data("invalid".utf8).write(to: ShelfSnapshot.file)
            default: break
            }
            server.pages[since] = delta
            server.pages["library?after=0"] = nil
            server.row.title = "Fresh"
            let restored = MobileModel()
            await restored.start()
            if change == "revoked" || change == "offline" {
                check(restored.books.isEmpty && restored.user == nil, "no cached content when \(change)")
            } else {
                check(restored.books.count == 1 && restored.books.first?.title == "Fresh" &&
                      server.paths.last == "library?after=0", "reload the shelf on \(change)")
                if ["account", "reset", "incomplete", "damage", "changedDuringPaging"].contains(change) {
                    check(server.paths == ["library?after=0"], "discard unusable checkpoint on \(change)")
                }
            }
            await restored.signOut()
        }
    }

    private static func populate(_ server: Fixture, count: Int) -> (String, [LibraryRow]) {
        let rows = (0..<count).map { n -> LibraryRow in
            var row = server.row
            row.key = n == 0 ? "book" : "other-\(n)"
            row.progressKey = "pos-" + row.key
            return row
        }
        for start in stride(from: 0, to: max(count, 1), by: 80) {
            let end = min(start+80, count)
            server.pages["library?after=\(start)"] = shelfPage(Array(rows[start..<end]), total: count, next: end)
        }
        let since = "library?after=\(count)&since=100&scope=library-web"
        server.pages[since] = shelfPage([], total: count, delta: true)
        return (since, rows)
    }

    private static func shelfPage(_ rows: [LibraryRow], total: Int, next: Int? = nil, delta: Bool = false) -> LibraryPage {
        LibraryPage(storeOnlinePdfs: true, shelfVersion: 100, shelfScope: "library-web", removedKeys: [],
                    catalogCursor: total, delta: delta, catalogChanges: 0, progressHints: [],
                    records: rows, nextCursor: next ?? total, hasMore: (next ?? total) < total,
                    plan: "pro", onlinePdfPreference: "cloud", syncLocalPdfs: true, resetVersion: 1)
    }
}
