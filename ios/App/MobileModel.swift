import SwiftUI
import UIKit
#if os(iOS)
import ImageIO
#endif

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

enum AccountStep: Equatable {
    case login, apply, submitted(existingAccount: Bool), register, verify, activate, sync(SyncOffer)
}

@MainActor
final class MobileModel: ObservableObject {
    @Published private(set) var user: AccountUser?
    @Published private(set) var books: [Book] = []
    @Published private(set) var categories: [ShelfCategory] = []
    @Published private(set) var readingActivity: ReadingActivity?
    private var activitySync: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    private var painted = false
    private var sampleStart: Date?
    private var lastActivitySync = Date.distantPast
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
    @Published private(set) var openingBook: Book?
    var openingID: String? { openingBook?.id }
    @Published private(set) var downloadedBytes: Int64 = 0
    @Published private(set) var downloadTotal: Int64?
    @Published private(set) var hasSavedSession = false
    @Published private(set) var document: ReadingDocument?
    // A verified book can open before the remaining shelf has finished
    // loading and before the account is exposed by the home screen.
    var readingKey: [String]? {
        guard let book = document?.book, let session else { return nil }
        return [session.credential.user.id, book.id, String(book.createdAt)]
    }
    @Published private(set) var syncPending = false
    @Published private(set) var syncFailure: String?
    @Published var errorMessage: String?
    @Published var accessDenied = false
    @Published private(set) var accountStep: AccountStep = .login
    @Published private(set) var accountEmail = ""
    @Published private(set) var admissionMode: AdmissionMode?
    // Only used to complete an explicit verification, activation or sync
    // decision. Never put these credentials in the published UI or Vault.
    private var accountPassword: String?
    private var accountDeadline: Date?
    private var accountExpiry: Task<Void, Never>?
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
    private var shelfChangedWhileReading = false
    private var accessVersion = UUID()
    private var confirmed: [String: Book] = [:]
    private var opening: Task<Void, Never>?
    private var openingSource: Book.Source?
    private var readerPageCount: Int?
    private var annotationRead: Task<String?, Never>?
    private var translation: Task<String, Error>?
    private var downloadID: UUID?
    private var expiry: Task<Void, Never>?
    private final class Artwork {
        let image: UIImage
        let jpeg: Data

        init?(_ jpeg: Data) {
            guard let image = UIImage(data: jpeg) else { return nil }
            self.image = image
            self.jpeg = jpeg
        }

