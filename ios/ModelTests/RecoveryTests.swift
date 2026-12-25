import Foundation

extension ModelTests {
    static func admissionFailures() async {
        for reason in ["device_limit_reached", "sync_mode_inactive", "sign_in_required", "reading_reset_required", "clear_in_progress"] {
            let server = Fixture(), model = server.model(pending: true)
            server.failWrites = true
            await model.start()
            await model.open(model.books[0])
            let file = model.document!.file
            server.admissionError = reason
            await model.heartbeat()
            check(model.user == nil && model.books.isEmpty && model.document == nil &&
                  !FileManager.default.fileExists(atPath: file.path), "hide the shelf and remove the PDF on \(reason)")
            if reason == "sync_mode_inactive" || reason == "device_limit_reached" {
                check(model.hasSavedSession && model.syncPending && Vault.saved?.pending.entries["book"]?.page == 57,
                      "temporary restriction keeps a reconnectable queue on \(reason)")
                let attempts = server.writes.count
                let restart = MobileModel()
                await restart.start()
                check(restart.user == nil && server.writes.count == attempts && server.revoked.isEmpty,
                      "do not send or revoke while temporarily blocked")
                server.admissionError = nil
                server.failWrites = false
                if reason == "device_limit_reached" {
                    await restart.retrySavedSession()
                } else {
                    await restart.signIn(email: "reader@example.org", password: "good")
                }
                await restart.refresh()
                check(restart.user != nil && server.row.page == 57 && !restart.syncPending,
                      "reconnect after \(reason) reconciles and sends the unsent page")
                await restart.signOut()
            } else {
                check(Vault.saved == nil && !model.hasSavedSession && !model.syncPending, "purge on \(reason)")
            }
        }
    }

    static func staleRejection() async {
        for code in ["invalid_request", "page_count_mismatch"] {
            let server = Fixture(), model = server.model()
            server.row.pageCount = 45
            await model.start()
            await model.open(model.books[0])
            let file = model.document!.file
            model.metadata(author: nil, pages: 75, file: file)
            model.observe(57, file: file)
            server.writeError = code
            server.beforeWrite = { model.observe(44, file: file) }
            let lookup = "library?key=book"
            let checks = server.paths.filter { $0 == lookup }.count
            await model.heartbeat()
            for _ in 0..<100 where model.syncPending { await Task.yield() }
            check(server.writes.map(\.page) == [57, 44] && server.row.page == 44 && server.row.pageCount == 45 &&
                  !model.syncPending && model.document?.file == file && model.errorMessage == nil,
                  "the old \(code) cannot discard the valid replacement or close the reader")
            check(server.paths.filter { $0 == lookup }.count == checks + 2,
                  "recheck the file on \(code) independently of the heartbeat")
            await model.signOut()
        }
    }

    static func changedFileDuringRejection() async {
        for removed in [false, true] {
            let server = Fixture(), model = server.model()
            server.row.fileVersion = "first"
            server.row.pageCount = 45
            await model.start()
            await model.open(model.books[0])
            let file = model.document!.file
            model.metadata(author: nil, pages: 75, file: file)
            model.observe(57, file: file)
            server.writeError = "page_count_mismatch"
            server.beforeWrite = {
                if removed { server.row.createdAt += 1 }
                else {
                    model.observe(44, file: file)
                    server.row.fileVersion = "second"
                }
            }
            await model.heartbeat()
            for _ in 0..<100 where model.document != nil { await Task.yield() }
            check(model.document == nil && server.writes.map(\.page) == [57] && server.row.page == 42 &&
                  !model.syncPending && model.syncFailure == nil, "do not retry progress against a replacement PDF")
            await model.signOut()
        }
    }

    static func rotationDuringDownload() async {
        for cloudFirst in [false, true] {
            let server = Fixture()
            var time = Date()
            let model = server.model(pending: true, clock: { time })
            server.failWrites = true
            server.cloudFirst = cloudFirst
            let auth = Vault.saved!.credential
            Vault.saved?.credential = Credential(accessToken: auth.accessToken, refreshToken: auth.refreshToken,
                deviceId: auth.deviceId, expiresAt: Int(time.timeIntervalSince1970 * 1000) + 91_000,
                user: auth.user, plan: auth.plan, resetVersion: auth.resetVersion)
            await model.start()
            server.downloadErrors[.origin(URL(string: server.row.url!)!)] = "source_unavailable"
            server.beforeDownload = {
                time.addTimeInterval(2)
                await model.heartbeat()
            }
            await model.open(model.books[0])
            check(server.rotations.count == 1 && server.downloads.count == 2 &&
                  server.downloads.last?.1 == server.rotations.last?.nextAccessToken &&
                  model.document?.source == .cloud && model.syncPending && server.revoked.isEmpty,
                  "use the rotated credential for \(cloudFirst ? "one cloud retry" : "origin fallback")")
            await model.signOut()
        }
    }
}

