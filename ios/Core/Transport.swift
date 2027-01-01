import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct ServiceError: Decodable, Error {
    let error: String
    let syncOffer: SyncOffer?

    init(_ code: String, syncOffer: SyncOffer? = nil) {
        error = code
        self.syncOffer = ["sync_mode_inactive", "library_consent_required"].contains(code)
            && syncOffer?.isValid == true ? syncOffer : nil
    }

    init(from decoder: Decoder) throws {
        struct Failure: Decodable { let error: String }
        // An absent or malformed offer must not hide the underlying error
        // or authorize changing settings without complete server evidence.
        let code = try Failure(from: decoder).error
        self.init(code, syncOffer: try? SyncOffer(from: decoder))
    }

    var temporaryRestriction: Bool {
        error == "device_limit_reached" || error == "sync_mode_inactive"
    }
    var invalidatesPDF: Bool {
        ["record_unavailable", "pdf_storage_not_entitled", "pdf_storage_inactive",
         "pdf_record_required", "pdf_missing", "pdf_changed"].contains(error)
    }
    var blocked: Bool {
        temporaryRestriction || ["sign_in_required", "orna_activation_required",
         "cloud_sync_not_entitled", "library_consent_required",
         "reading_reset_required", "clear_in_progress"].contains(error)
    }
    var message: String {
        switch error {
        case "invalid_credentials": return "邮箱或密码不正确。"
        case "invalid_email": return "请填写有效的邮箱地址。"
        case "invalid_registration": return "昵称需为 2 至 64 个字符，密码需为 12 至 128 个字符。"
        case "account_exists": return "这个邮箱已注册，请使用已有账号登录。"
        case "account_unavailable": return "账号服务暂不可用，请稍后重试。"
        case "registration_unavailable": return "暂时无法完成注册或申请，请稍后重试。"
        case "verification_failed": return "人机验证未通过，请重新验证。"
        case "verification_expired": return "人机验证已过期，请重新验证。"
        case "verification_configuration_error", "verification_unavailable": return "人机验证暂不可用，请稍后重试。"
        case "email_unavailable": return "验证邮件暂时无法送达，请稍后重新发送。"
        case "orna_invitation_required": return "这个邮箱还没有邀请，请先申请体验或使用收到邀请的邮箱登录。"
        case "orna_invitation_pending": return "申请已收到，请留意邮箱中的邀请。"
        case "orna_invitation_expired": return "邀请已过期，请联系邀请人重新发送邀请。"
        case "orna_invitation_revoked": return "邀请已撤销，请联系邀请人确认。"
        case "sync_mode_confirmation_required": return "云同步设置已变更，请重新登录并确认。"
        case "email_not_verified": return "请先验证 SwordLab 账号邮箱。"
        case "sign_in_required": return "登录已失效，请重新登录。"
        case "device_limit_reached": return "在线设备已达上限。请在 SwordLab 控制台移除一台设备后再登录。"
        case "orna_activation_required": return "这个账号尚未开通 Orna。"
        case "cloud_sync_not_entitled": return "需要有效的 Plus 或 Pro 云同步权益，才能在此设备上打开书架。"
        case "sync_mode_inactive": return "请在 SwordLab 控制台开启云同步，再回到 Orna 重新连接。"
        case "library_consent_required": return "书架同步需要你的同意，请登录后确认同步范围。"
        case "reading_reset_required", "clear_in_progress": return "云端数据已变更，请稍后重新登录。"
        case "record_unavailable": return "这条记录已发生变化，请刷新书架。"
        case "pdf_storage_inactive", "pdf_storage_not_entitled", "pdf_missing", "pdf_record_required": return "暂无可用的云端文件。"
        case "pdf_changed": return "PDF 已更新，请重新打开。"
        case "rate_limited": return "请求过于频繁，请稍后重试。"
        case "pdf_too_large": return "这份 PDF 超出可读取的大小。"
        case "invalid_pdf": return "无法解析这份 PDF，请在原设备上检查文件。"
        case "too_many_pages": return "这份 PDF 超过 20,000 页，请在原设备上打开。"
        case "source_unavailable": return "原链接无法直接读取，可能需要在原网站登录。"
        case "vault": return "无法保存设备会话，请解锁设备后重试。"
        default: return "暂时无法连接 Orna Cloud，请稍后重试。"
        }
    }
}

