import Foundation

@MainActor final class Fixture {
    var plan = "pro", syncLocal = true, storeOnline = true
    var offline = false, failWrites = false, expireAll = false
    var loginError: String?, rotationError: String?, loginUser = "reader"
    var actions: [AccessAction] = []
    var mode: AdmissionMode = .waitlist
    var offer: SyncOffer?
    var registrationError: String?
    var verificationSent = 0
    var onApplication: (() async -> Void)?
    var row = LibraryRow(key: "book", title: "Book", source: "online_pdf",
                         url: "https://example.org/book.pdf", createdAt: 1, revision: 1,
                         page: 42, pageCount: 200, operationAt: 100, stored: true, cover: false)
    var revoked = [String](), rotations = [Rotation](), writes = [Change]()
    var fetchedDuringRotation = false
    var afterSnapshot: (() async -> Void)?, duringDownload: (() async -> Void)?
    var lastFile: URL?
    var ranges: PDFRanges?
    var paths = [String]()
    var pages = [String: LibraryPage]()
    var shelfVersion: Int?
    var shelfDelay = 0
    var shelfScope: String?
    var downloadErrors = [Book.Source: String]()
    var coverReads = 0
    var duringCover: (() async -> Void)?
    var annotationReads = 0
    var annotationErrors: [Error] = []
    var annotationData = Data()
    var duringAnnotationRead: (() async -> Void)?
    var activityRequests: [ReadingOutbox.Batch] = []
    var readingMarks: [ReadingOutbox.Mark] = []
    var markErrors: [String: String] = [:]
    var activityReceipts = Set<String>()
    var days: [String: Int] = [:]
    var dropActivityReply = false
    var admissionError: String?, writeError: String?
    var beforeWrite: (() async -> Void)?, beforeDownload: (() async -> Void)?
    var downloads = [(Book.Source, String)]()
    var probes = 0
    var cloudFirst = true
    var resetVersion = 1

    func token(_ access: String, _ refresh: String, user: String = "reader") -> Credential {
        Credential(accessToken: access, refreshToken: refresh, deviceId: "device",
                   expiresAt: (expireAll || access == "expired") ? 10 : 9_000_000_000_000,
                   user: .init(id: user, name: "R", email: "reader@example.org"), plan: plan, resetVersion: resetVersion)
    }
    func saved(pending: Bool = false) -> SavedSession {
        var value = SavedSession(credential: token("initial", "initialRefresh"))
        if pending {
            value.pending.capture(Book(row, plan: plan, syncLocal: syncLocal, cloudFirst: true), page: 57, at: 500)
        }
        return value
    }
    func model(pending: Bool = false, clock: @escaping () -> Date = Date.init) -> MobileModel {
        MobileService.fixture = self
        Vault.saved = saved(pending: pending)
        return MobileModel(clock: clock)
    }
}

@MainActor final class MobileService {
    static var fixture = Fixture()
    let server = MobileService.fixture

    func admissionMode() async throws -> AdmissionMode { server.mode }
    func apply(email: String, proof: String) async throws {
        if let hook = server.onApplication { await hook() }
        if let error = server.registrationError { throw ServiceError(error) }
    }
    func register(name: String, email: String, password: String, proof: String) async throws {
        if let error = server.registrationError { throw ServiceError(error) }
        server.verificationSent += 1
    }
    func resend(email: String) async throws { server.verificationSent += 1 }
    func login(email: String, password: String, platform: String, action: AccessAction) async throws -> Credential {
        server.actions.append(action)
        if let code = server.loginError { throw ServiceError(code, syncOffer: server.offer) }
        return server.token("new", "newRefresh", user: server.loginUser)
    }