extension ModelTests {
    static func revokedDownload() async {
        for newAccount in [false, true] {
            let server = Fixture(), model = server.model(pending: true)
            server.failWrites = true
            await model.start()
            server.downloadErrors[.cloud] = "sign_in_required"
            if newAccount {
                server.beforeDownload = {
                    await Task {
                        await model.signOut()
                        server.loginUser = "other"
                        await model.signIn(email: "other@example.org", password: "good")
                    }.value
                }
            }
            await model.open(model.books[0])
            check(model.document == nil && server.downloads.count == 1 && !model.syncPending,
                  "an invalid credential cannot fall back or retry on a different session")
            if newAccount {
                check(model.user?.id == "other" && Vault.saved?.credential.user.id == "other",
                      "a stale denial cannot log out the replacement account")
            } else {
                check(model.user == nil && Vault.saved == nil, "a genuine revocation locks the app")
            }
            await model.signOut()
        }
    }

    static func rejectedProgress() async {
        for recovery in ["metadata", "turn", "file", "remote"] {
            let server = Fixture(), model = server.model()
            server.row.pageCount = 45
            server.row.fileVersion = "first"
            await model.start()
            await model.open(model.books[0])
            let file = model.document!.file
            model.metadata(author: nil, pages: 75, file: file)
            server.writeError = recovery == "turn" ? "invalid_request" : "page_count_mismatch"
            model.observe(57, file: file)
            await model.heartbeat()
            for _ in 0..<100 where model.syncFailure == nil { await Task.yield() }
            check(model.document?.file == file && model.errorMessage == nil && model.syncFailure?.contains("57") == true
                  && !model.syncPending && model.books.first?.page == 42 && server.row.pageCount == 45,
                  "rejected progress stays distinct from both a pending write and a successful save")
            if recovery == "turn" {
                model.observe(58, file: file)
                await model.heartbeat()
                check(model.document?.file == file && model.syncFailure?.contains("58") == true &&
                      !model.syncPending && server.writes.map(\.page) == [57],
                      "a later page beyond the known cloud limit stays local without another invalid write")
                model.observe(44, file: file)
                model.closeDocument()
                await model.refresh()
                check(server.writes.map(\.page) == [57, 44] && server.row.page == 44 &&
                      !model.syncPending && model.syncFailure == nil, "a valid turn supersedes the local failure")
                await model.signOut()
                continue
            }
            model.closeDocument()
            await model.refresh()
            let restarted = MobileModel()
            await restarted.start()
            check(restarted.syncFailure != nil && server.writes.map(\.page) == [57] && server.row.page == 42,
                  "refresh and restart do not retry an invalid page or erase its warning")
            switch recovery {
            case "metadata": server.row.pageCount = 75
            case "file":
                server.row.fileVersion = "replacement"
                server.row.pageCount = 75
            default:
                server.row.page = 12
                server.row.operationAt = server.writes[0].operationAt
                server.row.revision += 1
            }
            await restarted.refresh()
            await restarted.refresh()
            let target = ["metadata": 57, "file": 42, "remote": 12][recovery]
            check(server.row.page == target && restarted.books.first?.page == target &&
                  !restarted.syncPending && restarted.syncFailure == nil,
                  "resolve failures only against the matching file and latest observation: \(recovery)")
            await restarted.signOut()
        }
    }

    static func temporaryRecoveryBoundaries() async {
        for changed in ["account", "reset", "created", "remote", "logout"] {
            let server = Fixture(), model = server.model(pending: true)
            server.admissionError = "sync_mode_inactive"
            await model.start()
            server.admissionError = nil
            switch changed {
            case "account": server.loginUser = "other"
            case "reset": server.resetVersion += 1
            case "created": server.row.createdAt += 1
            case "remote": server.row.operationAt = 500
            default: await model.signOut()
            }
            if changed == "created" || changed == "remote" {
                await model.retrySavedSession()
            } else {
                await model.signIn(email: "reader@example.org", password: "good")
            }
            if model.user != nil { await model.refresh() }
            check(server.writes.isEmpty && (changed == "account" ? model.user == nil && model.syncPending
                  : model.books.first?.page == 42 && !model.syncPending),
                  "a temporary interruption must still respect \(changed) boundaries")
            await model.signOut()
        }
    }
}
