import SwiftUI
import UIKit

struct ReadingDocument: Identifiable {
    let copy: PDFCopy
    var file: URL { copy.file }
    let book: Book
    let source: Book.Source
    let startedAt: ContinuousClock.Instant
    var id: URL { file }
    var timing: (start: ContinuousClock.Instant, source: String) {
        (startedAt, source == .cloud ? (copy.restoredFrom == nil ? "cloud" : "cache") : "origin")
    }
}

private struct LibraryAccess: Equatable {
    let plan: String
    let syncLocal: Bool
    let storeOnline: Bool?
    let cloudFirst: Bool

    func applying(to book: Book) -> Book {
        var row = book.row
        if book.local ? (plan != "pro" || !syncLocal) : storeOnline == false { row.stored = false }
        return Book(row, plan: plan, syncLocal: syncLocal, cloudFirst: cloudFirst)
    }
}

private extension MobileService {
    func revoke(_ old: SavedSession) async {
        await revoke(old.credential.refreshToken)
        if let rotation = old.rotation { await revoke(rotation.nextRefreshToken) }
    }
}

@MainActor
final class MobileModel: ObservableObject {
    @Published private(set) var user: AccountUser?
    @Published private(set) var books: [Book] = []
    @Published private(set) var initialPreview: [Book] = []
    // Display only. Never grant access, request covers or reconcile writes from disk rows.
    @Published private(set) var startupPreview: [Book]?
    var displayedBooks: [Book] {
        if user != nil { return books }
        return startupPreview ?? initialPreview
    }
    @Published private(set) var previewVersions = [String: UUID]()
    @Published private(set) var plan = ""
    @Published private(set) var busy = false
    @Published private(set) var openingID: String?
    @Published private(set) var downloadedBytes: Int64 = 0
    @Published private(set) var downloadTotal: Int64?
    @Published private(set) var hasSavedSession = false
    @Published private(set) var document: ReadingDocument?
    @Published private(set) var syncPending = false
    @Published private(set) var syncFailure: String?
    @Published var errorMessage: String?
    @Published var accessDenied = false
    @Published private(set) var starting = true
    @Published private(set) var shielded = false
    @Published private(set) var reconnectRequired = false
    private var shelfLeaseValid: Bool { (0..<180).contains(clock().timeIntervalSince(lastVerified)) }

    #if os(iOS)
    private var importingShare = false
    private var publishedShare: ShareAccess?
    #endif
    private var session: SavedSession?
    private var service = MobileService()
    private let pdfCache = PDFCache()
    private var epoch = UUID()
    private var rotation: Task<Credential, Error>?
    private var debounce: Task<Void, Never>?
    private var sender: Task<Void, Never>?
    private var lastVerified = Date.distantPast
    private var lastCatalog = Date.distantPast
    private var foreground = true
    private var started = false
    private var checking = false
    private var access: LibraryAccess?
    private var checkpoint: ShelfCheckpoint?
    private var accessVersion = UUID()
    private var confirmed: [String: Book] = [:]
    private var opening: Task<Void, Never>?
    private var openingSource: Book.Source?
    private var readerPageCount: Int?
    private var downloadID: UUID?
    private var expiry: Task<Void, Never>?
    private var covers = NSCache<NSString, UIImage>()
    private var activeID: String? { session?.credential.deviceId }
    private let clock: () -> Date
    private var now: Int { Int(clock().timeIntervalSince1970 * 1000) }

    init(clock: @escaping () -> Date = Date.init) { self.clock = clock }

    private func updateSyncStatus() {
        syncPending = session?.pending.entries.isEmpty == false
        guard let failure = session?.latestFailure else { syncFailure = nil; return }
        let title = confirmed[failure.change.key].map { "《\($0.title)》" } ?? ""
        let reason = failure.countMismatch ? "文件页数与云端不符" : "云端未接受这次进度"
        syncFailure = "\(title)第 \(failure.change.page) 页未同步。\(reason)，请核对文件后重新翻页。"
    }

    #if DEBUG && targetEnvironment(simulator)
    // A local UI test shelf. No session, credentials, network or saved library.
    private let testingShelf = ProcessInfo.processInfo.arguments.contains("-testShelf")
    #endif

    func start() async {
        guard !started else { return }
        started = true
        #if DEBUG && targetEnvironment(simulator)
        if testingShelf {
            user = AccountUser(id: "sample", name: "Orna", email: "test@example.invalid")
            let row = LibraryRow(key: "sample", title: "示例书籍", source: "local_pdf",
                                 createdAt: 1, revision: 1, page: 7, pageCount: 25, stored: true, cover: false)
            books = [Book(row, plan: "pro", syncLocal: true, cloudFirst: true)]
            starting = false
            return
        }
        #endif
        covers.countLimit = 64
        covers.totalCostLimit = 32 * 1024 * 1024
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("OrnaReading", isDirectory: true)
        try? FileManager.default.removeItem(at: dir)
        await retrySavedSession()
        starting = false
        #if os(iOS)
        await finishPendingShare()
        #endif
    }