    func call<T: Decodable>(_ path: String, token: String? = nil, version: Int? = nil,
                            created: Int? = nil, body: Data? = nil) async throws -> T {
        if path == "reading-activity/sync" {
            if server.offline { throw URLError(.timedOut) }
            let batch = try Wire.decode(ReadingOutbox.Batch.self, body!)
            server.activityRequests.append(batch)
            if let id = batch.mutationId {
                precondition(batch.resetVersion == 7 && version == server.resetVersion)
                if server.activityReceipts.insert(id).inserted {
                    for delta in batch.deltas ?? [] { server.days[delta.date, default: 0] += delta.seconds }
                }
                if server.dropActivityReply {
                    server.dropActivityReply = false
                    throw URLError(.timedOut)
                }
            }
            let rows = server.days.map { ReadingActivity.Summary(period: $0.key, readSeconds: $0.value, activeDays: 1) }
            return ActivityResponse(resetVersion: 7, summaries: rows, ack: batch.mutationId) as! T
        }
        if path == "library/push" {
            if server.offline { throw URLError(.timedOut) }
            let changes = try Wire.decode([String: [ReadingOutbox.Mark]].self, body!)
            let mark = changes["changes"]!.first!
            if let error = server.markErrors[mark.key] { throw ServiceError(error) }
            guard mark.key == server.row.key, created == server.row.createdAt else {
                throw ServiceError("record_unavailable")
            }
            precondition(version == server.resetVersion)
            server.readingMarks.append(mark)
            server.row.lastReadAt = max(mark.lastReadAt, server.row.lastReadAt ?? 0)
            if let first = mark.readingStartedAt, (server.row.readingStatus ?? .unread) == .unread,
               first > (server.row.readingStatusAt ?? 0) {
                precondition(first >= server.row.createdAt && first <= mark.lastReadAt)
                server.row.readingStatus = .reading
                server.row.readingStatusAt = first
            }
            let result = ReadingReceipt.Result(key: mark.key, status: "applied", lastReadAt: server.row.lastReadAt,
                                               readingStatusAt: server.row.readingStatusAt,
                                               readingStatus: server.row.readingStatus ?? .unread)
            return ReadingReceipt(results: [result]) as! T
        }
        let fixturePath: String
        if path == "library/list" {
            let query = try JSONSerialization.jsonObject(with: body!) as! [String: Any]
            precondition(query["view"] as? String == "shelf")
            if let key = query["key"] as? String {
                fixturePath = "library?key=\(key)"
            } else {
                var label = "library?after=\(query["after"] as! Int)"
                if let since = query["since"] as? Int { label += "&since=\(since)" }
                if let scope = query["scope"] as? String { label += "&scope=\(scope)" }
                fixturePath = label
            }
        } else { fixturePath = path }
        server.paths.append(fixturePath)
        if server.offline { throw URLError(.timedOut) }
        if token == "expired" { throw ServiceError("sign_in_required") }
        switch path {
        case "account/refresh":
            if let code = server.rotationError { throw ServiceError(code) }
            let proposal = try Wire.decode(Rotation.self, body!)
            precondition(Vault.saved?.rotation?.nextRefreshToken == proposal.nextRefreshToken)
            precondition(Vault.saved?.credential.refreshToken == proposal.refreshToken)
            server.rotations.append(proposal)
            return server.token(proposal.nextAccessToken, proposal.nextRefreshToken) as! T
        case "account/heartbeat":
            if let code = server.admissionError { throw ServiceError(code) }
            var grant = try Wire.decode(Admission.self, Data("""
            {"plan":"\(server.plan)","reset_version":1,"sync_local_pdfs":\(server.syncLocal),
             "online_pdf_preference":"cloud","store_online_pdfs":\(server.storeOnline)}
            """.utf8))
            grant.shelfVersion = server.shelfVersion
            grant.shelfScope = server.shelfScope
            return grant as! T
        default:
            precondition(path == "library/list")
            if server.shelfDelay > 0 { try await Task.sleep(for: .milliseconds(server.shelfDelay)) }
            if let code = server.admissionError { throw ServiceError(code) }
            server.fetchedDuringRotation = server.expireAll
            let snapshot = server.pages[fixturePath] ?? LibraryPage(
                storeOnlinePdfs: server.storeOnline, records: [server.row], nextCursor: 1, hasMore: false,
                plan: server.plan, onlinePdfPreference: server.cloudFirst ? "cloud" : "source",
                syncLocalPdfs: server.syncLocal, resetVersion: server.resetVersion
            )
            let callback = server.afterSnapshot
            server.afterSnapshot = nil
            await callback?()
            return snapshot as! T
        }
    }

    func sendPage(_ change: Change, progressKey: String?, auth: Credential) async throws -> ProgressResult {
        server.paths.append("progress/push")
        if server.offline { throw URLError(.timedOut) }
        if auth.accessToken == "expired" { throw ServiceError("sign_in_required") }
        server.writes.append(change)
        let callback = server.beforeWrite
        server.beforeWrite = nil
        await callback?()
        if let code = server.writeError {
            server.writeError = nil
            throw ServiceError(code)
        }
        if server.failWrites { throw URLError(.timedOut) }
        server.row.page = change.page
        server.row.operationAt = change.operationAt
        server.row.revision += 1
        return ProgressResult(status: "applied", record: Position(page: change.page, revision: server.row.revision,
                                                                  operationAt: change.operationAt))
    }
    func revoke(_ refresh: String) async { server.revoked.append(refresh) }
    func annotations(_ book: Book, _ session: Credential) async throws -> Data {
        precondition(book.id == server.row.key && book.createdAt == server.row.createdAt)
        precondition(session.user.id == "reader" && session.resetVersion == server.resetVersion)
        server.annotationReads += 1
        let callback = server.duringAnnotationRead
        server.duringAnnotationRead = nil
        await callback?()
        if !server.annotationErrors.isEmpty { throw server.annotationErrors.removeFirst() }
        return server.annotationData
    }

    func cover(_ book: Book, _ session: Credential) async throws -> Data {
        server.coverReads += 1
        let callback = server.duringCover
        server.duringCover = nil
        await callback?()
        return Data("fixture".utf8)
    }
    func pdf(_ source: Book.Source, book: Book, session: Credential, cached: PDFCandidate?,
             progress: @escaping @Sendable (Int64, Int64?) -> Void = { _, _ in }) async throws -> PDFCopy {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        if let cached {
            precondition(source == .cloud)
            server.probes += 1
            if server.downloadErrors[source] == nil, let copy = cached.restore(to: file) { return copy }
        }
        server.downloads.append((source, session.accessToken))
        let before = server.beforeDownload
        server.beforeDownload = nil
        await before?()
        if source == .cloud && session.accessToken != Vault.saved?.credential.accessToken {
            throw ServiceError("sign_in_required")
        }
        if let error = server.downloadErrors[source] { throw ServiceError(error) }
        progress(5, 10)
        await Task.yield()
        let callback = server.duringDownload
        server.duringDownload = nil
        await callback?()
        // Deliberately return a file even if cancellation raced with completion.
        try Data("fixture".utf8).write(to: file)
        server.lastFile = file
        return PDFCopy(file: file, checksum: source == .cloud && book.row.fileVersion != nil ? PDFCopy.checksum(of: file) : nil,
                       ranges: server.ranges)
    }
}