extension Rotation {
    static func propose(_ session: Credential) -> Self {
        func token() -> String {
            var random = SystemRandomNumberGenerator()
            return Data((0..<32).map { _ in UInt8.random(in: 0...255, using: &random) })
                .base64EncodedString().replacingOccurrences(of: "+", with: "-")
                .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        }
        return .init(refreshToken: session.refreshToken, nextAccessToken: token(), nextRefreshToken: token())
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class MobileService {
    private static let origin = "https://swordlab.dev"
    private static let prefix = origin + "/api/orna/v1/"
    private let api: URLSession
    init(configuration: URLSessionConfiguration = MobileService.isolated()) {
        api = URLSession(configuration: configuration, delegate: NoRedirect(), delegateQueue: nil)
    }
    private static func isolated() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 25
        config.timeoutIntervalForResource = 180
        return config
    }
    deinit { api.invalidateAndCancel() }

    static func request(_ route: String, token: String? = nil, version: Int? = nil,
                        created: Int? = nil, body: Data? = nil) throws -> URLRequest {
        guard !route.contains(".."), !route.contains(":"), !route.contains("%"),
              let url = URL(string: prefix + route), url.absoluteString.hasPrefix(prefix) else {
            throw ServiceError("invalid_request")
        }
        var r = jsonRequest(url, body: body)
        if let token { r.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let version { r.setValue(String(version), forHTTPHeaderField: "X-Orna-Reset-Version") }
        if let created { r.setValue(String(created), forHTTPHeaderField: "X-Orna-Record-Created-At") }
        return r
    }

    private static func jsonRequest(_ url: URL, body: Data?) -> URLRequest {
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        r.httpShouldHandleCookies = false
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = body
        }
        return r
    }
    static func externalRequest(_ url: URL) -> URLRequest {
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        r.httpShouldHandleCookies = false
        r.setValue("application/pdf", forHTTPHeaderField: "Accept")
        return r
    }
    private func verify(_ response: URLResponse, data: Data) throws {
        guard let http = response as? HTTPURLResponse else { throw ServiceError("mobile_unavailable") }
        if !(200...299).contains(http.statusCode) {
            throw (try? Wire.decode(ServiceError.self, data)) ?? ServiceError("mobile_unavailable")
        }
    }
    func call<T: Decodable>(_ path: String, token: String? = nil, version: Int? = nil,
                            created: Int? = nil, body: Data? = nil) async throws -> T {
        let req = try Self.request(path, token: token, version: version, created: created, body: body)
        let (data, response) = try await api.data(for: req)
        try verify(response, data: data)
        return try Wire.decode(T.self, data)
    }

    static func accountRequest(_ form: AccountForm) throws -> URLRequest {
        // Routes come only from AccountForm, never from an invitation or a
        // server-provided redirect. No bearer, cookies or device identifiers.
        guard let url = URL(string: origin + form.path) else { throw ServiceError("invalid_request") }
        let body = try form.body()
        var request = jsonRequest(url, body: body)
        if body != nil { request.setValue(origin, forHTTPHeaderField: "Origin") }
        return request
    }

    private struct AccountReply: Decodable {
        let mode: AdmissionMode?
        let status: String?
        let ok: Bool?
        let error: String?
    }

    private func account(_ form: AccountForm) async throws -> AccountReply {
        try Task.checkCancellation()
        let request = try Self.accountRequest(form)
        let (data, response) = try await api.data(for: request)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.url == request.url,
              data.count <= 16_384 else { throw ServiceError("account_unavailable") }
        if http.statusCode == 429 { throw ServiceError("rate_limited") }
        guard http.statusCode == 200 else {
            if (400...599).contains(http.statusCode) {
                if let failure = try? Wire.decode(ServiceError.self, data) { throw failure }
                // Better Auth sometimes returns a code and a free-form message.
                // Never display server-provided text or echo submitted fields.
                struct AuthFailure: Decodable { let code: String }
                if case .register = form, let failure = try? Wire.decode(AuthFailure.self, data),
                   ["USER_ALREADY_EXISTS", "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"].contains(failure.code) {
                    throw ServiceError("account_exists")
                }
            }
            throw ServiceError("account_unavailable")
        }
        guard let reply = try? Wire.decode(AccountReply.self, data), reply.error == nil
        else { throw ServiceError("account_unavailable") }
        return reply
    }

    func admissionMode() async throws -> AdmissionMode {
        guard let mode = try await account(.config).mode else { throw ServiceError("account_unavailable") }
        return mode
    }

    func apply(email: String, proof: String) async throws {
        guard try await account(.apply(email: email, proof: proof)).ok == true
        else { throw ServiceError("registration_unavailable") }
    }

    func register(name: String, email: String, password: String, proof: String) async throws {
        let form = AccountForm.register(name: name, email: email, password: password, proof: proof)
        guard try await account(form).status == "check_email" else { throw ServiceError("registration_unavailable") }
    }

    func resend(email: String) async throws {
        guard try await account(.resend(email: email)).status == "check_email"
        else { throw ServiceError("email_unavailable") }
    }

    func login(email: String, password: String, platform: String, action: AccessAction) async throws -> Credential {
        let grant = try PasswordGrant(email: email, password: password, platform: platform, action: action)
        return try await call("account/token", body: Wire.encode(grant))
    }

    // Both requests use the ephemeral, no-redirect session. Only the first
    // carries the account credential. Never persist or return provider settings.
    func translate(_ selection: ReaderTranslation, token: String, version: Int,
                   active: @MainActor () throws -> Void) async throws -> String {
        do {
            try Task.checkCancellation()
            try await active()
            let settings: ReaderTranslation.Settings = try await call("translation/config", token: token, version: version)
            try Task.checkCancellation()
            try await active()
            let (data, response) = try await api.data(for: selection.request(using: settings))
            try Task.checkCancellation()
            try await active()
            return try ReaderTranslation.result(data, response)
        } catch let issue as ServiceError where issue.blocked {
            // Only the account endpoint can report a revoked lease or request rotation.
            throw issue
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            try Task.checkCancellation()
            throw error as? ReaderTranslation.Failure ?? .unavailable
        }
    }

    static func localKey(file: URL, user: String) throws -> String {
        #if canImport(CryptoKit)
        try SharedItem.validatePDF(file)
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var digest = SHA256(), total = 0
        while let part = try handle.read(upToCount: 128 * 1024), !part.isEmpty {
            try Task.checkCancellation()
            total += part.count
            guard total <= SharedItem.maxBytes else { throw ServiceError("pdf_too_large") }
            digest.update(data: part)
        }
        var bytes = Array(digest.finalize().prefix(16))
        bytes[6] = (bytes[6] & 15) | 64
        bytes[8] = (bytes[8] & 63) | 128
        let id = bytes.enumerated().map { index, byte in
            ([4, 6, 8, 10].contains(index) ? "-" : "") + String(format: "%02x", byte)
        }.joined()
        return try shareKey(user: user, source: .local, identity: id)
        #else
        throw ServiceError("share_unavailable")
        #endif
    }

    private static func shareKey(user: String, source: SharedItem.Source, identity: String) throws -> String {
        #if canImport(CryptoKit)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let identity = try encoder.encode(["orna-library-v1", user, source.rawValue, identity])
        return Data(SHA256.hash(data: identity)).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        #else
        throw ServiceError("share_unavailable")
        #endif
    }

    // Derive the same identities as the catalog. Do not send a URL, file
    // name or document bytes when the user only opens the share sheet.
    static func shareLookup(_ url: URL, user: String) throws -> [String: String] {
        if url.isFileURL { return ["view": "share", "local_key": try localKey(file: url, user: user)] }
        guard let safe = SharedItem.link(url.absoluteString),
              var parts = URLComponents(url: safe, resolvingAgainstBaseURL: false)
        else { throw ServiceError("invalid_link") }
        parts.scheme = parts.scheme?.lowercased()
        parts.host = parts.host?.lowercased()
        if (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80) {
            parts.port = nil
        }
        if parts.path.isEmpty { parts.path = "/" }
        guard let web = parts.string else { throw ServiceError("invalid_link") }
        parts.fragment = nil
        guard let pdf = parts.string else { throw ServiceError("invalid_link") }
        return ["view": "share", "web_key": try shareKey(user: user, source: .web, identity: web),
                "pdf_key": try shareKey(user: user, source: .online, identity: pdf)]
    }

    func shareCatalog(_ url: URL, user: String, token: String, reset: Int) async throws -> ShareCatalog {
        let body = try Self.shareLookup(url, user: user)
        let reply: ShareCatalog = try await call("library/list", token: token, version: reset,
                                                  body: Wire.encode(body))
        guard reply.resetVersion == reset else { throw ServiceError("reading_reset_required") }
        guard !reply.shelves.isEmpty, reply.shelves[0].id == nil,
              Set(reply.shelves.map(\.id)).count == reply.shelves.count,
              reply.shelves.allSatisfy({ $0.count >= 0 && !$0.name.isEmpty }),
              reply.existing.map({ body.values.contains($0.key) && $0.createdAt > 0 }) ?? true
        else { throw ServiceError("invalid_request") }
        return reply
    }

    // Only probe after confirmation. Do not forward Orna headers or cookies,
    // follow redirects, or download a document just to classify a link.
    func isPDFLink(_ url: URL) async -> Bool {
        guard url.scheme?.lowercased() == "https" else { return false }
        if url.pathExtension.lowercased() == "pdf" { return true }
        guard url.pathExtension.isEmpty || !["html", "htm"].contains(url.pathExtension.lowercased()) else { return false }
        var request = Self.externalRequest(url)
        request.httpMethod = "HEAD"
        request.setValue(nil, forHTTPHeaderField: "Accept")
        request.timeoutInterval = 3
        guard let (_, response) = try? await api.data(for: request), let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else { return false }
        return response.mimeType?.lowercased() == "application/pdf"
    }

    static func shareRequest(_ item: SharedItem, token: String, reset: Int, localKey: String? = nil) throws -> URLRequest {
        var request: URLRequest
        let category: Any = item.selection?.id as Any? ?? NSNull()
        if let original = item.moving {
            guard let selection = item.selection, selection.id != original.categoryId else {
                throw ServiceError("invalid_request")
            }
            let change: [String: Any] = ["key": original.key, "mutation_id": UUID().uuidString.lowercased(),
                "from_category_id": original.categoryId as Any? ?? NSNull(), "category_id": category]
            let body = try JSONSerialization.data(withJSONObject: ["changes": [change]])
            request = try Self.request("library/push", token: token, version: reset, created: original.createdAt, body: body)
        } else if item.source == .local {
            guard let key = localKey, key.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
            else { throw ServiceError("invalid_pdf") }
            request = try Self.request("pdf/\(key)", token: token, version: reset, created: item.sharedAt)
            request.httpMethod = "PUT"
            request.setValue(item.selection?.id, forHTTPHeaderField: "X-Orna-Category-ID")
            request.setValue("application/pdf", forHTTPHeaderField: "Content-Type")
            let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
            request.setValue(item.title.addingPercentEncoding(withAllowedCharacters: allowed), forHTTPHeaderField: "X-Orna-Title")
        } else {
            guard let raw = item.url, let url = SharedItem.link(raw) else { throw ServiceError("invalid_link") }
            let link = try SharedItem.online(url, title: item.title, pdf: item.source == .online, at: item.sharedAt)
            guard let address = link.url else { throw ServiceError("invalid_link") }
            let payload: [String: Any] = ["kind": "record", "source": link.source.rawValue,
                "url": address, "title": link.title, "created_at": link.sharedAt, "reading_status": "unread",
                "category_id": category, "local_id": NSNull(), "content_hash": NSNull()]
            let change: [String: Any] = ["payload": payload, "mutation_id": UUID().uuidString.lowercased(), "base_revision": 0]
            let body = try JSONSerialization.data(withJSONObject: ["changes": [change]])
            request = try Self.request("library/push", token: token, version: reset, body: body)
        }
        if let name = item.selection?.name {
            guard item.selection?.id != nil, !name.isEmpty, name.utf16.count <= 40,
                  let encoded = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
            else { throw ServiceError("invalid_request") }
            request.setValue(encoded, forHTTPHeaderField: "X-Orna-Category-Name")
        }
        if item.moving == nil { request.setValue("1", forHTTPHeaderField: "X-Orna-Create-Only") }
        return request
    }

    func share(_ item: SharedItem, file: URL?, user: String, token: String, reset: Int) async throws -> ShareReceipt {
        if item.needsUpload {
            guard let file else { throw ServiceError("invalid_pdf") }
            let key = try Self.localKey(file: file, user: user)
            // Recheck the live plan before any private file bytes leave the device.
            let grant: Admission = try await call("account/heartbeat", token: token, version: reset,
                                                  body: Wire.encode(["view": "shelf"]))
            guard grant.resetVersion == reset else { throw ServiceError("reading_reset_required") }
            try item.checkFileAccess(plan: grant.plan, sync: grant.syncLocalPdfs)
            let request = try Self.shareRequest(item, token: token, reset: reset, localKey: key)
            try Task.checkCancellation()
            let (data, response) = try await api.upload(for: request, fromFile: file)
            try verify(response, data: data)
            struct Upload: Decodable { let status, key: String; let created: Bool }
            let result = try Wire.decode(Upload.self, data)
            guard result.status == "stored", result.key == key else { throw ServiceError("invalid_request") }
            return ShareReceipt(status: result.created ? "added" : "existing", key: key, source: item.source)
        }
        let request = try Self.shareRequest(item, token: token, reset: reset)
        let (data, response) = try await api.data(for: request)
        try verify(response, data: data)
        struct Push: Decodable {
            struct Result: Decodable { let status, key: String }
            let results: [Result]
        }
        let results = try Wire.decode(Push.self, data).results
        guard results.count == 1, let result = results.first, !result.key.isEmpty else { throw ServiceError("invalid_request") }
        if let original = item.moving {
            guard result.key == original.key, result.status == "applied" else { throw ServiceError("record_unavailable") }
            return ShareReceipt(status: "moved", key: result.key, source: item.source)
        }
        if result.status == "quota" { throw ServiceError("record_quota_exceeded") }
        guard ["applied", "conflict"].contains(result.status) else { throw ServiceError("invalid_request") }
        return ShareReceipt(status: result.status == "applied" ? "added" : "existing", key: result.key, source: item.source)
    }

    func sendPage(_ change: Change, progressKey: String?, auth: Credential) async throws -> ProgressResult {
        guard let key = progressKey else { throw ServiceError("record_unavailable") }
        let write = ProgressWrite(key: key, deviceId: auth.deviceId, change: change)
        let reply: ProgressReply = try await call("progress/push", token: auth.accessToken,
            version: auth.resetVersion, body: Wire.encode(["changes": [write]]))
        guard reply.results.count == 1, let result = reply.results.first, result.key == key else {
            throw ServiceError("invalid_request")
        }
        return ProgressResult(status: result.status, record: result.record)
    }

    func revoke(_ refresh: String) async {
        let _: [String: Bool]? = try? await call("account/logout", body: Wire.encode(["client_id":Wire.clientId, "refresh_token":refresh]))
    }
    static func annotationRequest(_ book: Book, _ session: Credential) throws -> URLRequest {
        guard !book.isWeb, !book.sources.isEmpty, PDFAnnotations.validKey(book.id) else {
            throw ServiceError("annotations_not_found")
        }
        var req = try request("annotations/\(book.id)", token: session.accessToken,
                              version: session.resetVersion, created: book.createdAt)
        req.timeoutInterval = 12
        return req
    }

    func annotations(_ book: Book, _ session: Credential) async throws -> Data {
        let req = try Self.annotationRequest(book, session)
        let (data, response) = try await api.data(for: req)
        try verify(response, data: data)
        guard data.count <= PDFAnnotations.maxBytes else { throw ServiceError("annotations_too_large") }
        return data
    }

    func cover(_ book: Book, _ session: Credential) async throws -> Data {
        let req = try Self.request("pdf-metadata/\(book.id)/cover", token: session.accessToken,
                                   version: session.resetVersion, created: book.createdAt)
        let (data, response) = try await api.data(for: req)
        try verify(response, data: data)
        guard data.count <= 5_000_000 else { throw ServiceError("cover_unavailable") }
        return data
    }

    static func validates(_ response: URLResponse, version: String, bytes: Int) -> Bool {
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.identity, !version.isEmpty,
              http.value(forHTTPHeaderField: "X-Orna-File-Version") == version,
              let length = http.value(forHTTPHeaderField: "Content-Length") else { return false }
        return length == String(bytes)
    }

    func pdf(_ source: Book.Source, book: Book, session: Credential, cached: PDFCandidate?,
             progress: @escaping @Sendable (Int64, Int64?) -> Void = { _, _ in }) async throws -> PDFCopy {
        try Task.checkCancellation()
        guard book.sources.contains(source) else { throw ServiceError("source_unavailable") }
        let key = PDFBlockCache.Key(book: book, auth: session, source: source)
        return try await PDFSource(api: api, source: source, book: book, session: session, key: key)
            .open(cached: cached, progress: progress)
    }
}

// One source, account, record generation and cache key throughout an open.
private struct PDFSource {
    let api: URLSession
    let source: Book.Source
    let book: Book
    let session: Credential
    let key: PDFBlockCache.Key
    private var cloud: Bool { source == .cloud }
    private var directory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("OrnaReading", isDirectory: true)
    }
    private var destination: URL { directory.appendingPathComponent(UUID().uuidString + ".pdf") }

