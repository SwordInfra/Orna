import Foundation

/// User-confirmed metadata. Never serialize credentials or a local path with an import.
struct SharedItem: Codable {
    enum Source: String, Codable { case web, online = "online_pdf", local = "local_pdf" }
    let source: Source
    let title: String
    let url: String?
    let sharedAt: Int
    var selection: ShareSelection?
    var moving: ShareRecord?
    var needsUpload: Bool { source == .local && moving == nil }
    static let maxBytes = 32 * 1024 * 1024

    static func link(_ input: String) -> URL? {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.contains("\\"), raw.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              let parts = URLComponents(string: raw),
              ["https", "http"].contains(parts.scheme?.lowercased() ?? ""),
              let host = parts.host?.lowercased(), !host.isEmpty,
              parts.user == nil, parts.password == nil,
              let url = parts.url, url.absoluteString.utf16.count <= 4096 else { return nil }
        let path = parts.path.lowercased()
        if host == "swordlab.dev" && (path.hasPrefix("/orna/pdf/") ||
            path.hasPrefix("/api/orna/v1/")) { return nil }
        guard !host.hasSuffix(".r2.cloudflarestorage.com"),
              !(parts.queryItems ?? []).contains(where: {
                  ["x-amz-signature", "x-goog-signature"].contains($0.name.lowercased())
              }) else { return nil }
        return url
    }

    static func online(_ url: URL, title: String, pdf: Bool, at time: Int) throws -> Self {
        guard let safe = link(url.absoluteString), !pdf || safe.scheme?.lowercased() == "https",
              var parts = URLComponents(url: safe, resolvingAgainstBaseURL: false) else {
            throw ServiceError("invalid_link")
        }
        if pdf { parts.fragment = nil }
        guard let address = parts.url?.absoluteString else { throw ServiceError("invalid_link") }
        return Self(source: pdf ? .online : .web, title: clean(title, fallback: safe.host ?? "Orna"),
                    url: address, sharedAt: time)
    }

    static func pdf(title: String, at time: Int) -> Self {
        Self(source: .local, title: clean(title, fallback: "PDF"), url: nil, sharedAt: time)
    }

    private static func clean(_ value: String, fallback: String) -> String {
        let name = value.components(separatedBy: .controlCharacters).joined(separator: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? fallback : String(name.prefix(180))
    }

    static func validatePDF(_ file: URL) throws {
        guard file.isFileURL else { throw ServiceError("invalid_pdf") }
        let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular else { throw ServiceError("invalid_pdf") }
        // URL resource values may retain an earlier size after the provider
        // changes a file. Inspect the length and header on the same open file.
        let stream = try FileHandle(forReadingFrom: file)
        defer { try? stream.close() }
        let count = try stream.seekToEnd()
        guard count > 0 else { throw ServiceError("invalid_pdf") }
        guard count <= UInt64(maxBytes) else { throw ServiceError("pdf_too_large") }
        try stream.seek(toOffset: 0)
        guard let header = try stream.read(upToCount: 1024), header.range(of: Data("%PDF-".utf8)) != nil
        else { throw ServiceError("invalid_pdf") }
    }

    func checkFileAccess(plan: String, sync: Bool) throws {
        guard needsUpload else { return }
        guard plan == "pro" else { throw ServiceError("pdf_storage_not_entitled") }
        guard sync else { throw ServiceError("pdf_storage_inactive") }
    }
}

struct ShareReceipt: Decodable {
    let status: String
    let key: String
    let source: SharedItem.Source
}

extension ServiceError {
    var shareMessage: String {
        switch error {
        case "sign_in_required": return "请先打开 Orna 登录，再回来分享。"
        case "invalid_link": return "请分享有效的网页或 PDF 原始链接。"
        case "invalid_request": return "无法保存，请检查链接或文件后重试。"
        case "invalid_pdf": return "这份文件不是有效的 PDF。"
        case "pdf_too_large": return "当前支持分享不超过 32 MiB 的 PDF。"
        case "pdf_storage_not_entitled": return "分享本地 PDF 需要 Pro 权益。网页和在线 PDF 链接仍可添加。"
        case "pdf_storage_inactive": return "请先在 SwordLab 控制台开启本地 PDF 同步。"
        case "pdf_provider_unavailable": return "当前存储服务暂不支持上传，请检查云端存储设置。"
        case "category_unavailable": return "书架已变更，请重新选择。"
        case "category_name_taken": return "已存在同名书架，请更换名称。"
        case "record_quota_exceeded": return "书架已达到记录上限。"
        case "storage_quota_exceeded": return "云端空间不足，清理后请重新分享。"
        case "record_unavailable": return "这条记录已变更，请刷新书架后重试。"
        case "single_share_only": return "每次请选择一个网页链接或一份 PDF。"
        case "share_changed": return "账号或书架已变更，请重新分享。"
        case "share_pending": return "请先打开 Orna 完成上一次添加。"
        case "share_unavailable": return "分享暂不可用，请打开 Orna 检查登录状态。"
        default: return message
        }
    }
}
