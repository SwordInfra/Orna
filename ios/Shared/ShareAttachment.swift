import Foundation
import UniformTypeIdentifiers
import CoreGraphics

/// NSItemProvider deletes file representations when the callback returns.
/// Retain our own protected copy until the user confirms, cancels or exits.
final class ShareAttachment {
    let url: URL
    let title: String
    var file: URL? { url.isFileURL ? url : nil }
    var fileBytes: Int? {
        guard let file else { return nil }
        return (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    }
    var isOnlinePDF: Bool { url.scheme?.lowercased() == "https" && url.pathExtension.lowercased() == "pdf" }

    private init(url: URL, title: String) {
        self.url = url
        self.title = title
    }

    deinit { if let file { try? FileManager.default.removeItem(at: file) } }

    private static func copyPDF(_ original: URL, name: String?) throws -> ShareAttachment {
        let fm = FileManager.default
        let copy = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("pdf")
        let scoped = original.startAccessingSecurityScopedResource()
        defer { if scoped { original.stopAccessingSecurityScopedResource() } }
        do {
            try SharedItem.validatePDF(original)
            try fm.copyItem(at: original, to: copy)
            try fm.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: copy.path)
            try SharedItem.validatePDF(copy)
            guard let pdf = CGPDFDocument(copy as CFURL), pdf.isEncrypted || pdf.numberOfPages > 0
            else { throw ServiceError("invalid_pdf") }
            let display = name.flatMap { $0.isEmpty ? nil : $0 } ?? original.lastPathComponent
            let title = display.lowercased().hasSuffix(".pdf") ? String(display.dropLast(4)) : display
            return ShareAttachment(url: copy, title: title)
        } catch {
            try? fm.removeItem(at: copy)
            throw error
        }
    }

    static func load(items: [NSExtensionItem]) async throws -> ShareAttachment {
        // Use only the title accompanying the URL, never an arbitrary text attachment.
        let pageTitle = items.first { item in
            item.attachments?.contains { $0.hasItemConformingToTypeIdentifier(UTType.url.identifier) } == true
        }?.attributedTitle?.string.trimmingCharacters(in: .whitespacesAndNewlines)
        return try await load(items.flatMap { $0.attachments ?? [] }, pageTitle: pageTitle)
    }

    static func load(_ providers: [NSItemProvider], pageTitle: String? = nil) async throws -> ShareAttachment {
        let matches = providers.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) ||
            $0.hasItemConformingToTypeIdentifier(UTType.url.identifier)
        }
        // Some hosts hand off the link itself as plain text. Accept only
        // one complete http(s) URL, never mine a sentence for a link.
        if matches.isEmpty, providers.count == 1, let text = providers.first,
           let type = text.registeredTypeIdentifiers.first(where: {
               $0 == UTType.text.identifier || UTType($0)?.conforms(to: .plainText) == true
           }) {
            return try await withCheckedThrowingContinuation { continuation in
                text.loadItem(forTypeIdentifier: type, options: nil) { value, error in
                    continuation.resume(with: Result {
                        if let error { throw error }
                        return try link(value, name: nil)
                    })
                }
            }
        }
        guard matches.count == 1, let provider = matches.first else { throw ServiceError("single_share_only") }
        // Chrome can prepend public.text to a URL. Reject mixed selections.
        let browser = !provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier)
        if providers.count > 1 {
            guard browser, providers.allSatisfy({ other in
                other === provider || (!other.registeredTypeIdentifiers.isEmpty &&
                    other.registeredTypeIdentifiers.allSatisfy {
                        $0 == UTType.text.identifier || UTType($0)?.conforms(to: .plainText) == true
                    })
            }) else { throw ServiceError("single_share_only") }
        }
        let name = provider.suggestedName.flatMap { $0.isEmpty ? nil : $0 }
        return try await withCheckedThrowingContinuation { continuation in
            if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
                provider.loadFileRepresentation(forTypeIdentifier: UTType.pdf.identifier) { url, error in
                    guard let url, url.isFileURL else {
                        continuation.resume(throwing: error ?? ServiceError("invalid_pdf"))
                        return
                    }
                    continuation.resume(with: Result { try copyPDF(url, name: name) })
                }
            } else {
                // NSURL may advertise multiple URL representations. Select by
                // the actual scheme, not by the list of types a provider offers.
                let allowsFile = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
                let finish: (Any?, Error?) -> Void = { value, error in
                    continuation.resume(with: Result {
                        if let error { throw error }
                        if let url = value as? URL, url.isFileURL {
                            guard allowsFile else { throw ServiceError("invalid_link") }
                            guard providers.count == 1 else { throw ServiceError("single_share_only") }
                            return try copyPDF(url, name: name)
                        }
                        return try link(value, name: name ?? pageTitle.flatMap { $0.isEmpty ? nil : $0 })
                    })
                }
                if provider.canLoadObject(ofClass: NSURL.self) {
                    provider.loadObject(ofClass: NSURL.self) { object, error in finish(object, error) }
                } else {
                    let type: UTType = allowsFile ? .fileURL : .url
                    provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { value, error in
                        finish(value, error)
                    }
                }
            }
        }
    }

    private static func link(_ value: Any?, name: String?) throws -> ShareAttachment {
        let raw: String
        if let url = value as? URL {
            raw = url.absoluteString
        } else if let string = value as? String {
            raw = string
        } else if let data = value as? Data, data.count <= 16_384,
                  let string = String(data: data, encoding: .utf8) {
            raw = string
        } else {
            throw ServiceError("invalid_link")
        }
        guard let url = SharedItem.link(raw) else { throw ServiceError("invalid_link") }
        let label = url.pathExtension.lowercased() == "pdf"
            ? url.deletingPathExtension().lastPathComponent : url.host ?? "Orna"
        let title = name ?? label
        return ShareAttachment(url: url, title: String(title.prefix(180)))
    }
}
