import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct ServiceError: Decodable, Error {
    let error: String
    init(_ code: String) { error = code }
    var blocked: Bool {
        ["sign_in_required", "device_limit_reached", "orna_activation_required",
         "cloud_sync_not_entitled", "sync_mode_inactive", "library_consent_required",
         "reading_reset_required", "clear_in_progress"].contains(error)
    }
    var message: String {
        switch error {
        case "invalid_credentials": return "邮箱或密码不正确。"
        case "email_not_verified": return "请先验证 SwordLab 账号邮箱。"
        case "sign_in_required": return "登录已失效，请重新登录。"
        case "device_limit_reached": return "在线设备已达上限。请在 SwordLab 控制台移除一台设备后再登录。"
        case "orna_activation_required": return "这个账号尚未开通 Orna。"
        case "cloud_sync_not_entitled": return "需要有效的 Plus 或 Pro 云同步权益，才能在此设备上打开书架。"
        case "sync_mode_inactive": return "云同步未开启，请在 SwordLab 控制台开启后重试。"
        case "library_consent_required": return "请先在桌面端授权同步书架。"
        case "reading_reset_required", "clear_in_progress": return "云端数据已变更，请稍后重新登录。"
        case "record_unavailable": return "这条记录已发生变化，请刷新书架。"
        case "pdf_storage_inactive", "pdf_storage_not_entitled", "pdf_missing": return "暂无可用的云端文件。"
        case "rate_limited": return "请求过于频繁，请稍后重试。"
        case "pdf_too_large": return "这份 PDF 超出可读取的大小。"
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
    private static let prefix = "https://swordlab.dev/api/orna/v1/mobile/"
    private let api = MobileService.isolated()
    private let origin = MobileService.isolated()
    private static func isolated() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 25
        config.timeoutIntervalForResource = 180
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }
    deinit { api.invalidateAndCancel(); origin.invalidateAndCancel() }

    static func request(_ route: String, token: String? = nil, version: Int? = nil,
                        created: Int? = nil, body: Data? = nil) throws -> URLRequest {
        guard !route.contains(".."), !route.contains(":"), !route.contains("%"),
              let url = URL(string: prefix + route), url.absoluteString.hasPrefix(prefix) else {
            throw ServiceError("invalid_request")
        }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        r.httpShouldHandleCookies = false
        if let token { r.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let version { r.setValue(String(version), forHTTPHeaderField: "X-Orna-Reset-Version") }
        if let created { r.setValue(String(created), forHTTPHeaderField: "X-Orna-Record-Created-At") }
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
                            body: Data? = nil) async throws -> T {
        let req = try Self.request(path, token: token, version: version, body: body)
        let (data, response) = try await api.data(for: req)
        try verify(response, data: data)
        return try Wire.decode(T.self, data)
    }
    func revoke(_ refresh: String) async {
        let _: [String: Bool]? = try? await call("logout", body: Wire.encode(["refresh_token":refresh]))
    }
    func cover(_ book: Book, _ session: Credential) async throws -> Data {
        let req = try Self.request("pdf/\(book.id)/cover", token: session.accessToken,
                                   version: session.resetVersion, created: book.createdAt)
        let (data, response) = try await api.data(for: req)
        try verify(response, data: data)
        guard data.count <= 5_000_000 else { throw ServiceError("cover_unavailable") }
        return data
    }

    // URLSession downloads to disk. Only pass a validated local file to the Reader.
    func pdf(_ source: Book.Source, book: Book, session: Credential) async throws -> URL {
        let result: (URL, URLResponse)
        switch source {
        case .cloud:
            let r = try Self.request("pdf/\(book.id)/content", token: session.accessToken,
                                     version: session.resetVersion, created: book.createdAt)
            result = try await api.download(for: r)
        case .origin(let url):
            result = try await origin.download(for: Self.externalRequest(url))
        }
        let (url, response) = result
        defer { try? FileManager.default.removeItem(at: url) }
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let head = try file.read(upToCount: 1024) ?? Data()
        if source == .cloud { try verify(response, data: head) }
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              head.range(of: Data("%PDF-".utf8)) != nil else { throw ServiceError("source_unavailable") }
        guard try file.seekToEnd() <= 128 * 1024 * 1024 else { throw ServiceError("pdf_too_large") }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("OrnaReading", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let target = dir.appendingPathComponent(UUID().uuidString + ".pdf")
        try FileManager.default.moveItem(at: url, to: target)
        #if os(iOS)
        do {
            try FileManager.default.setAttributes([.protectionKey:FileProtectionType.complete], ofItemAtPath: target.path)
        } catch { try? FileManager.default.removeItem(at: target); throw error }
        #endif
        return target
    }
}