        // Normalize a remote image just once. Locally generated covers are
        // already bounded JPEGs validated by the Reader bridge.
        static func remote(_ data: Data) async -> Artwork? {
            #if os(iOS)
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let width = info[kCGImagePropertyPixelWidth] as? Int, width > 0,
                  let height = info[kCGImagePropertyPixelHeight] as? Int, height > 0 else { return nil }
            let scale = min(1, 256 / Double(width), 384 / Double(height))
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: max(1, Int(Double(max(width, height)) * scale))
            ]
            guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
                  let jpeg = UIImage(cgImage: bitmap).jpegData(compressionQuality: 0.82),
                  jpeg.count <= CoverCache.maxJPEG else { return nil }
            return Artwork(jpeg)
            #else
            return Artwork(data)
            #endif
        }
    }
    private let coverCache = CoverCache()
    private let covers = NSCache<NSData, Artwork>()
    private var coverLoads = [CoverCache.Key: Task<Artwork?, Never>]()
    private var activeID: String? { session?.credential.deviceId }
    private let clock: () -> Date
    private var now: Int { Int(clock().timeIntervalSince1970 * 1000) }

    init(clock: @escaping () -> Date = Date.init) { self.clock = clock }

    @Published private(set) var progressOverdue = false

    private var progressWarning: Task<Void, Never>?

    private func updateProgressWarning() {
        progressWarning?.cancel()
        progressWarning = nil
        guard let first = session?.oldestProgressAt else {
            if progressOverdue { progressOverdue = false }
            return
        }
        let remaining = PendingPages.warningDelay - (now - first)
        progressOverdue = remaining <= 0
        guard remaining > 0 else { return }
        progressWarning = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(remaining)) } catch { return }
            guard !Task.isCancelled else { return }
            self?.updateProgressWarning()
        }
    }

    private func updateSyncStatus() {
        updateProgressWarning()
        syncPending = session?.pending.entries.isEmpty == false || session?.activity.hasPending == true
        guard let failure = session?.latestFailure else { syncFailure = nil; return }
        let title = confirmed[failure.change.key].map { "《\($0.title)》" } ?? ""
        let reason = failure.countMismatch ? "文件页数与云端不符" : "云端未接受这次进度"
        syncFailure = "\(title)第 \(failure.change.page) 页未同步。\(reason)，请核对文件后重新翻页。"
    }

    #if DEBUG && targetEnvironment(simulator)
    // The unsigned UI test runner has no usable Keychain. Represent a fresh
    // install explicitly without altering live session recovery or the vault.
    private let testingAccount = ProcessInfo.processInfo.arguments.contains("-testAccount")
    // A local UI test shelf. No session, credentials, network or saved library.
    private let testingShelf = ProcessInfo.processInfo.arguments.contains {
        $0 == "-testShelf" || $0 == "-testEmptyShelf"
    }
    #endif

    func start() async {
        guard !started else { return }
        started = true
        #if DEBUG && targetEnvironment(simulator)
        if testingAccount {
            admissionMode = .waitlist
            starting = false
            return
        }
        if testingShelf {
            user = AccountUser(id: "sample", name: "Orna", email: "test@example.invalid")
            func sample(_ key: String, _ title: String, _ page: Int?, _ age: Int, category: String? = nil) -> Book {
                let row = LibraryRow(key: key, title: title, source: "local_pdf", createdAt: 1, revision: 1,
                                     page: page, pageCount: 25, operationAt: page == nil ? nil : now - age,
                                     stored: true, cover: false, categoryId: category,
                                     readingStatus: page == 25 ? .finished : (page == nil ? .unread : .reading))
                return Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
            }
            if !ProcessInfo.processInfo.arguments.contains("-testEmptyShelf") {
                categories = [ShelfCategory(key: "group", id: "fiction", name: "文学")]
                books = [sample("sample", "示例书籍", 7, 0), sample("second", "边城", 5, 1_000, category: "fiction"),
                         sample("third", "园冶", 3, 2_000), sample("finished", "山海经", 25, 3_000),
                         sample("unread", "诗经", nil, 0, category: "fiction")]
                let site = LibraryRow(key: "site", title: "示例网页", source: "web", url: "https://example.org/",
                                      createdAt: now, revision: 1, stored: false, cover: false, categoryId: "fiction")
                books.append(Book(site, plan: "pro", syncLocal: true, cloudFirst: true))
                if ProcessInfo.processInfo.arguments.contains("-testManyShelves") {
                    for n in 0..<15 {
                        let id = "extra\(n)"
                        categories.append(ShelfCategory(key: "key-\(id)", id: id, name: "附加分类 \(n)"))
                        books.append(sample(id, "附加书目 \(n)", nil, 0, category: id))
                    }
                }
                var activity = ReadingActivity()
                for offset in 0..<90 where offset % 5 != 1 {
                    let date = ReadingActivity.calendar.date(byAdding: .day, value: -offset, to: clock())!
                    activity.add(600 + (offset * 541) % 3600, on: date)
                }
                readingActivity = activity
            }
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
                    Task { await PDFBlockCache.shared.clear() }
                    coverCache.clear()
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

    func loadAdmission() async {
        guard user == nil, !hasSavedSession else { return }
        #if DEBUG && targetEnvironment(simulator)
        if testingAccount { return }
        #endif
        let generation = epoch
        guard let mode = try? await service.admissionMode(), generation == epoch, user == nil else { return }
        admissionMode = mode
        if mode == .open, accountStep == .apply, !busy {
            showAccount(accountEmail.isEmpty ? .register : .login)
        }
    }

    private func clearAccount() {
        accountExpiry?.cancel()
        accountExpiry = nil
        accountPassword = nil
        accountDeadline = nil
        accountEmail = ""
        accountStep = .login
    }

    func showAccount(_ step: AccountStep) {
        guard !busy, user == nil else { return }
        // Only a real service reply may present the remaining steps.
        guard step == .login || (!hasSavedSession && (step == .apply || step == .register)) else { return }
        // Carry only the verified address into the application, never its password.
        let applicant = step == .apply && accountStep == .activate ? accountEmail : ""
        clearAccount()
        accessDenied = false
        errorMessage = nil
        if step == .apply && admissionMode == .open {
            accountStep = applicant.isEmpty ? .register : .login
        } else {
            accountEmail = applicant
            accountStep = step
        }
    }

    private func rememberAccount(_ email: String, _ password: String, for step: AccountStep) {
        // Retrying verification must not extend the pending credential's lifetime.
        if accountDeadline != nil {
            accountStep = step
            return
        }
        accountEmail = email
        accountPassword = password
        accountStep = step
        accountDeadline = clock().addingTimeInterval(600)
        accountExpiry = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(600)) } catch { return }
            self?.expireAccount()
        }
    }

    private func expireAccount() {
        guard accountPassword != nil else { return }
        clearAccount()
        errorMessage = "为保护账号，请重新登录后继续。"
    }

    private func accountRequest(_ operation: () async throws -> Void, success: () -> Void) async {
        guard !busy, user == nil, !hasSavedSession else { return }
        let generation = epoch, step = accountStep
        busy = true
        errorMessage = nil
        defer { if epoch == generation { busy = false } }
        do {
            try await operation()
            guard epoch == generation, step == accountStep, !Task.isCancelled else { return }
            success()
        } catch {
            guard epoch == generation, step == accountStep, !Task.isCancelled else { return }
            let issue = error as? ServiceError
            if issue?.error == "email_unavailable", step == .register { success() }
            errorMessage = issue?.message ?? "请检查网络连接后重试。"
        }
    }

    func apply(email: String, proof: String) async {
        guard accountStep == .apply else { return }
        await accountRequest({
            try await service.apply(email: email, proof: proof)
        }, success: {
            let existing = !accountEmail.isEmpty && accountEmail.caseInsensitiveCompare(email) == .orderedSame
            accountEmail = email
            accountStep = .submitted(existingAccount: existing)
        })
    }

    func register(name: String, email: String, password: String, proof: String) async {
        guard accountStep == .register else { return }
        await accountRequest({
            try await service.register(name: name, email: email, password: password, proof: proof)
        }, success: { rememberAccount(email, password, for: .verify) })
    }

    func resendVerification() async {
        guard accountStep == .verify else { return }
        await accountRequest({ try await service.resend(email: accountEmail) }, success: {})
    }

    func activateOrna() async {
        guard accountStep == .verify || accountStep == .activate else { return }
        await continueAccount(.activate)
    }

    func enableCloudSync() async {
        guard case .sync(let offer) = accountStep else { return }
        await continueAccount(.enableSync(offer))
    }

    private var pendingAccountValid: Bool {
        guard let deadline = accountDeadline else { return false }
        return clock() < deadline
    }

    private func continueAccount(_ action: AccessAction) async {
        guard let password = accountPassword, pendingAccountValid else {
            expireAccount()
            return
        }
        await signIn(email: accountEmail, password: password, action: action)
    }

    func signIn(email: String, password: String) async {
        guard accountStep == .login else { return }
        await signIn(email: email, password: password, action: .login)
    }

    private func signIn(email: String, password: String, action: AccessAction) async {
        guard !busy, user == nil, !hasSavedSession || session != nil else { return }
        let interrupted = session
        let generation = epoch
        let client = service
        busy = true
        errorMessage = nil
        accessDenied = false
        do {
            let platform = UIDevice.current.userInterfaceIdiom == .pad ? "ipados" : "ios"
            let credential = try await client.login(email: email, password: password, platform: platform, action: action)
            guard generation == epoch else {
                await client.revoke(credential.refreshToken)
                return
            }
            if action != .login && !pendingAccountValid {
                busy = false
                expireAccount()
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
            clearAccount()
            session = saved
            hasSavedSession = true
            updateSyncStatus()
            busy = false
            await refresh()
        } catch {
            guard generation == epoch else { return }
            busy = false
            let issue = error as? ServiceError
            if action != .login && !pendingAccountValid {
                expireAccount()
                return
            }
            if interrupted == nil, let issue {
                switch issue.error {
                case "email_not_verified":
                    rememberAccount(email, password, for: .verify)
                    if action != .login { errorMessage = issue.message }
                    return
                case "orna_activation_required":
                    rememberAccount(email, password, for: .activate)
                    return
                case "sync_mode_inactive", "library_consent_required":
                    if let offer = issue.syncOffer {
                        rememberAccount(email, password, for: .sync(offer))
                        return
                    }
                case "orna_invitation_required", "orna_invitation_pending":
                    clearAccount()
                    accountEmail = email
                    accountStep = issue.error == "orna_invitation_pending" ? .submitted(existingAccount: true) : .apply
                case "orna_invitation_expired", "orna_invitation_revoked",
                     "invalid_credentials", "cloud_sync_not_entitled", "device_limit_reached",
                     "sync_mode_confirmation_required", "reading_reset_required", "clear_in_progress":
                    clearAccount()
                default: break
                }
            }
            accessDenied = interrupted == nil && issue?.error == "cloud_sync_not_entitled"
            errorMessage = issue?.message ?? "请检查网络连接后重试。"
        }
    }

    private func lock(keepingSession: Bool = false) {
        clearAccount()
        cancelAnnotations()
        translation?.cancel()
        #if os(iOS)
        publishedShare = nil
        ShareAccess.clear()
        #endif
        pdfCache.clear()
        Task { await PDFBlockCache.shared.clear() }
        coverCache.clear()
        epoch = UUID()
        expiry?.cancel()
        ticker?.cancel()
        ticker = nil
        painted = false
        sampleStart = nil
        activitySync?.cancel()
        activitySync = nil
        readingActivity = nil
        lastActivitySync = .distantPast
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
        resetArtwork()
        user = nil
        plan = ""
        access = nil
        checkpoint = nil
        shelfChangedWhileReading = false
        ShelfSnapshot.clear()
        previewVersions.removeAll()
        startupPreview = nil
        initialPreview = []
        confirmed = [:]
        categories = []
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
        resetArtwork()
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
        guard let old = confirmed[book.id], old.createdAt == book.createdAt else { return book }
        if (old.lastReadAt ?? 0) > (book.lastReadAt ?? 0) { book.row.lastReadAt = old.lastReadAt }
        if (old.row.readingStatusAt ?? 0) > (book.row.readingStatusAt ?? 0) {
            book.row.readingStatus = old.row.readingStatus
            book.row.readingStatusAt = old.row.readingStatusAt
        }
        guard old.row.revision > book.row.revision else { return book }
        book.row.page = old.row.page
        book.row.revision = old.row.revision
        book.row.operationAt = old.row.operationAt
        return book
    }

    private func installCatalog(_ results: [String: Book]) throws {
        guard var saved = session else { throw CancellationError() }
        let previous = Dictionary(uniqueKeysWithValues: books.map { ($0.id, $0) })
        let next = results.mapValues(mergingProgress)
        for (id, old) in confirmed where next[id]?.row != old.row || next[id]?.sources != old.sources {
            if next[id].flatMap({ CoverCache.Key($0, saved.credential) }) != CoverCache.Key(old, saved.credential) {
                discardCover(old, removeFile: false)
            }
        }
        confirmed = next
        pdfCache.retain(confirmed, auth: saved.credential)
        Task { [auth = saved.credential] in await PDFBlockCache.shared.retain(next, auth: auth) }
        coverCache.retain(confirmed, auth: saved.credential)
        saved.reconcile(confirmed)
        session = saved
        books = confirmed.values.map {
            saved.overlay($0).retainingDetails(from: previous[$0.id])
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
            categories = cached.categories
            startupPreview = cached.books.values.map { saved.overlay($0) }.sorted(by: Book.recent)
        }
        let base = checkpoint ?? cached?.checkpoint
        let version = accessVersion
        var page = try await libraryPage(base?.query ?? .init(after: 0), generation)
        if let base, page.delta != false {
            // Only a matching live grant and complete delta can promote disk rows
            // to the confirmed shelf.
            if cached?.matches(page) ?? (version == accessVersion),
               let results = try await incremental(page, from: base, books: cached?.books ?? confirmed, generation) {
                page.categories = ShelfCategory.merging(cached?.categories ?? categories, delta: page)
                return (page, results)
            }
            // Legacy servers may return an ordinary page at the old cursor.
            if cached != nil {
                categories = []
                startupPreview = nil
                ShelfSnapshot.clear()
            }
            page = try await libraryPage(.init(after: 0), generation)
        }
        // A complete unversioned shelf can stay visible during pagination,
        // but it can never supply a cursor for an incremental request.
        if cached?.matches(page) != true || page.shelfScope != "library-web" { startupPreview = nil }
        if user == nil && startupPreview == nil { categories = [] }
        let snapshot = accessVersion
        var first = page
        first.categories = []
        var cursor = 0
        var results = [String: Book]()
        while true {
            guard snapshot == accessVersion else { throw ServiceError("mobile_unavailable") }
            if page.shelfVersion != first.shelfVersion || page.catalogCursor != first.catalogCursor ||
                page.shelfScope != first.shelfScope {
                first.shelfVersion = nil
                first.catalogCursor = nil
                startupPreview = nil
                if user == nil { categories = [] }
            }
            for book in page.books { results[book.id] = book }
            first.categories?.append(contentsOf: page.categories ?? [])
            if !page.hasMore {
                first.categories = ShelfCategory.ordered(first.categories ?? [])
                return (first, results)
            }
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
        if startupPreview == nil { categories = [] }
        initialPreview = []
    }

    func refresh() async {
        guard session != nil, !busy, openingID == nil, document == nil else { return }
        busy = true
        shelfChangedWhileReading = false
        let generation = epoch
        defer {
            if epoch == generation {
                busy = false
                startupPreview = nil
                if user == nil { discardPreview() }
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
            categories = first.categories ?? []
            #if os(iOS)
            if let grant = publishedShare, grant.owner == ShareOwner(saved.credential) {
                let categories = categories
                Task.detached(priority: .utility) {
                    grant.saveShelves(ShareShelf.rows(categories, books: results))
                }
            }
            #endif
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
            sendActivity(force: true)
        } catch { fail(error, generation) }
    }

    private func resetArtwork() {
        for task in coverLoads.values { task.cancel() }
        coverLoads.removeAll()
        covers.removeAllObjects()
    }

    private func discardCover(_ book: Book, removeFile: Bool = true) {
        if let auth = session?.credential, let key = CoverCache.Key(book, auth) {
            covers.removeObject(forKey: key.digest as NSData)
            coverLoads.removeValue(forKey: key)?.cancel()
        }
        previewVersions.removeValue(forKey: book.id)
        if removeFile { coverCache.remove(book.id) }
    }

    func coverKey(_ book: Book) -> CoverCache.Key? {
        guard let auth = session?.credential, startupPreview == nil,
              let current = confirmed[book.id] ?? initialPreview.first(where: { $0.id == book.id }),
              current.canResume(book), let key = CoverCache.Key(current, auth),
              key == CoverCache.Key(book, auth) else { return nil }
        return key
    }

    private func remember(_ artwork: Artwork, key: CoverCache.Key) {
        let bitmap = artwork.image.cgImage
        let pixels = (bitmap?.bytesPerRow ?? 0) * (bitmap?.height ?? 0)
        covers.setObject(artwork, forKey: key.digest as NSData, cost: pixels + artwork.jpeg.count)
    }

    func needsThumbnail(_ book: Book) -> Bool {
        guard !book.hasCover, let key = coverKey(book) else { return false }
        return covers.object(forKey: key.digest as NSData) == nil
    }

    func cachedThumbnail(file: URL) async -> Data? {
        guard let active = document, active.file == file, foreground, !shielded,
              let image = await artwork(active.book), document?.file == file, foreground, !shielded,
              confirmed[active.book.id]?.sources.contains(active.source) == true else { return nil }
        return image.jpeg
    }

    func thumbnail(_ data: Data, file: URL) {
        guard let document, document.file == file, foreground, !shielded,
              !document.book.hasCover, let key = coverKey(document.book),
              confirmed[document.book.id]?.sources.contains(document.source) == true,
              covers.object(forKey: key.digest as NSData) == nil,
              (1...CoverCache.maxJPEG).contains(data.count), let image = Artwork(data) else { return }
        remember(image, key: key)
        coverCache.save(data, for: key)
        previewVersions[document.book.id] = UUID()
    }

    func readerFailure(_ kind: Book.SourceFailure.Kind, file: URL) {
        guard let document, document.file == file,
              let index = books.firstIndex(where: { $0.canResume(document.book) }) else { return }
        if document.source == .cloud { pdfCache.invalidate(document.book) }
        discardBlocks(document.book, source: document.source)
        books[index].sourceFailure = .init(source: document.source, kind: kind)
    }

    func cover(_ book: Book) async -> UIImage? {
        await artwork(book)?.image
    }

    private func artwork(_ book: Book) async -> Artwork? {
        guard !Task.isCancelled, let key = coverKey(book) else { return nil }
        if let hit = covers.object(forKey: key.digest as NSData) { return hit }
        // Recent books, category stacks and the Reader may all request the
        // same image. A disappearing tile must not cancel other consumers.
        let generation = epoch, version = accessVersion
        let load = coverLoads[key] ?? Task { await loadArtwork(book, key, generation, version) }
        coverLoads[key] = load
        let result = await load.value
        if coverLoads[key] == load { coverLoads[key] = nil }
        guard generation == epoch, version == accessVersion, !Task.isCancelled,
              !load.isCancelled, coverKey(book) == key else { return nil }
        return result
    }

    private func loadArtwork(_ book: Book, _ key: CoverCache.Key, _ generation: UUID, _ version: UUID) async -> Artwork? {
        let saved = await coverCache.read(key)
        guard generation == epoch, version == accessVersion, !Task.isCancelled, coverKey(book) == key else { return nil }
        if let saved, let hit = Artwork(saved) {
            remember(hit, key: key)
            return hit
        }
        guard book.hasCover else { return nil }
        do {
            let data = try await authorized(generation) { auth in
                guard accessVersion == version, coverKey(book) == key else { throw CancellationError() }
                return try await service.cover(book, auth)
            }
            guard !Task.isCancelled, let image = await Artwork.remote(data), generation == epoch,
                  version == accessVersion, !Task.isCancelled, coverKey(book) == key else { return nil }
            remember(image, key: key)
            coverCache.save(image.jpeg, for: key)
            return image
        } catch {
            if version == accessVersion && !Task.isCancelled { fail(error, generation, quiet: true) }
            return nil
        }
    }

    func open(_ book: Book, preferredSource: Book.Source? = nil) async {
        #if DEBUG && targetEnvironment(simulator)
        if testingShelf {
            if ProcessInfo.processInfo.arguments.contains("-testOpening") {
                openingBook = book
                downloadedBytes = 64
                downloadTotal = 100
                return
            }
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
        openingBook = book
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
        openingBook = nil
        openingSource = nil
        downloadID = nil
        downloadedBytes = 0
        downloadTotal = nil
    }

    private func discardBlocks(_ book: Book, source: Book.Source? = nil) {
        guard let auth = session?.credential else { return }
        let keys = (source.map { [$0] } ?? book.sources).map {
            PDFBlockCache.Key(book: book, auth: auth, source: $0)
        }
        Task { for key in keys { await PDFBlockCache.shared.remove(key) } }
    }

    private func installBook(_ book: Book, from page: LibraryPage) throws -> Book {
        guard let i = books.firstIndex(where: { $0.id == book.id && $0.createdAt == book.createdAt })
        else { throw ServiceError("record_unavailable") }
        guard let latest = page.books.first(where: { $0.id == book.id && $0.createdAt == book.createdAt }) else {
            pdfCache.invalidate(book)
            discardBlocks(book)
            discardCover(book)
            books.remove(at: i)
            confirmed.removeValue(forKey: book.id)
            session?.discard(book.id)
            try persist()
            throw ServiceError("record_unavailable")
        }
        let accepted = mergingProgress(latest)
        pdfCache.invalidate(accepted, auth: session?.credential)
        if let old = confirmed[book.id], let auth = session?.credential,
           CoverCache.Key(old, auth) != CoverCache.Key(accepted, auth) { discardCover(old) }
        confirmed[book.id] = accepted
        session?.reconsiderFailure(for: accepted)
        if accepted.sources.isEmpty || session?.pending.entries[book.id]?.createdAt != accepted.createdAt {
            session?.pending.discard(book.id)
        } else if let p = accepted.page {
            session?.pending.merge(book.id, remote: .init(page: p, revision: accepted.row.revision, operationAt: accepted.operationAt))
        }
        let current = (session?.overlay(accepted) ?? accepted).retainingDetails(from: books[i])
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
            openingBook = current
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
                    if generation == epoch { pdfCache.invalidate(book); discardBlocks(book); discardCover(book) }
                    throw error
                } catch is CancellationError {
                    return
                } catch {
                    guard generation == epoch, downloadID == id, !Task.isCancelled,
                          let index = books.firstIndex(where: { $0.canResume(current) }) else { return }
                    if let issue = error as? ServiceError, issue.invalidatesPDF || issue.error == "invalid_pdf" {
                        if source == .cloud { pdfCache.invalidate(current) }
                        discardBlocks(current, source: source)
                    }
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

    func readBlock(_ index: Int, file: URL) async throws -> Data {
        guard let active = document, active.file == file, let ranges = active.copy.ranges else {
            throw CancellationError()
        }
        let generation = epoch
        func checkAccess() throws {
            try Task.checkCancellation()
            guard generation == epoch, foreground, !shielded, session != nil, document?.file == file,
                  let latest = confirmed[active.book.id], latest.canResume(active.book),
                  latest.sources.contains(active.source), latest.row.url == active.book.row.url,
                  latest.row.fileVersion == active.book.row.fileVersion else { throw CancellationError() }
        }
        try checkAccess()
        do {
            let data: Data
            if index > 0, let read = ranges.readAuthorized {
                data = try await authorized(generation) { auth in
                    try checkAccess()
                    return try await read(index, auth)
                }
            } else {
                data = try await ranges.read(index)
            }
            try checkAccess()
            return data
        } catch let issue as ServiceError {
            if issue.blocked {
                fail(issue, generation)
            } else if generation == epoch, document?.file == file, issue.invalidatesPDF {
                pdfCache.invalidate(active.book)
                discardBlocks(active.book)
                discardCover(active.book)
                closeDocument()
                fail(issue, generation)
            }
            throw issue
        }
    }

    private func cancelAnnotations() {
        annotationRead?.cancel()
        annotationRead = nil
    }

    func annotations(file: URL, fingerprint: String) async -> String? {
        guard !Task.isCancelled, annotationRead == nil, document?.file == file else { return nil }
        let task = Task { await readAnnotations(file: file, fingerprint: fingerprint) }
        annotationRead = task
        defer { if annotationRead == task { annotationRead = nil } }
        let snapshot = await withTaskCancellationHandler {
            await task.value
        } onCancel: { task.cancel() }
        guard !task.isCancelled, annotationRead == task, document?.file == file else { return nil }
        return snapshot
    }

    // No cache: only the mounted, currently authorized PDF may consume the
    // result. A sign-out, reset or different reading copy invalidates the reply.
    private func readAnnotations(file: URL, fingerprint: String) async -> String? {
        guard let active = document, active.file == file, painted, readerPageCount != nil,
              let owner = session?.credential, PDFAnnotations.validKey(active.book.id) else { return nil }
        let generation = epoch
        func allowed(_ auth: Credential) -> Bool {
            guard !Task.isCancelled, epoch == generation, foreground, !shielded, shelfLeaseValid,
                  user?.id == owner.user.id, auth.user.id == owner.user.id,
                  auth.deviceId == owner.deviceId, auth.resetVersion == owner.resetVersion,
                  document?.file == file, let current = confirmed[active.book.id] else { return false }
            return current.canResume(active.book) && current.sources.contains(active.source) &&
                current.row.fileVersion == active.book.row.fileVersion && current.row.url == active.book.row.url
        }
        // The bridge accepts one request per document. A credential replay
        // and a transient network retry share the same two-attempt budget.
        var attempts = 0
        while allowed(owner) {
            do {
                let data = try await authorized(generation) { auth in
                    guard attempts < 2, allowed(auth) else { throw CancellationError() }
                    attempts += 1
                    return try await service.annotations(active.book, auth)
                }
                guard let current = session?.credential, allowed(current) else { return nil }
                return PDFAnnotations.snapshot(data, fingerprint: fingerprint)
            } catch {
                guard attempts == 1, allowed(owner), PDFAnnotations.retryable(error) else {
                    if !Task.isCancelled { fail(error, generation, quiet: true) }
                    return nil
                }
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return nil }
            }
        }
        return nil
    }

    func metadata(author: String?, pages: Int, file: URL) {
        guard let document, file == document.file, (1...20_000).contains(pages),
              let i = books.firstIndex(where: { $0.id == document.book.id && $0.createdAt == document.book.createdAt }) else { return }
        if readerPageCount == nil, document.copy.ranges == nil, document.source == .cloud, let auth = session?.credential {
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

    // The PDF bridge reports its first painted canvas once. A resumed
    // document only starts a new sample after its access check completes.
    func readerPainted(file: URL) {
        guard document?.file == file, !painted else { return }
        painted = true
        startReading()
    }

    private func startReading() {
        guard painted, sampleStart == nil, foreground, !shielded, document != nil else { return }
        sampleReading()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                guard let self, !Task.isCancelled else { return }
                self.sampleReading()
            }
        }
    }

    private func pauseReading() {
        if sampleStart != nil { sampleReading() }
        sampleStart = nil
        ticker?.cancel()
        ticker = nil
    }

    func sampleReading(advanced: Bool = false) {
        guard painted, foreground, !shielded, let document,
              let accepted = confirmed[document.book.id], accepted.createdAt == document.book.createdAt,
              let index = books.firstIndex(where: { $0.id == accepted.id }),
              var saved = session else { return }
        let date = clock()
        let elapsed = date.timeIntervalSince(sampleStart ?? date)
        let seconds = saved.activity.tick(from: sampleStart ?? date, to: date, view: &readingActivity)
        let starting = sampleStart == nil
        if let previous = sampleStart, elapsed >= 0 && elapsed <= 35 {
            sampleStart = previous.addingTimeInterval(Double(seconds))
        } else {
            sampleStart = date
        }
        guard starting || seconds > 0 || advanced else { return }
        saved.activity.record(accepted, at: now, seconds: seconds, advanced: advanced)
        session = saved
        books[index] = saved.activity.overlay(books[index])
        do { try persist() } catch { fail(error, epoch) }
    }

    // Share the catalog mutation protocol, but never manufacture a page
    // observation just to record a reader lingering on the current page.
    private func pushReading(_ entry: ReadingOutbox.PendingMark, generation: UUID) async throws {
        let key = entry.change.key
        guard confirmed[key]?.createdAt == entry.createdAt else { return }
        let reply: ReadingReceipt = try await authorized(generation) { auth in
            try await service.call("library/push", token: auth.accessToken, version: auth.resetVersion,
                                   created: entry.createdAt, body: Wire.encode(["changes": [entry.change]]))
        }
        guard epoch == generation, var accepted = confirmed[key], accepted.createdAt == entry.createdAt,
              let i = books.firstIndex(where: { $0.id == key && $0.createdAt == entry.createdAt }),
              reply.results.count == 1, let result = reply.results.first,
              result.key == key, result.status == "applied", let timestamp = result.lastReadAt else {
            throw ServiceError("invalid_activity")
        }
        accepted.row.lastReadAt = max(timestamp, accepted.lastReadAt ?? 0)
        if (result.readingStatusAt ?? 0) >= (accepted.row.readingStatusAt ?? 0) {
            accepted.row.readingStatus = result.readingStatus
            accepted.row.readingStatusAt = result.readingStatusAt
        }
        confirmed[key] = accepted
        session?.activity.finish(entry)
        let current = session?.overlay(accepted) ?? accepted
        books[i] = current.retainingDetails(from: books[i])
        if document == nil { books.sort(by: Book.recent) }
        try persist()
    }

    private func syncActivity(_ generation: UUID) async throws {
        for _ in 0..<4 {
            guard generation == epoch, var saved = session else { return }
            let date = ReadingActivity.day(clock())
            let batch = saved.activity.request(on: date)
            if batch.mutationId != nil {
                session = saved
                try persist() // Freeze the batch in the Keychain before network I/O.
            }
            let result: ActivityResponse
            do {
                result = try await authorized(generation) { auth in
                    try await service.call("reading-activity/sync", token: auth.accessToken,
                                           version: auth.resetVersion, body: Wire.encode(batch))
                }
            } catch let error as ServiceError where error.error == "activity_reset" {
                guard generation == epoch, batch.mutationId != nil else { return }
                session?.activity.clearReceipt()
                readingActivity = nil
                try persist()
                continue
            }
            guard generation == epoch, var current = session else { return }
            let summary = try current.activity.accept(result)
            session = current
            if batch.mutationId != nil { try persist() }
            if let summary, batch.date == ReadingActivity.day(clock()) {
                readingActivity = summary
                lastActivitySync = clock()
                return
            }
        }
    }

    func sendActivity(force: Bool = false) {
        guard user != nil, let saved = session, activitySync == nil else { return }
        let refresh = force || readingActivity == nil || clock().timeIntervalSince(lastActivitySync) >= 300 ||
            ReadingActivity.day(lastActivitySync) != ReadingActivity.day(clock())
        guard refresh || saved.activity.hasPending else { return }
        let generation = epoch
        activitySync = Task { [weak self] in
            guard let self else { return }
            defer { if generation == epoch { activitySync = nil } }
            do {
                if refresh || saved.activity.hasSeconds { try await syncActivity(generation) }
                guard generation == epoch else { return }
                guard let marks = session?.activity.marks else { return }
                let entries = marks.values.prefix(16)
                for entry in entries {
                    guard generation == epoch, !Task.isCancelled else { return }
                    do { try await pushReading(entry, generation: generation) }
                    catch let error as ServiceError {
                        guard generation == epoch else { return }
                        if error.blocked || ["vault", "rate_limited"].contains(error.error) { throw error }
                        // Retire only the rejected edition. Transient errors keep
                        // their mutation for retry without blocking other books.
                        guard ["record_unavailable", "pdf_storage_not_entitled", "pdf_storage_inactive",
                               "pdf_missing", "invalid_request"].contains(error.error) else { continue }
                        let key = entry.change.key
                        guard session?.activity.marks[key]?.change.mutationId == entry.change.mutationId else { continue }
                        session?.activity.discard(key)
                        if let accepted = confirmed[key], accepted.createdAt == entry.createdAt,
                           let i = books.firstIndex(where: { $0.id == key }) {
                            let current = session?.overlay(accepted) ?? accepted
                            books[i] = current.retainingDetails(from: books[i])
                            if document == nil { books.sort(by: Book.recent) }
                        }
                        checkpoint = nil
                        lastCatalog = .distantPast
                        try persist()
                    }
                }
            } catch { fail(error, generation, quiet: true) }
        }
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
        if saved.pending.entries[book.id] != nil { books[index] = saved.overlay(book) }
        do { try persist() } catch { fail(error, epoch); return }
        if page > 1 { sampleReading(advanced: true) }
        guard debounce == nil else { return }
        debounce = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(480)) } catch { return }
            self?.debounce = nil
            self?.sendPending()
        }
    }

    /// Translate only the explicit selection from the still-visible reader.
    /// Revalidate on both sides of each network boundary, including token rotation.
    func translate(_ text: String, target: String, file: URL) async throws -> String {
        guard let reader = document, reader.file == file, let owner = session?.credential else {
            throw CancellationError()
        }
        let generation = epoch
        let active: @MainActor () throws -> Void = { [weak self] in
            try Task.checkCancellation()
            guard let self, generation == self.epoch, self.document?.file == file,
                  self.foreground, !self.shielded, self.painted, self.shelfLeaseValid,
                  self.user?.id == owner.user.id, let auth = self.session?.credential,
                  auth.user.id == owner.user.id, auth.resetVersion == owner.resetVersion,
                  auth.deviceId == owner.deviceId, let current = self.confirmed[reader.book.id],
                  current.canResume(reader.book), current.sources.contains(reader.source),
                  current.row.fileVersion == reader.book.row.fileVersion,
                  current.row.url == reader.book.row.url else { throw CancellationError() }
        }
        try active()
        translation?.cancel()
        let selection = try ReaderTranslation(text, target: target)
        let task = Task { @MainActor in
            try await authorized(generation) { auth in
                try active()
                return try await service.translate(selection, token: auth.accessToken,
                                                   version: auth.resetVersion, active: active)
            }
        }
        translation = task
        defer { if translation == task { translation = nil } }
        do {
            let value = try await withTaskCancellationHandler(operation: { try await task.value },
                                                              onCancel: { task.cancel() })
            try active()
            guard !task.isCancelled else { throw CancellationError() }
            return value
        } catch {
            try active()
            if task.isCancelled || error is CancellationError { throw CancellationError() }
            if let issue = error as? ServiceError, issue.blocked { fail(issue, generation, quiet: true) }
            throw error as? ReaderTranslation.Failure ?? .unavailable
        }
    }

    func closeDocument() {
        guard let file = document?.file else { return }
        cancelAnnotations()
        translation?.cancel()
        pauseReading()
        painted = false
        document = nil
        readerPageCount = nil
        try? FileManager.default.removeItem(at: file)
        books.sort(by: Book.recent)
        sendPending()
        sendActivity()
        refreshAfterReadingIfNeeded()
    }

    // Either the close or the reader's last access check may finish first.
    // A manual refresh or account switch can supersede the scheduled pull.
    private func refreshAfterReadingIfNeeded() {
        guard shelfChangedWhileReading, !checking, document == nil else { return }
        let generation = epoch
        Task { [weak self] in
            guard let self, self.epoch == generation, self.shelfChangedWhileReading,
                  self.foreground, !self.shielded, self.user != nil else { return }
            await self.refresh()
        }
    }

    private func rejectedPage(_ change: Change, code: String, generation: UUID) async throws {
        guard let book = confirmed[change.key], book.createdAt == change.createdAt,
              let index = books.firstIndex(where: { $0.id == change.key }) else { return }
        // Move just this observation out of the send queue before suspending.
        // A later page turn can supersede it even during the metadata lookup.
        if session?.pending.entries[change.key]?.mutationId == change.mutationId {
            let mismatch = code == "page_count_mismatch" || book.pageCount.map { change.page > $0 } == true
            session?.reject(change, book: book, countMismatch: mismatch)
            books[index] = (session?.overlay(book) ?? book).retainingDetails(from: books[index])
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
                    books[i] = saved.overlay(updated).retainingDetails(from: books[i])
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
                        discardBlocks(book)
                        discardCover(book)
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
                pauseReading()
                shielded = true
                reconnectRequired = foreground && !checking
            } else {
                startupPreview = nil
                discardPreview()
            }
        }
    }

    func suspend() {
        cancelAnnotations()
        translation?.cancel()
        pauseReading()
        sendActivity()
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
        if let deadline = accountDeadline, clock() >= deadline { expireAccount() }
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
            // refresh() intentionally defers catalog work while a PDF is open.
            shelfChangedWhileReading = true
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
        updateProgressWarning()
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
                if foreground && !shielded {
                    startReading()
                    sendActivity()
                    refreshAfterReadingIfNeeded()
                }
            }
        }
        do {
            if let active = document {
                let page = try await libraryPage(.init(key: active.book.id), generation)
                guard generation == epoch else { return }
                // A share can change the catalog while this document stays open.
                // Ordinary page turns only advance shelfVersion, not the cursor.
                if let cursor = page.catalogCursor,
                   cursor > (checkpoint?.cursor ?? -1) || page.shelfScope != checkpoint?.scope {
                    shelfChangedWhileReading = true
                }
                if document?.file == active.file {
                    let latest = page.books.first { $0.canResume(active.book) }
                    if latest == nil {
                        session?.discard(active.book.id)
                        try persist()
                    }
                    if latest?.sources.contains(active.source) != true ||
                        latest?.row.fileVersion != active.book.row.fileVersion {
                        pdfCache.invalidate(active.book)
                        discardBlocks(active.book)
                        discardCover(active.book)
                        closeDocument()
                        await refresh()
                        return
                    }
                    let statusAt = confirmed[active.book.id]?.row.readingStatusAt ?? 0
                    if session?.hasFailure(for: active.book.id) == true || (latest?.row.readingStatusAt ?? 0) > statusAt {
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
                if changedShelf || shelfChangedWhileReading {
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
