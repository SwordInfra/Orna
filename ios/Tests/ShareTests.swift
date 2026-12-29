import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import OrnaCore

final class ShareTests: XCTestCase {
    func testWebRecordsNeverReachPDFReaderOrProgressIndex() throws {
        let page = try Wire.decode(LibraryPage.self, Data("""
        {"plan":"plus","sync_local_pdfs":false,"online_pdf_preference":"source","reset_version":0,
         "records":[{"key":"web","source":"web","url":"https://example.org/article","title":"文章",
         "created_at":22,"revision":0,"stored":false,"cover":false}],
         "shelf_scope":"library-web","shelf_version":2,"catalog_cursor":10,"next_cursor":10,"has_more":false}
        """.utf8))
        let web = try XCTUnwrap(page.books.first)
        XCTAssertEqual(web.webURL?.host, "example.org")
        XCTAssertTrue(web.sources.isEmpty)
        XCTAssertNil(web.unavailableReason)
        XCTAssertNil(Book.resumeCandidate(in: [web]))
        let checkpoint = try XCTUnwrap(ShelfCheckpoint(page, books: [web.id: web]))
        XCTAssertEqual(checkpoint.query, ShelfQuery(after: 10, since: 2, scope: "library-web"))
        var previous = page
        previous.shelfScope = "library"
        previous.delta = true
        previous.catalogChanges = 1
        previous.removedKeys = []
        previous.progressHints = []
        XCTAssertNil(checkpoint.lookups(for: previous))
    }

