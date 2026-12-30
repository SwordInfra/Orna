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
        case "pdf_storage_inactive", "pdf_storage_not_entitled", "pdf_missing": return "暂无可用的云端文件。"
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
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let identity = try encoder.encode(["orna-library-v1", user, "local_pdf", id])
        return Data(SHA256.hash(data: identity)).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        #else
        throw ServiceError("share_unavailable")
        #endif
    }

    static func shareRequest(_ item: SharedItem, token: String, reset: Int, localKey: String? = nil) throws -> URLRequest {
        var request: URLRequest
        if item.source == .local {
            guard let key = localKey, key.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
            else { throw ServiceError("invalid_pdf") }
            request = try Self.request("pdf/\(key)", token: token, version: reset, created: item.sharedAt)
            request.httpMethod = "PUT"
            request.setValue("application/pdf", forHTTPHeaderField: "Content-Type")
            let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
            request.setValue(item.title.addingPercentEncoding(withAllowedCharacters: allowed), forHTTPHeaderField: "X-Orna-Title")
        } else {
            guard let raw = item.url, let url = SharedItem.link(raw) else { throw ServiceError("invalid_link") }
            let link = try SharedItem.online(url, title: item.title, pdf: item.source == .online, at: item.sharedAt)
            guard let address = link.url else { throw ServiceError("invalid_link") }
            let payload: [String: Any] = ["kind": "record", "source": link.source.rawValue,
                "url": address, "title": link.title, "created_at": link.sharedAt, "reading_status": "unread",
                "category_id": NSNull(), "local_id": NSNull(), "content_hash": NSNull()]
            let change: [String: Any] = ["payload": payload, "mutation_id": UUID().uuidString.lowercased(), "base_revision": 0]
            let body = try JSONSerialization.data(withJSONObject: ["changes": [change]])
            request = try Self.request("library/push", token: token, version: reset, body: body)
        }
        request.setValue("1", forHTTPHeaderField: "X-Orna-Create-Only")
        return request
    }

    func share(_ item: SharedItem, file: URL?, user: String, token: String, reset: Int) async throws -> ShareReceipt {
        if item.source == .local {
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
    func cover(_ book: Book, _ session: Credential) async throws -> Data {
        let req = try Self.request("pdf-metadata/\(book.id)/cover", token: session.accessToken,
                                   version: session.resetVersion, created: book.createdAt)
        let (data, response) = try await api.data(for: req)
        try verify(response, data: data)
        guard data.count <= 5_000_000 else { throw ServiceError("cover_unavailable") }
        return data
    }

    static func validates(_ response: URLResponse, version: String, bytes: Int) -> Bool {
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, !version.isEmpty,
              http.value(forHTTPHeaderField: "X-Orna-File-Version") == version,
              let length = http.value(forHTTPHeaderField: "Content-Length") else { return false }
        return Int(length) == bytes
    }

    func pdf(_ source: Book.Source, book: Book, session: Credential, cached: PDFCandidate?,
             progress: @escaping @Sendable (Int64, Int64?) -> Void = { _, _ in }) async throws -> PDFCopy {
        var request: URLRequest
        switch source {
        case .cloud:
            request = try Self.request("pdf/\(book.id)/content", token: session.accessToken,
                                       version: session.resetVersion, created: book.createdAt)
        case .origin(let url):
            request = Self.externalRequest(url)
        }
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("OrnaReading", isDirectory: true)
        if source == .cloud, let cached, let version = book.row.fileVersion {
            var probe = request
            probe.httpMethod = "HEAD"
            // HEAD repeats the storage authorization and checks the object
            // after the catalog lookup. Only an exact match can skip GET.
            // GET also supplies structured errors when HEAD has no body.
            if let (_, response) = try? await api.data(for: probe),
               Self.validates(response, version: version, bytes: cached.bytes), !Task.isCancelled,
               let copy = cached.restore(to: directory.appendingPathComponent(UUID().uuidString + ".pdf")) {
                return copy
            }
        }
        return try await PDFDownload.fetch(request, cloud: source == .cloud, configuration: api.configuration,
                                            directory: directory, version: book.row.fileVersion, progress: progress)
    }
}

// One isolated session per transfer. All mutable delegate state, including the
// file handle, belongs to its serial callback queue. Cancellation touches only
// URLSessionTask, which can be cancelled from any thread.
final class PDFDownload: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let target: URL
    private let cloud: Bool
    private let limit: Int64
    private let progress: @Sendable (Int64, Int64?) -> Void
    private var completion: CheckedContinuation<Void, Error>?
    private var failure: Error?
    private var file: FileHandle?
    private var cloudError = false
    private var version: String?
    private var head = Data()
    private var total: Int64?
    private var received: Int64 = 0
    private var reported: Int64 = 0

    private init(target: URL, cloud: Bool, limit: Int64,
                 progress: @escaping @Sendable (Int64, Int64?) -> Void) {
        self.target = target
        self.cloud = cloud
        self.limit = limit
        self.progress = progress
    }

    static func fetch(_ request: URLRequest, cloud: Bool, configuration: URLSessionConfiguration,
                      directory: URL, limit: Int64 = Int64(PDFCopy.maxBytes),
                      version: String? = nil,
                      progress: @escaping @Sendable (Int64, Int64?) -> Void) async throws -> PDFCopy {
        try Task.checkCancellation()
        let target = directory.appendingPathComponent(UUID().uuidString + ".pdf")
        let receiver = PDFDownload(target: target, cloud: cloud, limit: limit, progress: progress)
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
            // Older servers and external origins remain ordinary downloads.
            let reusable = cloud && version?.isEmpty == false && receiver.version == version
            return PDFCopy(file: target, checksum: reusable ? PDFCopy.checksum(of: target) : nil)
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
            guard let http = response as? HTTPURLResponse, file == nil, !cloudError else {
                throw ServiceError("mobile_unavailable")
            }
            if http.statusCode != 200 {
                // Only the API is trusted to report session or entitlement errors.
                guard cloud else { throw ServiceError("source_unavailable") }
                cloudError = true
            } else {
                version = http.value(forHTTPHeaderField: "X-Orna-File-Version")
                let length = http.expectedContentLength
                guard length <= limit else { throw ServiceError("pdf_too_large") }
                total = length > 0 ? length : nil
                try FileManager.default.createDirectory(at: target.deletingLastPathComponent(),
                                                        withIntermediateDirectories: true)
                #if os(iOS)
                try Data().write(to: target, options: [.withoutOverwriting, .completeFileProtection])
                #else
                try Data().write(to: target, options: .withoutOverwriting)
                #endif
                file = try FileHandle(forWritingTo: target)
                progress(0, total)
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
            guard let file else { throw ServiceError("mobile_unavailable") }
            guard dataTask.countOfBytesReceived <= limit, Int64(data.count) <= limit - received else {
                throw ServiceError("pdf_too_large")
            }
            if head.count < 1024 {
                head.append(data.prefix(1024 - head.count))
                if head.count == 1024 { try verifyHeader(dataTask) }
            }
            try file.write(contentsOf: data)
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
            if head.count < 1024 { try verifyHeader(task) }
            if reported != received { progress(received, total) }
            completion?.resume()
        } catch {
            completion?.resume(throwing: error)
        }
        completion = nil
    }
}
