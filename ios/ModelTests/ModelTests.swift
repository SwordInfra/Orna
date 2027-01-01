import Foundation

@main @MainActor struct ModelTests {
    static var failed = 0
    static func check(_ value: Bool, _ message: String, line: Int = #line) {
        if !value { print("FAIL (\(line)) \(message)"); failed += 1 }
    }

    static func coldStart() async {
        let server = Fixture(), model = server.model(pending: true)
        server.offline = true
        await model.start()
        check(model.user == nil && model.syncPending, "the reconnect screen must warn about unsent pages")
        server.offline = false
        for error in ["invalid_credentials", "device_limit_reached"] {
            server.loginError = error
            await model.signIn(email: "reader@example.org", password: "bad")
            check(Vault.saved?.pending.entries["book"]?.page == 57 && server.revoked.isEmpty,
                  "failed login must leave the original device and queue intact")
        }
        server.loginError = nil
        server.failWrites = true
        let restarted = MobileModel()
        server.offline = true
        await restarted.start()
        await restarted.signIn(email: "reader@example.org", password: "good")
        server.offline = false
        await restarted.signIn(email: "reader@example.org", password: "good")
        check(restarted.books.first?.page == 57 && restarted.syncPending, "same account must recover after restart")
        await restarted.signOut()
        check(Vault.saved == nil && !restarted.syncPending, "explicit logout clears the session")
    }

    static func switchAccount() async {
        let server = Fixture(), model = server.model(pending: true)
        server.offline = true
        await model.start()
        server.offline = false
        server.loginUser = "different"
        await model.signIn(email: "reader@example.org", password: "good")
        check(model.user == nil && Vault.saved?.pending.entries["book"]?.page == 57,
              "account mismatch requires an explicit logout")
        await model.signOut()
        await model.signIn(email: "reader@example.org", password: "good")
        check(model.user?.id == "different" && model.books.first?.page == 42 && server.writes.isEmpty,
              "no pending observation crosses account boundaries")
        await model.signOut()
    }

    static func replay() async {
        for outcome in ["success", "expiredTwice", "removed"] {
            let server = Fixture(), model = server.model(pending: true)
            Vault.saved?.rotation = .init(refreshToken: "initialRefresh", nextAccessToken: "expired",
                                           nextRefreshToken: "replacement")
            server.failWrites = true
            server.expireAll = outcome == "expiredTwice"
            if outcome == "removed" { server.rotationError = "sign_in_required" }
            await model.start()
            switch outcome {
            case "success":
                check(server.rotations.map(\.refreshToken) == ["initialRefresh", "replacement"]
                        && model.books.first?.page == 57, "expired replay must rotate once using the saved result")
            case "expiredTwice":
                check(server.rotations.count == 2 && !server.fetchedDuringRotation && model.user == nil &&
                      Vault.saved?.pending.entries["book"]?.page == 57, "bound retries and retain pending pages")
            default:
                check(model.user == nil && Vault.saved == nil, "an explicitly revoked device stays locked")
            }
            await model.signOut()
        }
    }

    static func samePageJump() async {
        let server = Fixture(), model = server.model(clock: { Date(timeIntervalSince1970: 3) })
        server.row.page = 7
        await model.start()
        await model.open(model.books[0])
        check(!model.syncPending && server.writes.isEmpty, "restoring page 7 is silent")
        server.offline = true
        model.observe(7, file: model.document!.file)
        model.closeDocument()
        await model.refresh()
        check(Vault.saved?.pending.entries["book"]?.operationAt == 3000, "retain the explicit jump offline")
        server.row.page = 5
        server.row.operationAt = 2000
        server.row.revision = 2
        server.offline = false
        await model.refresh()
        await model.refresh()
        check(server.row.page == 7 && server.row.operationAt == 3000 && server.writes.last?.baseRevision == 2 &&
              !model.syncPending, "the newer jump supersedes an older page turn on another device")
        await model.signOut()
    }

    static func delayedCatalog(open: Bool) async {
        let server = Fixture(), model = server.model()
        await model.start()
        await model.open(model.books[0])
        server.failWrites = true
        model.observe(57, file: model.document!.file)
        model.closeDocument()
        server.afterSnapshot = {
            server.failWrites = false
            await model.heartbeat()
            for _ in 0..<100 where model.syncPending { await Task.yield() }
            check(!model.syncPending && server.row.page == 57, "fixture accepted revision 2 before stale response")
        }
        if open { await model.open(model.books[0]) }
        else { await model.refresh() }
        check(model.books.first?.page == 57 && model.books.first?.row.revision == 2,
              "a late \(open ? "open" : "shelf") result cannot roll back an acknowledged revision")
        if open {
            check(model.document?.book.page == 57, "reader opens at the latest acknowledged page")
            model.closeDocument()
        }
        server.row.page = 36
        server.row.revision = 3
        await model.refresh()
        check(model.books.first?.page == 36, "intentional backward movement is allowed")
        server.row.createdAt += 1
        server.row.page = 1
        server.row.revision = 0
        await model.refresh()
        check(model.books.first?.page == 1, "same key with a new creation time is a different record")
        await model.signOut()
    }