    func testURLsKeepQueryAndRejectNonWebSchemesAndCredentials() throws {
        let raw = "https://example.org/download?file=42#page=12"
        let url = try XCTUnwrap(SharedItem.link(raw))
        let item = try SharedItem.online(url, title: "研究报告", pdf: true, at: 101)
        let request = try MobileService.shareRequest(item, token: "token", reset: 5)
        XCTAssertEqual(request.url?.absoluteString, "https://swordlab.dev/api/orna/v1/library/push")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Reset-Version"), "5")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Create-Only"), "1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer token")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        let changes = try XCTUnwrap(body["changes"] as? [[String: Any]])
        XCTAssertEqual(changes.count, 1)
        let change = try XCTUnwrap(changes.first)
        XCTAssertEqual(change["base_revision"] as? Int, 0)
        let payload = try XCTUnwrap(change["payload"] as? [String: Any])
        XCTAssertEqual(payload["source"] as? String, "online_pdf")
        XCTAssertEqual(payload["created_at"] as? Int, 101)
        XCTAssertEqual(payload["url"] as? String, "https://example.org/download?file=42")
        XCTAssertTrue(payload["local_id"] is NSNull)
        XCTAssertEqual(payload["reading_status"] as? String, "unread")
        XCTAssertEqual(try SharedItem.online(url, title: "", pdf: false, at: 12).url, raw)
        for raw in ["file:///tmp/doc.pdf", "data:application/pdf,abc", "javascript:alert(1)",
                    "https://user:pass@example.org/", "https://swordlab.dev/orna/pdf/key",
                    "https://example.com/file?X-Amz-Signature=secret", "not a link"] {
            XCTAssertNil(SharedItem.link(raw), raw)
        }
        let http = try XCTUnwrap(SharedItem.link("http://example.org/a.pdf"))
        XCTAssertThrowsError(try SharedItem.online(http, title: "Book", pdf: true, at: 10))
        XCTAssertEqual(try SharedItem.online(http, title: "News", pdf: false, at: 10).source, .web)
    }

    func testPendingItemCannotBeOverwrittenOrDeliveredToAnotherAccountOrGeneration() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let inbox = ShareInbox(root: root)
        func owner(_ user: String, _ reset: Int = 1, _ device: String = "phone") -> ShareOwner {
            ShareOwner(Credential(accessToken: "secret", refreshToken: "refresh", deviceId: device,
                expiresAt: 0, user: .init(id: user, name: "", email: ""), plan: "pro", resetVersion: reset))
        }
        let account = owner("a")
        let url = try XCTUnwrap(SharedItem.link("https://example.org/"))
        let item = try SharedItem.online(url, title: "Example", pdf: false, at: 80)
        for changed in [owner("b"), owner("a", 2), owner("a", 1, "pad")] {
            try inbox.enqueue(item, file: nil, owner: account)
            XCTAssertThrowsError(try inbox.enqueue(item, file: nil, owner: account))
            XCTAssertNil(try inbox.next(for: changed))
            XCTAssertNil(try inbox.next(for: account))
        }
        let file = root.appendingPathComponent("input.pdf")
        try Data("%PDF-1.6\n%%EOF".utf8).write(to: file)
        try inbox.enqueue(.pdf(title: "测试", at: 120), file: file, owner: account)
        try FileManager.default.removeItem(at: file)
        let first = try XCTUnwrap(inbox.next(for: account))
        try SharedItem.validatePDF(XCTUnwrap(inbox.file(for: first)))
        let firstURL = try XCTUnwrap(inbox.file(for: first))
        inbox.remove(first)
        let secondAccount = owner("b")
        try Data("%PDF-1.7\nOther\n%%EOF".utf8).write(to: file)
        try inbox.enqueue(.pdf(title: "Other", at: 121), file: file, owner: secondAccount)
        let second = try XCTUnwrap(inbox.next(for: secondAccount))
        XCTAssertNotEqual(inbox.file(for: second), firstURL)
        XCTAssertFalse(FileManager.default.fileExists(atPath: firstURL.path))
        inbox.remove(first)
        XCTAssertEqual(try inbox.next(for: secondAccount)?.id, second.id)
        inbox.remove(second)
        try inbox.enqueue(item, file: nil, owner: account)
        inbox.remove(first)
        XCTAssertEqual(try inbox.next(for: account)?.item.title, "Example")
    }

    func testPDFUploadAndAuthorizationBoundaries() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        try Data("<html>no</html>".utf8).write(to: file)
        XCTAssertThrowsError(try SharedItem.validatePDF(file))
        try Data("%PDF-1.7\ntext\n%%EOF\n".utf8).write(to: file)
        try SharedItem.validatePDF(file)
        let item = SharedItem.pdf(title: "报告 1", at: 55)
        XCTAssertThrowsError(try MobileService.shareRequest(item, token: "token", reset: 4))
        #if canImport(CryptoKit)
        let key = try MobileService.localKey(file: file, user: "a")
        XCTAssertEqual(key, try MobileService.localKey(file: file, user: "a"))
        XCTAssertNotEqual(key, try MobileService.localKey(file: file, user: "b"))
        #else
        let key = String(repeating: "A", count: 43)
        #endif
        let request = try MobileService.shareRequest(item, token: "token", reset: 4, localKey: key)
        XCTAssertEqual(request.url?.path, "/api/orna/v1/pdf/\(key)")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Create-Only"), "1")
        XCTAssertNil(request.httpBody)
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/pdf")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Title")?.removingPercentEncoding, "报告 1")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Record-Created-At"), "55")
        XCTAssertThrowsError(try item.checkFileAccess(plan: "plus", sync: true))
        XCTAssertThrowsError(try item.checkFileAccess(plan: "pro", sync: false))
        try item.checkFileAccess(plan: "pro", sync: true)
        let handle = try FileHandle(forWritingTo: file)
        try handle.truncate(atOffset: UInt64(SharedItem.maxBytes))
        try SharedItem.validatePDF(file)
        try handle.truncate(atOffset: UInt64(SharedItem.maxBytes + 1))
        try handle.close()
        XCTAssertThrowsError(try SharedItem.validatePDF(file)) { error in
            XCTAssertEqual((error as? ServiceError)?.error, "pdf_too_large")
        }
        let alias = file.appendingPathExtension("alias")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: file)
        defer { try? FileManager.default.removeItem(at: alias) }
        XCTAssertThrowsError(try SharedItem.validatePDF(alias)) { error in
            XCTAssertEqual((error as? ServiceError)?.error, "invalid_pdf")
        }
    }
}
