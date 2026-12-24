import SwiftUI
import UIKit

struct ReadingDocument: Identifiable {
    let file: URL
    let book: Book
    var id: URL { file }
}

@MainActor
final class MobileModel: ObservableObject {
    @Published private(set) var user: AccountUser?
    @Published private(set) var books: [Book] = []
    @Published private(set) var plan = ""
    @Published private(set) var busy = false
    @Published private(set) var openingID: String?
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
    private var signingIn = false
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
        do {
            session = try Vault.load()
            if session != nil { await refresh() }
        } catch {
            errorMessage = "请解锁设备后重新登录。"
        }
        starting = false
    }

    func signIn(email: String, password: String) async {
        // An interrupted cold start can leave a saved session without a shelf.
        // Reserve the login before awaiting revocation of that device.
        guard !busy, !signingIn, user == nil else { return }
        signingIn = true
        defer { signingIn = false }
        let interrupted = session
        if interrupted != nil { await signOut() }
        busy = true
        errorMessage = nil
        accessDenied = false
        let generation = epoch
        do {
            let body = ["email":email, "password":password,
                        "platform":UIDevice.current.userInterfaceIdiom == .pad ? "ipados" : "ios"]
            let credential: Credential = try await service.call("session", body: Wire.encode(body))
            guard generation == epoch else { return }
            var saved = SavedSession(credential: credential)
            if let interrupted, interrupted.credential.user.id == credential.user.id,
               interrupted.credential.resetVersion == credential.resetVersion {
                saved.pending = interrupted.pending
            }
            session = saved
            try Vault.store(saved)
            busy = false
            await refresh()
        } catch {
            guard generation == epoch else { return }
            busy = false
            fail(error, generation)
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
        if let file = document?.file { try? FileManager.default.removeItem(at: file) }
        document = nil
        session = nil
        service = MobileService()
        covers.removeAllObjects()
        openingID = nil
        syncPending = false
        user = nil
        plan = ""
        books = []
        busy = false
        shielded = false
        lastVerified = .distantPast
        lastCatalog = .distantPast
    }

    func signOut() async {
        let old = session
        let client = service
        lock()
        Vault.clear()
        accessDenied = false
        errorMessage = nil
        if let old {
            await client.revoke(old.credential.refreshToken)
            if let rotation = old.rotation { await client.revoke(rotation.nextRefreshToken) }
        }
    }

    private func fail(_ error: Error, _ generation: UUID, quiet: Bool = false) {
        guard generation == epoch, !(error is CancellationError),
              (error as? URLError)?.code != .cancelled else { return }
        let issue = error as? ServiceError
        if issue?.blocked == true || issue?.error == "vault" {
            let old = session
            let client = service
            lock()
            Vault.clear()
            if let old {
                Task {
                    await client.revoke(old.credential.refreshToken)
                    if let r = old.rotation { await client.revoke(r.nextRefreshToken) }
                }
            }
            accessDenied = issue?.error == "cloud_sync_not_entitled"
        } else if quiet {
            return
        }
        errorMessage = issue?.message ?? "请检查网络连接后重试。"
    }

    private func credential(_ generation: UUID) async throws -> Credential {
        guard generation == epoch, let saved = session else { throw CancellationError() }
        if let rotation { return try await rotation.value }
        if saved.rotation == nil && saved.credential.expiresAt > now + 90_000 { return saved.credential }
        let proposal = saved.rotation ?? Rotation.propose(saved.credential)
        session?.rotation = proposal
        try persist()
        let task = Task { @MainActor in
            let next: Credential = try await service.call("refresh", body: Wire.encode(proposal))
            guard generation == epoch else { throw CancellationError() }
            guard next.deviceId == saved.credential.deviceId, next.user.id == saved.credential.user.id,
                  next.resetVersion == saved.credential.resetVersion else { throw ServiceError("reading_reset_required") }
            session?.credential = next
            session?.rotation = nil
            try persist()
            return next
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

    private func validate(_ response: LibraryPage, _ auth: Credential, _ generation: UUID) throws {
        guard generation == epoch, auth.deviceId == activeID else { throw CancellationError() }
        guard response.resetVersion == auth.resetVersion else { throw ServiceError("reading_reset_required") }
        guard ["plus","pro"].contains(response.plan) else { throw ServiceError("cloud_sync_not_entitled") }
        renewLease()
    }

    func refresh() async {
        guard session != nil, !busy, openingID == nil, document == nil else { return }
        busy = true
        let generation = epoch
        defer { if epoch == generation { busy = false } }
        do {
            await sender?.value
            var cursor = 0
            var results = [String: Book]()
            var snapshotPlan: String?
            repeat {
                let auth = try await credential(generation)
                let page: LibraryPage = try await service.call("library?after=\(cursor)", token: auth.accessToken)
                try validate(page, auth, generation)
                if let snapshotPlan, snapshotPlan != page.plan { throw ServiceError("reading_reset_required") }
                snapshotPlan = page.plan
                for book in page.books { results[book.id] = book }
                if !page.hasMore { break }
                guard page.nextCursor > cursor else { throw ServiceError("invalid_cursor") }
                cursor = page.nextCursor
            } while true
            guard var saved = session, generation == epoch else { return }
            let previous = Dictionary(uniqueKeysWithValues: books.map { ($0.id, $0) })
            let incoming = results.values.map { $0.retainingDetails(from: previous[$0.id]) }
            saved.pending.reconcile(incoming)
            session = saved
            try persist()
            books = incoming.map(saved.pending.overlay).sorted(by: Book.recent)
            plan = snapshotPlan ?? saved.credential.plan
            user = saved.credential.user
            lastCatalog = Date()
            shielded = false
            errorMessage = nil
            sendPending()
        } catch { fail(error, generation) }
    }

    func cover(_ book: Book) async -> UIImage? {
        guard book.hasCover, let auth = session?.credential else { return nil }
        let generation = epoch
        let key = "\(auth.deviceId)/\(book.id)/\(book.createdAt)" as NSString
        if let image = covers.object(forKey: key) { return image }
        do {
            let token = try await credential(generation)
            let data = try await service.cover(book, token)
            guard epoch == generation, !Task.isCancelled, let image = UIImage(data: data) else { return nil }
            covers.setObject(image, forKey: key, cost: (image.cgImage?.bytesPerRow ?? 0) * (image.cgImage?.height ?? 0))
            return image
        } catch {
            if session?.credential.accessToken == auth.accessToken { fail(error, generation, quiet: true) }
            return nil
        }
    }

    func open(_ book: Book) async {
        guard user != nil, !busy, !shielded, foreground, openingID == nil, document == nil else { return }
        openingID = book.id
        let generation = epoch
        defer { if generation == epoch { openingID = nil } }
        do {
            await sender?.value
            let auth = try await credential(generation)
            let page: LibraryPage = try await service.call("library?key=\(book.id)", token: auth.accessToken)
            try validate(page, auth, generation)
            guard page.plan == plan else {
                openingID = nil
                await refresh()
                return
            }
            guard let latest = page.books.first(where: { $0.id == book.id && $0.createdAt == book.createdAt }) else {
                books.removeAll { $0.id == book.id }
                session?.pending.discard(book.id)
                try persist()
                throw ServiceError("record_unavailable")
            }
            if let p = latest.page {
                session?.pending.merge(book.id, remote: .init(page: p, revision: latest.row.revision, operationAt: latest.operationAt))
                try persist()
            }
            let current = (session?.pending.overlay(latest) ?? latest).retainingDetails(from: book)
            if let i = books.firstIndex(where: { $0.id == book.id }) { books[i] = current }
            guard !current.sources.isEmpty else { errorMessage = current.unavailableReason; return }
            var failure: Error = ServiceError("source_unavailable")
            for source in current.sources {
                do {
                    let file = try await service.pdf(source, book: current, session: auth)
                    guard generation == epoch, foreground, !shielded, !Task.isCancelled else {
                        try? FileManager.default.removeItem(at: file)
                        return
                    }
                    document = ReadingDocument(file: file, book: current)
                    return
                } catch let error as ServiceError where error.blocked || error.error == "record_unavailable" {
                    throw error
                } catch {
                    guard generation == epoch, !Task.isCancelled else { return }
                    failure = error
                }
            }
            if let i = books.firstIndex(where: { $0.id == book.id }) {
                let code = (failure as? ServiceError)?.error
                books[i].sourceFailure = code == "pdf_too_large" ? "文件过大" :
                    (book.local ? "云端文件暂不可用" : "原链接暂不可用")
            }
            throw failure
        } catch { fail(error, generation) }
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
        guard sender == nil, session?.pending.entries.isEmpty == false else { return }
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
                    var updated = books[i]
                    if updated.page != remote.page { updated.chapter = nil }
                    updated.row.page = remote.page
                    updated.row.revision = remote.revision
                    updated.row.operationAt = remote.operationAt
                    books[i] = saved.pending.overlay(updated)
                    try persist()
                } catch {
                    guard generation == epoch else { return }
                    let code = (error as? ServiceError)?.error
                    if let code, ["record_unavailable", "pdf_storage_inactive", "pdf_storage_not_entitled",
                                  "pdf_missing", "invalid_request"].contains(code) {
                        session?.pending.discard(change.key)
                        if document?.book.id == change.key { closeDocument() }
                        if code == "record_unavailable" { books.removeAll { $0.id == change.key } }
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
            self?.shielded = true
        }
    }

    func suspend() {
        foreground = false
        shielded = user != nil
        sendPending()
    }

    func resume() async {
        foreground = true
        await heartbeat()
    }

    func heartbeat() async {
        guard foreground, session != nil, !checking else { return }
        if user == nil {
            if !starting { await refresh() }
            return
        }
        checking = true
        let generation = epoch
        defer { if generation == epoch { checking = false } }
        do {
            let auth = try await credential(generation)
            if let active = document {
                let page: LibraryPage = try await service.call("library?key=\(active.book.id)", token: auth.accessToken)
                try validate(page, auth, generation)
                guard document?.file == active.file else {
                    shielded = false
                    return
                }
                let readable = page.books.contains { $0.canResume(active.book) }
                if !readable {
                    session?.pending.discard(active.book.id)
                    try persist()
                }
                if !readable || page.plan != plan {
                    // Re-evaluate sources on a tier change, but preserve a
                    // pending online page that is still allowed on Plus.
                    closeDocument()
                    await refresh()
                    return
                }
            } else {
                let access: Admission = try await service.call("heartbeat", token: auth.accessToken)
                guard generation == epoch else { return }
                guard access.resetVersion == auth.resetVersion else { throw ServiceError("reading_reset_required") }
                guard ["plus", "pro"].contains(access.plan) else { throw ServiceError("cloud_sync_not_entitled") }
                renewLease()
                if access.plan != plan || books.first?.syncLocal != access.syncLocalPdfs && !books.isEmpty ||
                    Date().timeIntervalSince(lastCatalog) >= 300 {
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