    private func request(_ auth: Credential) throws -> URLRequest {
        var request: URLRequest
        switch source {
        case .cloud:
            request = try MobileService.request("pdf/\(book.id)/content", token: auth.accessToken,
                                                version: auth.resetVersion, created: book.createdAt)
        case .origin(let url):
            request = MobileService.externalRequest(url)
        }
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        return request
    }

    func open(cached: PDFCandidate?,
              progress: @escaping @Sendable (Int64, Int64?) -> Void) async throws -> PDFCopy {
        let base = try request(session)
        let info = await PDFBlockCache.shared.info(key, expectedVersion: cloud ? book.row.fileVersion : nil)
        try Task.checkCancellation()
        if cloud, let version = book.row.fileVersion, !version.isEmpty,
           cached != nil || info?.version == version {
            var probe = base
            probe.httpMethod = "HEAD"
            // Overlap the old full-file checksum with storage authorization.
            // Never expose the clone on a mismatch, cancellation or denial.
            let head = probe
            async let pending = api.data(for: head)
            let copy = cached?.restore(to: destination)
            var keep = false
            defer { if !keep, let copy { try? FileManager.default.removeItem(at: copy.file) } }
            let (_, response) = try await pending
            try Task.checkCancellation()
            if let copy, let cached, MobileService.validates(response, version: version, bytes: cached.bytes) {
                keep = true
                return copy
            }
            if let info, info.version == version,
               MobileService.validates(response, version: version, bytes: info.length),
               let hit = try await restored(info) { return hit }
            // Legacy HEAD and bodyless errors still need an authenticated
            // GET. Only that response can supply bytes or a structured error.
        }

        var first = base
        if cloud {
            first.setValue("bytes=0-\(PDFRanges.chunkSize - 1)", forHTTPHeaderField: "Range")
        } else if let info {
            // The origin supplies a complete representation in a single GET.
            // Its validator is only for revalidation, never for splicing bytes.
            let tag = info.version.hasPrefix("full:") ? String(info.version.dropFirst(5)) : info.version
            if HTTPURLResponse.isEntityTag(tag) {
                first.setValue(tag, forHTTPHeaderField: "If-None-Match")
            } else if HTTPURLResponse.httpDate(tag) != nil {
                first.setValue(tag, forHTTPHeaderField: "If-Modified-Since")
            }
        }
        let limit = Int64(cloud ? PDFCopy.maxBytes : PDFRanges.maxBytes)
        // A whole external file can take much longer than one cloud range.
        // Use the session configuration copy and retain the idle timeout.
        let transferConfig = api.configuration
        if !cloud { transferConfig.timeoutIntervalForResource = 60 * 60 }
        var result = try await PDFDownload.transfer(first, cloud: cloud, configuration: transferConfig,
                                                    directory: directory, limit: limit, index: cloud ? 0 : nil,
                                                    progress: progress)
        if result.notModified {
            if !result.noStore, let info, let tag = result.version, tag == first.originCondition,
               result.notModifiedLength.map({ $0 == String(info.length) }) ?? true,
               let hit = try await restored(info) { return hit }
            // Incomplete legacy ranges or corrupt entries need a fresh snapshot.
            if result.noStore { await PDFBlockCache.shared.remove(key) }
            result = try await PDFDownload.transfer(base, cloud: false, configuration: transferConfig,
                                                     directory: directory, limit: limit, progress: progress)
        }

        var keep = false
        defer { if !keep { try? FileManager.default.removeItem(at: result.target) } }
        if let length = result.length, length > PDFRanges.chunkSize,
           result.version?.isEmpty != false || book.row.fileVersion == nil {
            // Legacy cloud responses without a version cannot bind ranges.
            guard length <= PDFCopy.maxBytes else { throw ServiceError("pdf_too_large") }
            try? FileManager.default.removeItem(at: result.target)
            result = try await PDFDownload.transfer(base, cloud: true, configuration: api.configuration,
                                                     directory: directory, progress: progress)
        }
        if cloud, let version = result.version, let expected = book.row.fileVersion, version != expected {
            throw ServiceError("record_unavailable")
        }
        if let length = result.length, length > PDFRanges.chunkSize, let version = result.version {
            let data = try Data(contentsOf: result.target)
            if !result.noStore {
                await PDFBlockCache.shared.save(data, for: key, version: version, length: length, index: 0)
            }
            try Task.checkCancellation()
            keep = true
            return ranged(result.target, first: data, version: version, length: length, store: !result.noStore)
        }

        if !cloud {
            if !result.noStore, let tag = result.version, result.received <= Int64(PDFCopy.maxBytes) {
                await saveWhole(result.target, tag: tag, length: Int(result.received))
            } else if info != nil {
                await PDFBlockCache.shared.remove(key)
            }
        }
        let copy = result.copy(expected: book.row.fileVersion)
        try Task.checkCancellation()
        keep = true
        return copy
    }