    func retrySavedSession() async {
        guard !busy, user == nil else { return }
        if session == nil {
            do {
                session = try Vault.load()
                if session == nil {
                    pdfCache.clear()
                    #if os(iOS)
                    ShareAccess.clear()
                    #endif
                }
                hasSavedSession = session != nil
                updateSyncStatus()
                if session == nil { ShelfSnapshot.clear() }
            } catch {
                // An inaccessible Keychain is not an empty one. Do not let a
                // login overwrite an account or queue we couldn't inspect.
                hasSavedSession = true
                syncPending = true
                errorMessage = "请解锁设备后重试。"
                return
            }
        }
        await refresh()
    }

    func signIn(email: String, password: String) async {
        guard !busy, user == nil, !hasSavedSession || session != nil else { return }
        let interrupted = session
        let generation = epoch
        let client = service
        busy = true
        errorMessage = nil
        accessDenied = false
        do {
            let body = ["client_id": Wire.clientId, "grant_type": "password", "email": email, "password": password,
                        "platform":UIDevice.current.userInterfaceIdiom == .pad ? "ipados" : "ios"]
            let credential: Credential = try await client.call("account/token", body: Wire.encode(body))
            guard generation == epoch else {
                await client.revoke(credential.refreshToken)
                return
            }
            if let interrupted, interrupted.credential.user.id != credential.user.id {
                errorMessage = "如需切换账号，请先退出原账号。"
                busy = false
                await client.revoke(credential.refreshToken)
                return
            }
            let saved = SavedSession(credential: credential, recovering: interrupted)
            do {
                // Replace the credential and its scoped queue in one Keychain
                // operation. A failed attempt never retires the existing login.
                try Vault.store(saved)
            } catch {
                Task { await client.revoke(credential.refreshToken) }
                throw error
            }
            if let interrupted {
                lock()
                Task { await client.revoke(interrupted) }
            }
            session = saved
            hasSavedSession = true
            updateSyncStatus()
            busy = false
            await refresh()
        } catch {
            guard generation == epoch else { return }
            busy = false
            let issue = error as? ServiceError
            accessDenied = interrupted == nil && issue?.error == "cloud_sync_not_entitled"
            errorMessage = issue?.message ?? "请检查网络连接后重试。"
        }
    }

    private func lock(keepingSession: Bool = false) {
        #if os(iOS)
        publishedShare = nil
        ShareAccess.clear()
        #endif
        pdfCache.clear()
        epoch = UUID()
        expiry?.cancel()
        checking = false
        rotation?.cancel()
        rotation = nil
        sender?.cancel()
        sender = nil
        debounce?.cancel()
        debounce = nil
        cancelOpening()
        if let file = document?.file { try? FileManager.default.removeItem(at: file) }
        document = nil
        readerPageCount = nil
        if !keepingSession { session = nil }
        hasSavedSession = session != nil
        service = MobileService()
        covers.removeAllObjects()
        user = nil
        plan = ""
        access = nil
        checkpoint = nil
        ShelfSnapshot.clear()
        previewVersions.removeAll()
        startupPreview = nil
        initialPreview = []
        confirmed = [:]
        updateSyncStatus()
        books = []
        busy = false
        shielded = false
        reconnectRequired = false
        lastVerified = .distantPast
        lastCatalog = .distantPast
    }

    func signOut() async {
        let old: SavedSession?
        let client = service
        do {
            old = try session ?? Vault.load()
            try Vault.clear()
        } catch {
            errorMessage = "请解锁设备后再次退出。"
            return
        }
        lock()
        accessDenied = false
        errorMessage = nil
        if let old { await client.revoke(old) }
    }

    private func fail(_ error: Error, _ generation: UUID, quiet: Bool = false) {
        guard generation == epoch, !(error is CancellationError),
              (error as? URLError)?.code != .cancelled else { return }
        let issue = error as? ServiceError
        if issue?.temporaryRestriction == true {
            // Revoke local access and all outstanding work, but keep the
            // scoped observations and rotation proposal for reconnection.
            lock(keepingSession: true)
        } else if issue?.blocked == true {
            let old = session
            let client = service
            lock()
            do { try Vault.clear() } catch { hasSavedSession = true; syncPending = true }
            if let old { Task { await client.revoke(old) } }
            accessDenied = issue?.error == "cloud_sync_not_entitled"
        } else if quiet && issue?.error != "vault" {
            return
        }
        errorMessage = issue?.message ?? "请检查网络连接后重试。"
    }