    static func download(plan: String) async {
        let server = Fixture()
        server.row.source = "local_pdf"
        let model = server.model()
        await model.start()
        server.duringDownload = {
            server.plan = plan
            server.syncLocal = false
            await model.heartbeat()
            check(model.books.first?.sources.isEmpty == true && model.plan == plan, "apply permission changes immediately")
        }
        await model.open(model.books[0])
        check(model.document == nil && model.books.first?.page == 42 && model.books.first?.unavailableReason != nil,
              "a late PDF cannot bypass \(plan) local access")
        check(!FileManager.default.fileExists(atPath: server.lastFile!.path), "delete late temporary files")
        await model.signOut()
    }

    static func retryAfterUnlock() async {
        let server = Fixture(), model = server.model(pending: true)
        Vault.locked = true
        await model.start()
        check(model.user == nil && model.hasSavedSession, "retry instead of overwriting an unreadable Keychain")
        await model.signIn(email: "reader@example.org", password: "good")
        Vault.locked = false
        await model.retrySavedSession()
        await model.refresh()
        check(model.user?.id == "reader" && !model.syncPending && server.writes.map(\.page) == [57],
              "unlock and retry sends the pending page exactly once")
        await model.signOut()
    }

    static func onlineDownload() async {
        let server = Fixture(), model = server.model(pending: true)
        server.failWrites = true
        await model.start()
        server.duringDownload = {
            server.plan = "plus"
            server.syncLocal = false
            await model.heartbeat()
        }
        await model.open(model.books[0])
        check(model.document?.book.page == 57 && model.document?.book.plan == "plus" && model.syncPending,
              "an online book remains readable on Plus with unsent progress")
        model.closeDocument()
        server.duringDownload = {
            server.storeOnline = false
            await model.heartbeat()
        }
        await model.open(model.books[0])
        check(model.document == nil && model.syncPending && !model.books[0].sources.contains(.cloud),
              "cloud permission removal blocks that source without losing allowed origin progress")
        check(!FileManager.default.fileExists(atPath: server.lastFile!.path), "clean up cancelled cloud download")
        await model.signOut()
    }

    static func cancelledDownload() async {
        let server = Fixture(), model = server.model()
        await model.start()
        server.duringDownload = {
            for _ in 0..<100 where model.downloadedBytes == 0 { await Task.yield() }
            check(model.downloadedBytes == 5 && model.downloadTotal == 10, "publish byte counts")
            check(model.openingBook?.id == model.books.first?.id, "loading shows the tapped record")
            model.cancelOpening()
        }
        await model.open(model.books[0])
        check(model.document == nil && model.downloadedBytes == 0 && model.downloadTotal == nil
              && model.openingID == nil && model.books[0].sourceFailure == nil,
              "cancellation clears progress without a bogus PDF error")
        check(!FileManager.default.fileExists(atPath: server.lastFile!.path), "delete a completed file after cancellation")
        server.afterSnapshot = {
            check(model.openingBook != nil, "show the reader while the record is being checked")
            model.cancelOpening()
        }
        await model.open(model.books[0])
        check(model.openingBook == nil && model.document == nil && server.downloads.count == 1,
              "back during authorization cannot open the book later")
        await model.signOut()
    }

    static func staleGrant() async {
        let server = Fixture()
        server.row.source = "local_pdf"
        let model = server.model()
        await model.start()
        server.afterSnapshot = {
            server.plan = "plus"
            server.syncLocal = false
            await model.heartbeat()
        }
        await model.open(model.books[0])
        check(model.plan == "plus" && model.books.first?.sources.isEmpty == true && server.lastFile == nil,
              "a late key lookup cannot restore a revoked grant")
        await model.signOut()
    }

    static func main() async throws {
        await annotationIsolation()
        try await activitySync()
        try await authorizedPDFCache()
        await cacheBoundaries()
        try cacheLimits()
        await admissionFailures()
        await staleRejection()
        await changedFileDuringRejection()
        await rotationDuringDownload()
        await revokedDownload()
        await rejectedProgress()
        await temporaryRecoveryBoundaries()
        await alternateSource()
        try await shelfScope()
        try await pendingOnAnotherBook()
        try await unfinishedShelf()
        try await incrementalShelf()
        try await shareWhileReading()
        await restartShelf()
        await restoredDelta()
        try await restoreBoundaries()
        await sourceErrors()
        await covers()
        try await persistentCovers()
        try await coverCacheLimits()
        await retryAfterUnlock()
        await onlineDownload()
        await cancelledDownload()
        try await cancelledBlock()
        await staleGrant()
        await firstAccess()
        await coldStart()
        await switchAccount()
        await replay()
        await samePageJump()
        await readerTranslation()
        await delayedCatalog(open: true)
        await delayedCatalog(open: false)
        await download(plan: "plus")
        await download(plan: "pro")
        if failed != 0 { print("\(failed) failures"); exit(1) }
        print("MobileModel checks passed")
    }
}
