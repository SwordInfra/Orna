import Foundation

/// The renderer sends only the canonical PDF.js identity. Never allow a page
/// to choose the account, catalog key, endpoint or generation to read.
enum PDFAnnotations {
    static let maxBytes = 32 * 1024

    static func retryable(_ error: Error) -> Bool {
        if let network = error as? URLError {
            return [.timedOut, .networkConnectionLost, .notConnectedToInternet,
                    .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed].contains(network.code)
        }
        return (error as? ServiceError)?.error == "annotations_unavailable"
    }

    static func validIdentity(_ text: String, bytes: Int) -> Bool {
        guard (1...PDFRanges.maxBytes).contains(bytes), text.utf8.count <= 1_100,
              text.hasSuffix(",\(bytes)]") else { return false }
        let pattern = #"\A\[\["[a-f0-9]{2,512}",(?:"[a-f0-9]{2,512}"|null)\],[1-9][0-9]*\]\z"#
        return text.range(of: pattern, options: .regularExpression) != nil
    }

    static func validKey(_ key: String) -> Bool {
        key.utf8.count == 43 && key.range(of: #"\A[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]\z"#,
                                         options: .regularExpression) != nil
    }

    /// Gate the response by document identity before any bytes reach WebKit.
    /// The shared JS validator then checks the geometry, colors and item IDs.
    static func snapshot(_ data: Data, fingerprint: String) -> String? {
        guard data.count <= maxBytes, fingerprint.utf8.count == 64,
              fingerprint.range(of: #"\A[a-f0-9]{64}\z"#, options: .regularExpression) != nil,
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              root.count == 3, let version = root["version"] as? Int, version >= 0,
              let items = root["items"] as? [Any], items.count <= 100 else { return nil }
        let empty = root["fingerprint"] is NSNull && version == 0 && items.isEmpty
        guard empty || (root["fingerprint"] as? String) == fingerprint else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