    private func credential(_ generation: UUID) async throws -> Credential {
        guard generation == epoch, let saved = session else { throw CancellationError() }
        if let rotation { return try await rotation.value }
        if saved.rotation == nil && saved.credential.expiresAt > now + 90_000 { return saved.credential }
        let task = Task { @MainActor in
            // A replay may return the original, already expired access token.
            // Commit it before proposing exactly one more rotation. All
            // callers await this same task, including the second exchange.
            for _ in 0..<2 {
                guard generation == epoch, let current = session else { throw CancellationError() }
                let proposal = current.rotation ?? Rotation.propose(current.credential)
                session?.rotation = proposal
                try persist()
                let next: Credential = try await service.call("account/refresh", body: Wire.encode([
                    "client_id": Wire.clientId, "refresh_token": proposal.refreshToken,
                    "next_access_token": proposal.nextAccessToken, "next_refresh_token": proposal.nextRefreshToken
                ]))
                guard generation == epoch else { throw CancellationError() }
                guard next.deviceId == saved.credential.deviceId, next.user.id == saved.credential.user.id,
                      next.resetVersion == saved.credential.resetVersion else { throw ServiceError("reading_reset_required") }
                session?.credential = next
                session?.rotation = nil
                try persist()
                if let access, access.plan != next.plan {
                    try updateAccess(.init(plan: next.plan, syncLocal: next.plan == "pro" && access.syncLocal,
                                           storeOnline: access.storeOnline, cloudFirst: access.cloudFirst))
                }
                if next.expiresAt > now + 90_000 { return next }
            }
            throw ServiceError("mobile_unavailable")
        }
        rotation = task
        defer { if generation == epoch { rotation = nil } }
        return try await task.value
    }

    private func persist() throws {
        guard let session else { return }
        updateSyncStatus()
        try Vault.store(session)
    }

    // Rotation invalidates the previous token immediately. A late denial
    // can also come from the transaction's device check on a progress write.
    private func authorized<T>(_ generation: UUID, _ request: (Credential) async throws -> T) async throws -> T {
        for attempt in 0...1 {
            let auth = try await credential(generation)
            try Task.checkCancellation()
            guard generation == epoch else { throw CancellationError() }
            do {
                return try await request(auth)
            } catch let issue as ServiceError where issue.error == "sign_in_required" || issue.error == "record_unavailable" {
                guard generation == epoch, let saved = session else { throw CancellationError() }
                guard saved.credential.accessToken != auth.accessToken || saved.rotation != nil || rotation != nil ||
                      auth.expiresAt <= now else { throw issue }
                guard attempt == 0 else { throw CancellationError() }
            }
        }
        throw CancellationError()
    }

    private func validate(_ page: LibraryPage, _ auth: Credential, _ generation: UUID, _ version: UUID) throws {
        try validateAccess(.init(plan: page.plan, syncLocal: page.syncLocalPdfs,
                                 storeOnline: page.storeOnlinePdfs, cloudFirst: page.onlinePdfPreference == "cloud"),
                           reset: page.resetVersion, auth: auth, generation: generation, version: version)
    }

    // Access may change while a catalog request or download is suspended.
    // Invalidate stale grants immediately, independently of refresh()'s UI gates.
    private func validateAccess(_ incoming: LibraryAccess, reset: Int, auth: Credential,
                                generation: UUID, version: UUID) throws {
        guard generation == epoch, auth.deviceId == activeID else { throw CancellationError() }
        guard reset == auth.resetVersion else { throw ServiceError("reading_reset_required") }
        guard version == accessVersion else { throw CancellationError() }
        try updateAccess(incoming)
        #if os(iOS)
        if session?.credential.accessToken == auth.accessToken {
            let grant = ShareAccess(auth, plan: incoming.plan, syncLocal: incoming.syncLocal)
            if publishedShare != grant {
                grant.publish()
                publishedShare = ShareAccess.load()
            }
        }
        #endif
        renewLease()
    }

    private func updateAccess(_ incoming: LibraryAccess) throws {
        guard ["plus","pro"].contains(incoming.plan) else { throw ServiceError("cloud_sync_not_entitled") }
        guard access != incoming else { return }
        if access != nil {
            startupPreview = nil
            ShelfSnapshot.clear()
        }
        access = incoming
        accessVersion = UUID()
        checkpoint = nil
        previewVersions.removeAll()
        covers.removeAllObjects()
        initialPreview = []
        plan = incoming.plan
        lastCatalog = .distantPast
        guard user != nil else { discardPreview(); return }
        let updated = confirmed.mapValues(incoming.applying)
        if let id = openingID, let source = openingSource, updated[id]?.sources.contains(source) != true {
            cancelOpening()
        }
        if let active = document, updated[active.book.id]?.sources.contains(active.source) != true { closeDocument() }
        try installCatalog(updated)
    }

    // Never reconcile the queue against displayed values. They may already
    // contain a local observation with a newer operation time than the server.
    private func mergingProgress(_ incoming: Book) -> Book {
        var book = access?.applying(to: incoming) ?? incoming
        guard let old = confirmed[book.id], old.createdAt == book.createdAt,
              old.row.revision > book.row.revision else { return book }
        book.row.page = old.row.page
        book.row.revision = old.row.revision
        book.row.operationAt = old.row.operationAt
        return book
    }