    private func saveWhole(_ file: URL, tag: String, length: Int) async {
        guard let input = try? FileHandle(forReadingFrom: file) else { return }
        defer { try? input.close() }
        for offset in stride(from: 0, to: length, by: PDFRanges.chunkSize) {
            guard !Task.isCancelled, let data = try? input.read(upToCount: PDFRanges.chunkSize) else { return }
            await PDFBlockCache.shared.save(data, for: key, version: "full:" + tag, length: length,
                                             index: offset / PDFRanges.chunkSize)
        }
    }

    private func restored(_ info: PDFBlockCache.Info) async throws -> PDFCopy? {
        let target = destination
        let cache = PDFBlockCache.shared
        let version = info.version, length = info.length
        if !cloud {
            guard length <= PDFCopy.maxBytes,
                  await cache.restore(key, version: version, length: length, to: target) else { return nil }
            if Task.isCancelled {
                try? FileManager.default.removeItem(at: target)
                throw CancellationError()
            }
            return PDFCopy(file: target, checksum: nil)
        }
        guard let data = await cache.read(key, version: version, length: length, index: 0) else { return nil }
        try Task.checkCancellation()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        #if os(iOS)
        try data.write(to: target, options: [.withoutOverwriting, .completeFileProtection])
        #else
        try data.write(to: target, options: .withoutOverwriting)
        #endif
        return ranged(target, first: data, version: version, length: length, store: true)
    }

