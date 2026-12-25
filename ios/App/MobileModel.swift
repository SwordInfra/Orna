import SwiftUI
import UIKit

struct ReadingDocument: Identifiable {
    let file: URL
    let book: Book
    let source: Book.Source
    var id: URL { file }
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
    @Published private(set) var previewVersions = [String: UUID]()
    @Published private(set) var plan = ""
    @Published private(set) var busy = false
    @Published private(set) var openingID: String?
    @Published private(set) var downloadedBytes: Int64 = 0
    @Published private(set) var downloadTotal: Int64?
    @Published private(set) var hasSavedSession = false
    @Published private(set) var document: ReadingDocument?
    @Published private(set) var syncPending = false
    @Published var errorMessage: String?
    @Published var accessDenied = false
    @Published private(set) var starting = true
    @Published private(set) var shielded = false

    private var session: SavedSession?
    private var service = MobileService()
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
    private var downloadID: UUID?
    private var expiry: Task<Void, Never>?
    private var covers = NSCache<NSString, UIImage>()
    private var activeID: String? { session?.credential.deviceId }
    private var now: Int { Int(Date().timeIntervalSince1970 * 1000) }

    func start() async {
        guard !started else { return }
        started = true
        covers.countLimit = 64
        covers.totalCostLimit = 32 * 1024 * 1024
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("OrnaReading", isDirectory: true)
        try? FileManager.default.removeItem(at: dir)
        await retrySavedSession()
        starting = false
    }