    private func installCatalog(_ results: [String: Book]) throws {
        guard var saved = session else { throw CancellationError() }
        let previous = Dictionary(uniqueKeysWithValues: books.map { ($0.id, $0) })
        confirmed = results.mapValues(mergingProgress)
        pdfCache.retain(confirmed, auth: saved.credential)
        saved.reconcile(confirmed)
        session = saved
        books = confirmed.values.map {
            saved.pending.overlay($0).retainingDetails(from: previous[$0.id])
        }.sorted(by: Book.recent)
        try persist()
    }

    private func libraryPage(_ query: ShelfQuery, _ generation: UUID) async throws -> LibraryPage {
        try await authorized(generation) { auth in
            let version = accessVersion
            let page: LibraryPage = try await service.call("library/list", token: auth.accessToken,
                version: auth.resetVersion, body: Wire.encode(query))
            try validate(page, auth, generation, version)
            return page
        }
    }

    private func incremental(_ page: LibraryPage, from base: ShelfCheckpoint,
                             books: [String: Book], _ generation: UUID) async throws -> [String: Book]? {
        guard let lookups = base.lookups(for: page), let removed = page.removedKeys else { return nil }
        let version = accessVersion
        var results = books
        for id in removed { results.removeValue(forKey: id) }
        for book in page.books { results[book.id] = book }
        for (id, revision) in lookups {
            guard let old = results[id] else { return nil }
            if old.row.revision == revision { continue }
            let latest = try await libraryPage(.init(key: id), generation)
            guard version == accessVersion, latest.shelfVersion == page.shelfVersion,
                  latest.shelfScope == page.shelfScope,
                  let book = latest.books.first, book.id == id, book.createdAt == old.createdAt,
                  book.row.revision == revision else { return nil }
            results[id] = book
        }
        return results
    }

    private func fetchCatalog(_ generation: UUID) async throws -> (LibraryPage, [String: Book]) {
        var cached: ShelfSnapshot?
        if user == nil, let auth = session?.credential { cached = await ShelfSnapshot.load(for: auth) }
        guard generation == epoch else { throw CancellationError() }
        if let cached, let saved = session, foreground, saved.rotation == nil,
           saved.credential.expiresAt > now, ["pro", "plus"].contains(saved.credential.plan) {
            startupPreview = cached.books.values.map { saved.pending.overlay($0) }.sorted(by: Book.recent)
        }
        let base = checkpoint ?? cached?.checkpoint
        let version = accessVersion
        var page = try await libraryPage(base?.query ?? .init(after: 0), generation)
        if let base, page.delta != false {
            // Only a matching live grant and complete delta can promote disk rows
            // to the confirmed shelf.
            if cached?.matches(page) ?? (version == accessVersion),
               let results = try await incremental(page, from: base, books: cached?.books ?? confirmed, generation) {
                return (page, results)
            }
            // Legacy servers may return an ordinary page at the old cursor.
            if cached != nil {
                startupPreview = nil
                ShelfSnapshot.clear()
            }
            page = try await libraryPage(.init(after: 0), generation)
        }
        // A complete unversioned shelf can stay visible during pagination,
        // but it can never supply a cursor for an incremental request.
        if cached?.matches(page) != true || page.shelfScope != "library-web" { startupPreview = nil }
        let snapshot = accessVersion
        var first = page
        var cursor = 0
        var results = [String: Book]()
        while true {
            guard snapshot == accessVersion else { throw ServiceError("mobile_unavailable") }
            if page.shelfVersion != first.shelfVersion || page.catalogCursor != first.catalogCursor ||
                page.shelfScope != first.shelfScope {
                first.shelfVersion = nil
                first.catalogCursor = nil
                startupPreview = nil
            }
            for book in page.books { results[book.id] = book }
            if !page.hasMore { return (first, results) }
            guard page.nextCursor > cursor else { throw ServiceError("invalid_cursor") }
            if user == nil && cursor == 0 && foreground {
                // Opening one verified row is safe. Only a complete catalog may reconcile the queue.
                initialPreview = Array(page.books.filter { !$0.isWeb }.sorted(by: Book.recent).prefix(6))
            }
            cursor = page.nextCursor
            page = try await libraryPage(.init(after: cursor), generation)
        }
    }

    private func discardPreview() {
        guard user == nil else { return }
        cancelOpening()
        closeDocument()
        confirmed.removeAll()
        books.removeAll()
        initialPreview = []
    }