    private func ranged(_ file: URL, first: Data, version: String, length: Int, store: Bool) -> PDFCopy {
        func read(_ index: Int, _ auth: Credential) async throws -> Data {
            try Task.checkCancellation()
            guard auth.user.id == session.user.id, auth.resetVersion == session.resetVersion,
                  auth.deviceId == session.deviceId else { throw CancellationError() }
            guard index >= 0, index <= (length - 1) / PDFRanges.chunkSize else { throw ServiceError("invalid_pdf") }
            if index == 0 { return first }
            if store, let hit = await PDFBlockCache.shared.read(key, version: version, length: length, index: index) {
                try Task.checkCancellation()
                return hit
            }
            var next = try request(auth)
            let start = index * PDFRanges.chunkSize, end = min(start + PDFRanges.chunkSize, length)
            next.setValue("bytes=\(start)-\(end - 1)", forHTTPHeaderField: "Range")
            let part = try await PDFDownload.transfer(next, cloud: cloud, configuration: api.configuration,
                                                       directory: directory, index: index) { _, _ in }
            if part.noStore { await PDFBlockCache.shared.remove(key) }
            guard part.length == length, part.version == version else { throw ServiceError("pdf_changed") }
            if store && !part.noStore {
                await PDFBlockCache.shared.save(part.block, for: key, version: version, length: length, index: index)
            }
            try Task.checkCancellation()
            return part.block
        }
        let ranges = PDFRanges(length: length, read: { try await read($0, session) }, readAuthorized: read)
        var copy = PDFCopy(file: file, checksum: nil)
        copy.ranges = ranges
        return copy
    }
}

