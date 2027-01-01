import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrnaCore

private final class ShareMIMEProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        XCTAssertEqual(request.httpMethod, "HEAD")
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertTrue(["/document", "/article", "/denied"].contains(url.path))
        let type = url.path == "/article" ? "text/html" : "application/pdf"
        let response = HTTPURLResponse(url: url, statusCode: url.path == "/denied" ? 403 : 200,
                                       httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class ShareShelvesTests: XCTestCase {
    func testLinkClassificationUsesMetadataOnlyForAmbiguousURLs() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ShareMIMEProtocol.self]
        let service = MobileService(configuration: config)
        for (path, expected) in [("file.PDF?x=1", true), ("index.html", false), ("document", true),
                                 ("article", false), ("denied", false)] {
            let url = try XCTUnwrap(URL(string: "https://example.org/" + path))
            let pdf = await service.isPDFLink(url)
            XCTAssertEqual(pdf, expected, path)
        }
    }

    let id = "11223344-1122-4455-8899-111122223333"
    let key = String(repeating: "A", count: 43)

    func testShelfSelectionAndCreateOnlyHeaders() throws {
        let catalog = try Wire.decode(ShareCatalog.self, Data("""
        {"reset_version":1,"shelves":[{"id":null,"name":"未分类","count":2},{"id":"\(id)","name":"阅读","count":4}],
        "existing":{"key":"\(key)","created_at":100,"title":"书目","category_id":"\(id)"}}
        """.utf8))
        XCTAssertEqual(catalog.selection.id, id)
        let url = try XCTUnwrap(URL(string: "https://example.org/read#start"))
        var book = try SharedItem.online(url, title: "书目", pdf: false, at: 103)
        book.selection = catalog.selection
        let request = try MobileService.shareRequest(book, token: "abc", reset: 1)
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Create-Only"), "1")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        let changes = try XCTUnwrap(body["changes"] as? [[String: Any]])
        let payload = try XCTUnwrap(changes.first?["payload"] as? [String: Any])
        XCTAssertEqual(payload["category_id"] as? String, id)
        XCTAssertNil(request.value(forHTTPHeaderField: "X-Orna-Category-Name"))

        var file = SharedItem.pdf(title: "论文", at: 103)
        file.selection = ShareSelection(id: id, name: "文献 & notes")
        let upload = try MobileService.shareRequest(file, token: "abc", reset: 1, localKey: key)
        XCTAssertEqual(upload.value(forHTTPHeaderField: "X-Orna-Category-ID"), id)
        XCTAssertEqual(upload.value(forHTTPHeaderField: "X-Orna-Category-Name")?.removingPercentEncoding, "文献 & notes")
        file.moving = catalog.existing
        XCTAssertThrowsError(try MobileService.shareRequest(file, token: "abc", reset: 1))
        file.selection = ShareSelection.none
        let restored = try JSONDecoder().decode(SharedItem.self, from: JSONEncoder().encode(file))
        XCTAssertFalse(restored.needsUpload)
        let move = try MobileService.shareRequest(restored, token: "abc", reset: 1)
        XCTAssertEqual(move.httpMethod, "POST")
        XCTAssertEqual(move.value(forHTTPHeaderField: "X-Orna-Record-Created-At"), "100")
        XCTAssertNil(move.value(forHTTPHeaderField: "X-Orna-Create-Only"))
        let command = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(move.httpBody)) as? [String: Any])
        let change = try XCTUnwrap((command["changes"] as? [[String: Any]])?.first)
        XCTAssertEqual(change["from_category_id"] as? String, id)
        XCTAssertTrue(change["category_id"] is NSNull)
        XCTAssertNil(change["payload"])
    }

    #if canImport(CryptoKit)
    func testLookupUsesAccountScopedKeysAndPreservesWebAnchors() throws {
        func lookup(_ suffix: String, _ user: String) throws -> [String: String] {
            try MobileService.shareLookup(XCTUnwrap(URL(string: "https://example.org/report.pdf?ref=abc" + suffix)), user: user)
        }
        let first = try lookup("#page=2", "a")
        let next = try lookup("#page=3", "a")
        XCTAssertEqual(first["web_key"], "2183nd5YvhJn_vlz5Osx7-6QeduOOmNqiILuEU8Yx_o")
        XCTAssertEqual(first["pdf_key"], "RDCR4tfW1qltnulYoKzyeXcfRrKdyJIluxRKJjVZz0o")
        XCTAssertNotEqual(first["web_key"], next["web_key"])
        XCTAssertEqual(first["pdf_key"], next["pdf_key"])
        XCTAssertNotEqual(first["pdf_key"], try lookup("#page=2", "b")["pdf_key"])
        XCTAssertFalse(first.values.contains(where: { $0.contains("example.org") }))
    }
    #endif
}