    func refresh() async {
        guard session != nil, !busy, openingID == nil, document == nil else { return }
        busy = true
        let generation = epoch
        defer {
            if epoch == generation {
                busy = false
                if user == nil { discardPreview() }
                startupPreview = nil
                initialPreview = []
            }
        }
        do {
            await sender?.value
            let (first, results) = try await fetchCatalog(generation)
            guard generation == epoch, let saved = session else { return }
            if let active = document {
                let row = results[active.book.id]
                if row?.canResume(active.book) != true || row?.sources.contains(active.source) != true ||
                    row?.row.fileVersion != active.book.row.fileVersion || row?.row.url != active.book.row.url {
                    closeDocument()
                }
            }
            try installCatalog(results)
            checkpoint = ShelfCheckpoint(first, books: results)
            if checkpoint == nil && first.shelfVersion != nil { ShelfSnapshot.clear() }
            else if first.delta != true || first.catalogChanges != 0 || first.progressHints?.isEmpty != true {
                ShelfSnapshot.save(first, books: results, for: saved.credential)
            }
            user = saved.credential.user
            lastCatalog = Date()
            shielded = false
            errorMessage = nil
            sendPending()
        } catch { fail(error, generation) }
    }

    private func coverKey(_ book: Book) -> NSString {
        let media = book.hasCover ? "cover/" + (book.row.coverVersion ?? "") : "local/" + (book.row.fileVersion ?? "")
        return "\(activeID ?? "")/\(book.id)/\(book.createdAt)/\(media)" as NSString
    }

    func needsThumbnail(_ book: Book) -> Bool {
        activeID != nil && !book.hasCover && !book.sources.isEmpty && covers.object(forKey: coverKey(book)) == nil
    }