private extension URLRequest {
    var originCondition: String? {
        value(forHTTPHeaderField: "If-None-Match") ?? value(forHTTPHeaderField: "If-Modified-Since")
    }
}

private extension HTTPURLResponse {
    var identity: Bool {
        (value(forHTTPHeaderField: "Content-Encoding") ?? "identity").lowercased() == "identity"
    }

    var noStore: Bool {
        value(forHTTPHeaderField: "Cache-Control")?.lowercased().contains("no-store") == true
    }

    private static let dateFormat: DateFormatter = {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(secondsFromGMT: 0)
        format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return format
    }()

    static func httpDate(_ value: String?) -> Date? {
        guard let value, value.utf8.count == 29, let date = dateFormat.date(from: value),
              dateFormat.string(from: date) == value else { return nil }
        return date
    }

    var originVersion: String? {
        if let tag = value(forHTTPHeaderField: "ETag"), Self.isEntityTag(tag) { return tag }
        let modified = value(forHTTPHeaderField: "Last-Modified")
        return Self.httpDate(modified) == nil ? nil : modified
    }

    // Weak validators are suitable for If-None-Match on whole files only.
    static func isEntityTag(_ tag: String) -> Bool {
        let quoted = tag.hasPrefix("W/") ? tag.dropFirst(2) : tag[...]
        return tag.utf8.count <= 2043 && quoted.utf8.count >= 2 && quoted.first == "\"" && quoted.last == "\"" &&
            quoted.utf8.dropFirst().dropLast().allSatisfy({ $0 == 33 || (35...126).contains($0) })
    }