    func retrySavedSession() async {
        guard !busy, user == nil else { return }
        if session == nil {
            do {
                session = try Vault.load()
                hasSavedSession = session != nil
                syncPending = session?.pending.entries.isEmpty == false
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
            let body = ["email":email, "password":password,
                        "platform":UIDevice.current.userInterfaceIdiom == .pad ? "ipados" : "ios"]
            let credential: Credential = try await client.call("session", body: Wire.encode(body))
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
            syncPending = !saved.pending.entries.isEmpty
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

    private func lock() {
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
        session = nil
        hasSavedSession = false
        service = MobileService()
        covers.removeAllObjects()
        syncPending = false
        user = nil
        plan = ""
        access = nil
        checkpoint = nil
        previewVersions.removeAll()
        initialPreview = []
        confirmed = [:]
        books = []
        busy = false
        shielded = false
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
        if issue?.blocked == true {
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
                let next: Credential = try await service.call("refresh", body: Wire.encode(proposal))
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
        syncPending = !session.pending.entries.isEmpty
        try Vault.store(session)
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
        renewLease()
    }

    private func updateAccess(_ incoming: LibraryAccess) throws {
        guard ["plus","pro"].contains(incoming.plan) else { throw ServiceError("cloud_sync_not_entitled") }
        guard access != incoming else { return }
        access = incoming
        accessVersion = UUID()
        checkpoint = nil
        previewVersions.removeAll()
        covers.removeAllObjects()
        initialPreview = []
        plan = incoming.plan
        lastCatalog = .distantPast
        guard user != nil else { return }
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
        saved.pending.reconcile(Array(confirmed.values))
        session = saved
        books = confirmed.values.map {
            saved.pending.overlay($0).retainingDetails(from: previous[$0.id])
        }.sorted(by: Book.recent)
        try persist()
    }

    private func libraryPage(_ path: String, _ generation: UUID) async throws -> LibraryPage {
        let auth = try await credential(generation)
        let version = accessVersion
        let page: LibraryPage = try await service.call(path, token: auth.accessToken)
        try validate(page, auth, generation, version)
        return page
    }

    private func incremental(_ page: LibraryPage, from base: ShelfCheckpoint,
                             _ generation: UUID) async throws -> [String: Book]? {
        guard let lookups = base.lookups(for: page), let removed = page.removedKeys else { return nil }
        let version = accessVersion
        var results = confirmed
        for id in removed { results.removeValue(forKey: id) }
        for book in page.books { results[book.id] = book }
        for (id, revision) in lookups {
            guard let old = results[id] else { return nil }
            if old.row.revision == revision { continue }
            let latest = try await libraryPage("library?key=\(id)", generation)
            guard version == accessVersion, latest.shelfVersion == page.shelfVersion,
                  let book = latest.books.first, book.id == id, book.createdAt == old.createdAt,
                  book.row.revision == revision else { return nil }
            results[id] = book
        }
        return results
    }

    private func fetchCatalog(_ generation: UUID) async throws -> (LibraryPage, [String: Book]) {
        let base = checkpoint
        let version = accessVersion
        var page = try await libraryPage(base?.query ?? "library?after=0", generation)
        if let base, page.delta != false {
            // A legacy server ignores since and returns an ordinary page
            // starting at the old cursor. Never treat that as a full shelf.
            if version == accessVersion, let results = try await incremental(page, from: base, generation) {
                return (page, results)
            }
            page = try await libraryPage("library?after=0", generation)
        }
        let snapshot = accessVersion
        let first = page
        var cursor = 0
        var results = [String: Book]()
        while true {
            guard snapshot == accessVersion else { throw ServiceError("mobile_unavailable") }
            for book in page.books { results[book.id] = book }
            if !page.hasMore { return (first, results) }
            guard page.nextCursor > cursor else { throw ServiceError("invalid_cursor") }
            if user == nil && cursor == 0 && foreground {
                // A read-only preview can render immediately. Reconciliation
                // and writes must wait until all pages arrive.
                initialPreview = Array(page.books.sorted(by: Book.recent).prefix(6))
            }
            cursor = page.nextCursor
            page = try await libraryPage("library?after=\(cursor)", generation)
        }
    }

    func refresh() async {
        guard session != nil, !busy, openingID == nil, document == nil else { return }
        busy = true
        let generation = epoch
        defer {
            if epoch == generation {
                busy = false
                initialPreview = []
            }
        }
        do {
            await sender?.value
            let (first, results) = try await fetchCatalog(generation)
            guard generation == epoch, let saved = session else { return }
            try installCatalog(results)
            checkpoint = ShelfCheckpoint(first, books: results)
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
        books[index].sourceFailure = .init(source: document.source, kind: kind)
    }

    private func canShowCover(_ book: Book) -> Bool {
        let current = confirmed[book.id] ?? initialPreview.first(where: { $0.id == book.id })
        guard let current, current.canResume(book), !book.sources.isEmpty else { return false }
        return coverKey(current) == coverKey(book)
    }

    func cover(_ book: Book) async -> UIImage? {
        guard let auth = session?.credential, canShowCover(book) else { return nil }
        let generation = epoch
        let version = accessVersion
        let key = coverKey(book)
        if let image = covers.object(forKey: key) { return image }
        guard book.hasCover else { return nil }
        do {
            let token = try await credential(generation)
            let data = try await service.cover(book, token)
            guard epoch == generation, accessVersion == version, canShowCover(book),
                  !Task.isCancelled, let image = UIImage(data: data) else { return nil }
            covers.setObject(image, forKey: key, cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0))
            return image
        } catch {
            if session?.credential.accessToken == auth.accessToken { fail(error, generation, quiet: true) }
            return nil
        }
    }

    func open(_ book: Book) async {
        guard user != nil, !busy, !shielded, foreground, openingID == nil, document == nil,
              confirmed[book.id]?.createdAt == book.createdAt else { return }
        openingID = book.id
        let generation = epoch
        let task = Task { await performOpen(book, generation: generation) }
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

    private func performOpen(_ book: Book, generation: UUID) async {
        do {
            await sender?.value
            try Task.checkCancellation()
            let auth = try await credential(generation)
            let version = accessVersion
            let page: LibraryPage = try await service.call("library?key=\(book.id)", token: auth.accessToken)
            try Task.checkCancellation()
            try validate(page, auth, generation, version)
            guard let i = books.firstIndex(where: { $0.id == book.id && $0.createdAt == book.createdAt })
            else { throw ServiceError("record_unavailable") }
            guard let latest = page.books.first(where: { $0.id == book.id && $0.createdAt == book.createdAt }) else {
                books.remove(at: i)
                confirmed.removeValue(forKey: book.id)
                session?.pending.discard(book.id)
                try persist()
                throw ServiceError("record_unavailable")
            }
            let accepted = mergingProgress(latest)
            confirmed[book.id] = accepted
            if accepted.sources.isEmpty || session?.pending.entries[book.id]?.createdAt != accepted.createdAt {
                session?.pending.discard(book.id)
            } else if let p = accepted.page {
                session?.pending.merge(book.id, remote: .init(page: p, revision: accepted.row.revision, operationAt: accepted.operationAt))
            }
            let current = (session?.pending.overlay(accepted) ?? accepted).retainingDetails(from: books[i])
            books[i] = current
            try persist()
            guard !current.sources.isEmpty else { errorMessage = current.unavailableReason; return }
            for source in current.sources {
                try Task.checkCancellation()
                guard foreground, !shielded, generation == epoch, confirmed[book.id]?.sources.contains(source) == true
                else { return }
                let id = UUID()
                downloadID = id
                openingSource = source
                downloadedBytes = 0
                downloadTotal = nil
                do {
                    let file = try await service.pdf(source, book: current, session: auth) { [weak self] count, total in
                        Task { @MainActor [weak self] in
                            guard let self, self.downloadID == id, count >= self.downloadedBytes else { return }
                            self.downloadedBytes = count
                            self.downloadTotal = total
                        }
                    }
                    // Access and the acknowledged page may both have changed
                    // during the transfer. Never publish the pre-download copy.
                    guard generation == epoch, downloadID == id, foreground, !shielded, !Task.isCancelled,
                          let index = books.firstIndex(where: { $0.canResume(current) && $0.sources.contains(source) }),
                          books[index].row.fileVersion == current.row.fileVersion else {
                        try? FileManager.default.removeItem(at: file)
                        return
                    }
                    books[index].sourceFailure = nil
                    document = ReadingDocument(file: file, book: books[index], source: source)
                    return
                } catch let error as ServiceError where error.blocked || error.error == "record_unavailable" {
                    throw error
                } catch {
                    guard generation == epoch, downloadID == id, !Task.isCancelled,
                          let index = books.firstIndex(where: { $0.canResume(current) }) else { return }
                    if source == current.sources.last {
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
        books[i].author = author
        books[i].row.pageCount = pages
    }

    func chapter(_ title: String, page: Int, file: URL) {
        guard let document, file == document.file,
              let i = books.firstIndex(where: { $0.id == document.book.id && $0.createdAt == document.book.createdAt }),
              (books[i].page ?? 1) == page else { return }
        books[i].chapter = title
    }

    func observe(_ page: Int, file: URL) {
        guard foreground, !shielded, let document, document.file == file,
              let index = books.firstIndex(where: {
                  $0.id == document.book.id && $0.createdAt == document.book.createdAt
              }), var saved = session else { return }
        let book = books[index]
        guard page != book.page else { return }
        saved.pending.capture(book, page: page, at: now)
        guard saved.pending.entries[book.id]?.page == page else { return }
        session = saved
        books[index] = saved.pending.overlay(book)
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
        try? FileManager.default.removeItem(at: file)
        books.sort(by: Book.recent)
        sendPending()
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
                    let auth = try await credential(generation)
                    let response: ProgressResult = try await service.call("progress", token: auth.accessToken,
                        version: auth.resetVersion, body: Wire.encode(change))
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
                    let code = (error as? ServiceError)?.error
                    if let code, ["record_unavailable", "pdf_storage_inactive", "pdf_storage_not_entitled",
                                  "pdf_missing", "invalid_request"].contains(code) {
                        guard confirmed[change.key]?.createdAt == change.createdAt else { continue }
                        session?.pending.discard(change.key)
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
        lastVerified = Date()
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(180)) } catch { return }
            if self?.user != nil { self?.shielded = true }
        }
    }

    func suspend() {
        foreground = false
        initialPreview = []
        shielded = user != nil
        sendPending()
    }

    func resume() async {
        foreground = true
        await heartbeat()
    }

    func heartbeat() async {
        guard foreground, !checking else { return }
        if user == nil {
            if !starting && hasSavedSession { await retrySavedSession() }
            return
        }
        checking = true
        let generation = epoch
        defer { if generation == epoch { checking = false } }
        do {
            let auth = try await credential(generation)
            let version = accessVersion
            if let active = document {
                let page: LibraryPage = try await service.call("library?key=\(active.book.id)", token: auth.accessToken)
                try validate(page, auth, generation, version)
                if document?.file == active.file {
                    let latest = page.books.first { $0.canResume(active.book) }
                    if latest == nil {
                        session?.pending.discard(active.book.id)
                        try persist()
                    }
                    if latest?.sources.contains(active.source) != true ||
                        latest?.row.fileVersion != active.book.row.fileVersion {
                        closeDocument()
                        await refresh()
                        return
                    }
                }
            } else {
                let grant: Admission = try await service.call("heartbeat", token: auth.accessToken)
                let changed = LibraryAccess(plan: grant.plan, syncLocal: grant.syncLocalPdfs,
                                            storeOnline: grant.storeOnlinePdfs ?? access?.storeOnline,
                                            cloudFirst: grant.onlinePdfPreference.map { $0 == "cloud" } ?? access?.cloudFirst ?? false)
                try validateAccess(changed, reset: grant.resetVersion, auth: auth, generation: generation, version: version)
                let changedShelf = grant.shelfVersion.map { $0 != checkpoint?.version }
                    ?? (Date().timeIntervalSince(lastCatalog) >= 300)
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
            shielded = Date().timeIntervalSince(lastVerified) >= 180
        }
    }
}