    func thumbnail(_ data: Data, file: URL) {
        guard let document, document.file == file, needsThumbnail(document.book),
              let current = confirmed[document.book.id], current.canResume(document.book),
              current.sources.contains(document.source), coverKey(current) == coverKey(document.book),
              let image = UIImage(data: data) else { return }
        covers.setObject(image, forKey: coverKey(current), cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0))
        previewVersions[current.id] = UUID()
    }

    func readerFailure(_ kind: Book.SourceFailure.Kind, file: URL) {
        guard let document, document.file == file,
              let index = books.firstIndex(where: { $0.canResume(document.book) }) else { return }
        if document.source == .cloud { pdfCache.invalidate(document.book) }
        books[index].sourceFailure = .init(source: document.source, kind: kind)
    }

    private func canShowCover(_ book: Book) -> Bool {
        let current = confirmed[book.id] ?? initialPreview.first(where: { $0.id == book.id })
        guard let current, current.canResume(book), !book.sources.isEmpty else { return false }
        return coverKey(current) == coverKey(book)
    }

    func cover(_ book: Book) async -> UIImage? {
        guard session != nil, canShowCover(book) else { return nil }
        let generation = epoch
        let version = accessVersion
        let key = coverKey(book)
        if let image = covers.object(forKey: key) { return image }
        guard book.hasCover else { return nil }
        do {
            let data = try await authorized(generation) { auth in
                guard accessVersion == version, canShowCover(book) else { throw CancellationError() }
                return try await service.cover(book, auth)
            }
            guard epoch == generation, accessVersion == version, canShowCover(book),
                  !Task.isCancelled, let image = UIImage(data: data) else { return nil }
            covers.setObject(image, forKey: key, cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0))
            return image
        } catch {
            fail(error, generation, quiet: true)
            return nil
        }
    }

    func open(_ book: Book, preferredSource: Book.Source? = nil) async {
        #if DEBUG && targetEnvironment(simulator)
        if testingShelf {
            errorMessage = "打开" + book.title
            return
        }
        #endif
        guard !book.isWeb, !shielded, foreground, openingID == nil, document == nil else { return }
        if user == nil {
            guard busy, initialPreview.contains(where: { $0.canResume(book) }) else { return }
        } else {
            guard !busy, confirmed[book.id]?.createdAt == book.createdAt else { return }
        }
        let startedAt = ContinuousClock.now
        openingID = book.id
        let generation = epoch
        let task = Task {
            await performOpen(book, preferredSource: preferredSource, generation: generation, startedAt: startedAt)
        }
        opening = task
        await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
        if opening == task { clearOpening() }
    }

    func cancelOpening() {
        opening?.cancel()
        clearOpening()
    }

    private func clearOpening() {
        opening = nil
        openingID = nil
        openingSource = nil
        downloadID = nil
        downloadedBytes = 0
        downloadTotal = nil
    }

    private func installBook(_ book: Book, from page: LibraryPage) throws -> Book {
        guard let i = books.firstIndex(where: { $0.id == book.id && $0.createdAt == book.createdAt })
        else { throw ServiceError("record_unavailable") }
        guard let latest = page.books.first(where: { $0.id == book.id && $0.createdAt == book.createdAt }) else {
            pdfCache.invalidate(book)
            books.remove(at: i)
            confirmed.removeValue(forKey: book.id)
            session?.discard(book.id)
            try persist()
            throw ServiceError("record_unavailable")
        }
        let accepted = mergingProgress(latest)
        pdfCache.invalidate(accepted, auth: session?.credential)
        confirmed[book.id] = accepted
        session?.reconsiderFailure(for: accepted)
        if accepted.sources.isEmpty || session?.pending.entries[book.id]?.createdAt != accepted.createdAt {
            session?.pending.discard(book.id)
        } else if let p = accepted.page {
            session?.pending.merge(book.id, remote: .init(page: p, revision: accepted.row.revision, operationAt: accepted.operationAt))
        }
        let current = (session?.pending.overlay(accepted) ?? accepted).retainingDetails(from: books[i])
        books[i] = current
        try persist()
        return current
    }

    private func performOpen(_ book: Book, preferredSource: Book.Source?, generation: UUID,
                             startedAt: ContinuousClock.Instant) async {
        do {
            // A pending write or rejection for this book can affect its opening
            // position. Other books need not delay the live access check.
            if session?.pending.entries[book.id] != nil || session?.hasFailure(for: book.id) == true {
                await sender?.value
            }
            try Task.checkCancellation()
            let page = try await libraryPage(.init(key: book.id), generation)
            try Task.checkCancellation()
            guard generation == epoch else { return }
            if user == nil {
                // Seed only the tapped row after live admission. No other
                // pending observation may be discarded by a partial shelf.
                guard busy, foreground, initialPreview.contains(where: { $0.canResume(book) }),
                      let latest = page.books.first(where: { $0.canResume(book) }) else {
                    throw ServiceError("record_unavailable")
                }
                books = [latest]
                confirmed = [latest.id: latest]
            }
            let current = try installBook(book, from: page)
            guard !current.sources.isEmpty else { errorMessage = current.unavailableReason; return }
            // A deliberate retry must never fall back to the copy that failed
            // to parse, nor use a URL that is no longer authorized.
            let sources = current.sources.filter { preferredSource == nil || preferredSource == $0 }
            guard !sources.isEmpty else { throw ServiceError("record_unavailable") }
            for source in sources {
                try Task.checkCancellation()
                guard foreground, !shielded, generation == epoch, confirmed[book.id]?.sources.contains(source) == true
                else { return }
                let id = UUID()
                downloadID = id
                openingSource = source
                downloadedBytes = 0
                downloadTotal = nil
                do {
                    let copy = try await authorized(generation) { auth in
                        guard downloadID == id, confirmed[book.id]?.sources.contains(source) == true else {
                            throw CancellationError()
                        }
                        let cached = source == .cloud ? pdfCache.candidate(current, auth) : nil
                        return try await service.pdf(source, book: current, session: auth, cached: cached) { [weak self] count, total in
                            Task { @MainActor [weak self] in
                                guard let self, self.downloadID == id, count >= self.downloadedBytes else { return }
                                self.downloadedBytes = count
                                self.downloadTotal = total
                            }
                        }
                    }
                    // Access and the acknowledged page may both have changed
                    // during the transfer. Never publish the pre-download copy.
                    guard generation == epoch, downloadID == id, foreground, !shielded, !Task.isCancelled,
                          let index = books.firstIndex(where: { $0.canResume(current) && $0.sources.contains(source) }),
                          books[index].row.url == current.row.url,
                          books[index].row.fileVersion == current.row.fileVersion else {
                        try? FileManager.default.removeItem(at: copy.file)
                        return
                    }
                    books[index].sourceFailure = nil
                    document = ReadingDocument(copy: copy, book: books[index], source: source, startedAt: startedAt)
                    return
                } catch let error as ServiceError where error.blocked || error.error == "record_unavailable" {
                    if generation == epoch { pdfCache.invalidate(book) }
                    throw error
                } catch is CancellationError {
                    return
                } catch {
                    guard generation == epoch, downloadID == id, !Task.isCancelled,
                          let index = books.firstIndex(where: { $0.canResume(current) }) else { return }
                    if source == .cloud { pdfCache.invalidate(book) }
                    if source == sources.last {
                        let failure = Book.SourceFailure(source: source, error: error)
                        books[index].sourceFailure = failure
                        errorMessage = failure.detail
                    }
                }
            }
        } catch {
            if !Task.isCancelled || (error as? ServiceError)?.blocked == true { fail(error, generation) }
        }
    }

    func metadata(author: String?, pages: Int, file: URL) {
        guard let document, file == document.file, (1...20_000).contains(pages),
              let i = books.firstIndex(where: { $0.id == document.book.id && $0.createdAt == document.book.createdAt }) else { return }
        if readerPageCount == nil, document.source == .cloud, let auth = session?.credential {
            pdfCache.keep(document.copy, book: document.book, auth: auth)
        }
        books[i].author = author
        books[i].row.pageCount = pages
        readerPageCount = pages
    }

    func chapter(_ title: String, page: Int, file: URL) {
        guard let document, file == document.file,
              let i = books.firstIndex(where: { $0.id == document.book.id && $0.createdAt == document.book.createdAt }),
              (books[i].page ?? 1) == page else { return }
        books[i].chapter = title
    }

    func observe(_ page: Int, file: URL) {
        guard foreground, !shielded, let document, document.file == file,
              let accepted = confirmed[document.book.id],
              let index = books.firstIndex(where: {
                  $0.id == document.book.id && $0.createdAt == document.book.createdAt
              }), var saved = session else { return }
        var book = books[index]
        if let readerPageCount { book.row.pageCount = readerPageCount }
        guard saved.capture(book, page: page, at: now, confirmed: accepted) else { return }
        session = saved
        if saved.pending.entries[book.id] != nil { books[index] = saved.pending.overlay(book) }
        do { try persist() } catch { fail(error, epoch); return }
        guard debounce == nil else { return }
        debounce = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(480)) } catch { return }
            self?.debounce = nil
            self?.sendPending()
        }
    }

    func closeDocument() {
        guard let file = document?.file else { return }
        document = nil
        readerPageCount = nil
        try? FileManager.default.removeItem(at: file)
        books.sort(by: Book.recent)
        sendPending()
    }

    private func rejectedPage(_ change: Change, code: String, generation: UUID) async throws {
        guard let book = confirmed[change.key], book.createdAt == change.createdAt,
              let index = books.firstIndex(where: { $0.id == change.key }) else { return }
        // Move just this observation out of the send queue before suspending.
        // A later page turn can supersede it even during the metadata lookup.
        if session?.pending.entries[change.key]?.mutationId == change.mutationId {
            let mismatch = code == "page_count_mismatch" || book.pageCount.map { change.page > $0 } == true
            session?.reject(change, book: book, countMismatch: mismatch)
            books[index] = book.retainingDetails(from: books[index])
            try persist()
        }
        let page = try await libraryPage(.init(key: book.id), generation)
        guard generation == epoch else { return }
        let latest = page.books.first { $0.canResume(book) }
        if latest == nil || latest?.row.fileVersion != book.row.fileVersion {
            // A fresh identity check (not the stale error) invalidates turns
            // made on a PDF that was removed or replaced during the write.
            session?.discard(book.id)
            if document?.book.id == book.id { closeDocument() }
        }
        _ = try installBook(book, from: page)
    }

    private func sendPending() {
        guard user != nil, sender == nil, session?.pending.entries.isEmpty == false else { return }
        let generation = epoch
        sender = Task {
            defer { if generation == epoch { sender = nil } }
            // An acknowledgment can arrive after another page turn. Rebase only
            // the latest observation and retry a conflict once per pass.
            var attempts = [String: Int]()
            while generation == epoch, !Task.isCancelled,
                  let change = session?.pending.entries.values.first(where: { attempts[$0.key, default: 0] < 2 }) {
                attempts[change.key, default: 0] += 1
                do {
                    let response: ProgressResult = try await authorized(generation) { auth in
                        guard session?.pending.entries[change.key]?.mutationId == change.mutationId else {
                            throw CancellationError()
                        }
                        return try await service.sendPage(change, progressKey: confirmed[change.key]?.row.progressKey, auth: auth)
                    }
                    guard generation == epoch, let remote = response.record,
                          ["applied", "conflict"].contains(response.status),
                          let i = books.firstIndex(where: { $0.id == change.key && $0.createdAt == change.createdAt }),
                          remote.revision >= books[i].row.revision, var saved = session else { return }
                    saved.pending.merge(change.key, remote: remote)
                    session = saved
                    guard var updated = confirmed[change.key] else { return }
                    updated.row.page = remote.page
                    updated.row.revision = remote.revision
                    updated.row.operationAt = remote.operationAt
                    confirmed[change.key] = updated
                    books[i] = saved.pending.overlay(updated).retainingDetails(from: books[i])
                    try persist()
                } catch {
                    guard generation == epoch else { return }
                    let issue = error as? ServiceError
                    let superseded = session?.pending.entries[change.key]?.mutationId != change.mutationId
                    if superseded { attempts[change.key] = 0 }
                    if let code = issue?.error, code == "invalid_request" || code == "page_count_mismatch" {
                        do { try await rejectedPage(change, code: code, generation: generation) }
                        catch { fail(error, generation, quiet: true); return }
                        continue
                    }
                    // Admission errors still apply to the whole session.
                    if superseded && issue?.blocked != true { continue }
                    if let code = issue?.error, ["record_unavailable", "pdf_storage_inactive", "pdf_storage_not_entitled",
                                                "pdf_missing"].contains(code) {
                        guard let book = confirmed[change.key], book.createdAt == change.createdAt else { continue }
                        pdfCache.invalidate(book)
                        session?.discard(change.key)
                        if document?.book.id == change.key { closeDocument() }
                        if code == "record_unavailable" {
                            confirmed.removeValue(forKey: change.key)
                            books.removeAll { $0.id == change.key }
                        }
                        do { try persist() } catch { fail(error, generation); return }
                        lastCatalog = .distantPast
                        errorMessage = (error as? ServiceError)?.message
                        continue
                    }
                    fail(error, generation, quiet: true)
                    return
                }
            }
        }
    }

    private func renewLease() {
        lastVerified = clock()
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(180)) } catch { return }
            guard let self else { return }
            if user != nil {
                shielded = true
                reconnectRequired = foreground && !checking
            } else {
                startupPreview = nil
                discardPreview()
            }
        }
    }

    func suspend() {
        foreground = false
        startupPreview = nil
        discardPreview()
        initialPreview = []
        reconnectRequired = false
        shielded = user != nil
        sendPending()
    }

    func resume() async {
        foreground = true
        // Reuse a live shelf lease while the heartbeat runs. An open document
        // still needs its own record checked before it can reappear.
        if user != nil, document == nil, shelfLeaseValid {
            shielded = false
        }
        await heartbeat()
        #if os(iOS)
        await finishPendingShare()
        #endif
    }

    #if os(iOS)
    /// A refresh token never leaves the app. Finish a deferred share only after
    /// the original owner and reset generation have passed a live admission.
    func finishPendingShare() async {
        guard !importingShare, foreground, !shielded, user != nil, let auth = session?.credential,
              let inbox = ShareAccess.inbox,
              let entry = try? inbox.next(for: ShareOwner(auth)) else { return }
        let generation = epoch
        importingShare = true
        defer { importingShare = false }
        do {
            let _: ShareReceipt = try await authorized(generation) { current in
                guard ShareOwner(current) == entry.owner, foreground, !shielded else { throw CancellationError() }
                return try await service.share(entry.item, file: inbox.file(for: entry),
                                               user: current.user.id, token: current.accessToken, reset: current.resetVersion)
            }
            guard generation == epoch else { return }
            inbox.remove(entry)
            await refresh()
        } catch is CancellationError {
            return
        } catch {
            guard generation == epoch else { return }
            if let issue = error as? ServiceError {
                if issue.blocked { fail(issue, generation); return }
                if !["mobile_unavailable", "pdf_storage_unavailable", "rate_limited", "not_found"].contains(issue.error) {
                    inbox.remove(entry)
                    errorMessage = issue.shareMessage
                    return
                }
            }
            errorMessage = "分享尚未同步。请检查网络，再下拉刷新书架。"
        }
    }
    #endif

    func heartbeat() async {
        #if DEBUG && targetEnvironment(simulator)
        if testingShelf { shielded = false; return }
        #endif
        guard foreground, !checking else { return }
        if user == nil {
            if !starting && hasSavedSession { await retrySavedSession() }
            return
        }
        checking = true
        let generation = epoch
        defer {
            if generation == epoch {
                checking = false
                reconnectRequired = foreground && shielded
            }
        }
        do {
            if let active = document {
                let page = try await libraryPage(.init(key: active.book.id), generation)
                guard generation == epoch else { return }
                if document?.file == active.file {
                    let latest = page.books.first { $0.canResume(active.book) }
                    if latest == nil {
                        session?.discard(active.book.id)
                        try persist()
                    }
                    if latest?.sources.contains(active.source) != true ||
                        latest?.row.fileVersion != active.book.row.fileVersion {
                        pdfCache.invalidate(active.book)
                        closeDocument()
                        await refresh()
                        return
                    }
                    if session?.hasFailure(for: active.book.id) == true {
                        _ = try installBook(active.book, from: page)
                    }
                }
            } else {
                let (auth, version, grant) = try await authorized(generation) { auth in
                    let version = accessVersion
                    let grant: Admission = try await service.call("account/heartbeat", token: auth.accessToken,
                        version: auth.resetVersion, body: Wire.encode(["view": "shelf"]))
                    return (auth, version, grant)
                }
                let changed = LibraryAccess(plan: grant.plan, syncLocal: grant.syncLocalPdfs,
                                            storeOnline: grant.storeOnlinePdfs ?? access?.storeOnline,
                                            cloudFirst: grant.onlinePdfPreference.map { $0 == "cloud" } ?? access?.cloudFirst ?? false)
                try validateAccess(changed, reset: grant.resetVersion, auth: auth, generation: generation, version: version)
                let changedShelf = grant.shelfScope != checkpoint?.scope ||
                    (grant.shelfVersion.map { $0 != checkpoint?.version } ?? (Date().timeIntervalSince(lastCatalog) >= 300))
                if changedShelf {
                    shielded = false
                    await refresh()
                    return
                }
            }
            shielded = false
            sendPending()
        } catch {
            fail(error, generation, quiet: true)
            guard generation == epoch else { return }
            shielded = !shelfLeaseValid
        }
    }
}