    func extent(index: Int) throws -> (length: Int, count: Int64) {
        guard let range = value(forHTTPHeaderField: "Content-Range"),
              let size = range.split(separator: "/").last, let length = Int(size), length > 0
        else { throw ServiceError("invalid_pdf") }
        guard length <= PDFRanges.maxBytes else { throw ServiceError("pdf_too_large") }
        let start = index * PDFRanges.chunkSize
        let end = min(length, start + PDFRanges.chunkSize)
        guard start < end, range == "bytes \(start)-\(end - 1)/\(length)",
              value(forHTTPHeaderField: "Content-Length").map({ $0 == String(end - start) }) ?? true
        else { throw ServiceError("invalid_pdf") }
        return (length, Int64(end - start))
    }
}

// One isolated session per transfer. All mutable delegate state, including the
// file handle, belongs to its serial callback queue. Cancellation touches only
// URLSessionTask, which can be cancelled from any thread.
final class PDFDownload: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    fileprivate let target: URL
    private let index: Int?
    private let cloud: Bool
    private let limit: Int64
    private let progress: @Sendable (Int64, Int64?) -> Void
    private var completion: CheckedContinuation<Void, Error>?
    private var failure: Error?
    private var file: FileHandle?
    private var cloudError = false
    fileprivate private(set) var version: String?
    fileprivate private(set) var length: Int?
    fileprivate private(set) var noStore = false
    fileprivate private(set) var notModified = false
    fileprivate private(set) var notModifiedLength: String?
    fileprivate private(set) var block = Data()
    private var head = Data()
    private var total: Int64?
    fileprivate private(set) var received: Int64 = 0
    private var reported: Int64 = 0

    private init(target: URL, cloud: Bool, limit: Int64, index: Int?,
                 progress: @escaping @Sendable (Int64, Int64?) -> Void) {
        self.target = target
        self.index = index
        self.cloud = cloud
        self.limit = limit
        self.progress = progress
    }

    static func fetch(_ request: URLRequest, cloud: Bool, configuration: URLSessionConfiguration,
                      directory: URL, limit: Int64 = Int64(PDFCopy.maxBytes),
                      version: String? = nil,
                      progress: @escaping @Sendable (Int64, Int64?) -> Void) async throws -> PDFCopy {
        let result = try await transfer(request, cloud: cloud, configuration: configuration,
                                        directory: directory, limit: limit, progress: progress)
        return result.copy(expected: version)
    }

    fileprivate func copy(expected: String?) -> PDFCopy {
        let reusable = cloud && expected?.isEmpty == false && version == expected
        return PDFCopy(file: target, checksum: reusable ? PDFCopy.checksum(of: target) : nil)
    }

    fileprivate static func transfer(_ request: URLRequest, cloud: Bool, configuration: URLSessionConfiguration,
                                     directory: URL, limit: Int64 = Int64(PDFCopy.maxBytes), index: Int? = nil,
                                     progress: @escaping @Sendable (Int64, Int64?) -> Void) async throws -> PDFDownload {
        try Task.checkCancellation()
        let target = directory.appendingPathComponent(UUID().uuidString + ".pdf")
        let receiver = PDFDownload(target: target, cloud: cloud, limit: limit, index: index, progress: progress)
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        // A cancellation can complete even before resume(). Install the
        // continuation before letting any delegate callbacks run.
        queue.isSuspended = true
        let session = URLSession(configuration: configuration, delegate: receiver, delegateQueue: queue)
        defer { session.invalidateAndCancel() }
        let task = session.dataTask(with: request)
        do {
            try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    receiver.completion = continuation
                    task.resume()
                    queue.isSuspended = false
                }
            } onCancel: { task.cancel() }
            try Task.checkCancellation()
            return receiver
        } catch {
            try? FileManager.default.removeItem(at: target)
            throw error
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
        do {
            guard let http = response as? HTTPURLResponse, http.url == dataTask.originalRequest?.url,
                  file == nil, !cloudError, length == nil, !notModified else {
                throw ServiceError("mobile_unavailable")
            }
            version = cloud ? http.value(forHTTPHeaderField: "X-Orna-File-Version") : http.originVersion
            noStore = !cloud && http.noStore
            if http.statusCode == 304, !cloud, index == nil, http.identity,
               let condition = dataTask.originalRequest?.originCondition {
                if http.value(forHTTPHeaderField: "ETag") == nil && http.value(forHTTPHeaderField: "Last-Modified") == nil {
                    version = condition
                }
                notModified = true
                notModifiedLength = http.value(forHTTPHeaderField: "Content-Length")
            } else if http.statusCode != 200 && http.statusCode != 206 {
                // Only the API is trusted to report session or entitlement errors.
                guard cloud else { throw ServiceError("source_unavailable") }
                cloudError = true
            } else {
                guard http.identity else { throw ServiceError("invalid_pdf") }
                if http.statusCode == 206 {
                    guard let index else { throw ServiceError("invalid_pdf") }
                    let extent = try http.extent(index: index)
                    length = extent.length
                    total = extent.count
                } else {
                    // A server may ignore the first Range. Never splice a 200
                    // into a document already opened against a validator.
                    guard (index ?? 0) == 0, http.value(forHTTPHeaderField: "Content-Range") == nil
                    else { throw ServiceError("invalid_pdf") }
                    let announced: Int64
                    if let header = http.value(forHTTPHeaderField: "Content-Length") {
                        guard let bytes = Int64(header), bytes > 0, String(bytes) == header
                        else { throw ServiceError("invalid_pdf") }
                        announced = bytes
                    } else {
                        announced = http.expectedContentLength
                    }
                    guard announced <= limit else { throw ServiceError("pdf_too_large") }
                    total = announced > 0 ? announced : nil
                }
                progress(0, total)
                if (index ?? 0) > 0 {
                    completionHandler(.allow)
                    return
                }
                try FileManager.default.createDirectory(at: target.deletingLastPathComponent(),
                                                        withIntermediateDirectories: true)
                #if os(iOS)
                try Data().write(to: target, options: [.withoutOverwriting, .completeFileProtection])
                #else
                try Data().write(to: target, options: .withoutOverwriting)
                #endif
                file = try FileHandle(forWritingTo: target)
            }
            completionHandler(.allow)
        } catch {
            failure = error
            completionHandler(.cancel)
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard failure == nil else { return }
        do {
            if cloudError {
                guard data.count <= 8192 - head.count else { throw ServiceError("mobile_unavailable") }
                head.append(data)
                return
            }
            guard dataTask.countOfBytesReceived <= limit, Int64(data.count) <= limit - received else {
                throw ServiceError("pdf_too_large")
            }
            if let total, Int64(data.count) > total - received { throw ServiceError("invalid_pdf") }
            if (index ?? 0) > 0 {
                guard length != nil else { throw ServiceError("invalid_pdf") }
                block.append(data)
            } else {
                guard let file else { throw ServiceError("mobile_unavailable") }
                if head.count < 1024 {
                    head.append(data.prefix(1024 - head.count))
                    if head.count == 1024 { try verifyHeader(dataTask) }
                }
                try file.write(contentsOf: data)
            }
            received += Int64(data.count)
            if reported == 0 || received - reported >= 256 * 1024 {
                reported = received
                progress(received, total)
            }
        } catch {
            failure = error
            dataTask.cancel()
        }
    }

    private func verifyHeader(_ task: URLSessionTask) throws {
        guard head.range(of: Data("%PDF-".utf8)) != nil else {
            // An origin may have returned a sign-in page instead of a PDF.
            let pdf = cloud || task.response?.mimeType == "application/pdf"
            throw ServiceError(pdf ? "invalid_pdf" : "source_unavailable")
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        do {
            try file?.close()
            if let issue = failure ?? error { throw issue }
            if cloudError {
                throw (try? Wire.decode(ServiceError.self, head)) ?? ServiceError("mobile_unavailable")
            }
            if let total, received != total { throw ServiceError("invalid_pdf") }
            if !notModified, (index ?? 0) == 0, head.count < 1024 { try verifyHeader(task) }
            if reported != received { progress(received, total) }
            completion?.resume()
        } catch {
            completion?.resume(throwing: error)
        }
        completion = nil
    }
}
