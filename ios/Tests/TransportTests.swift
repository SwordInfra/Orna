import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import OrnaCore
final class TransportTests: XCTestCase {
    func testIsolatesWebsiteSessionFromPDFOrigin() throws {
        let req = try MobileService.request("pdf/doc/content", token: "example", version: 7, created: 11)
        XCTAssertEqual(req.url?.absoluteString, "https://swordlab.dev/api/orna/v1/pdf/doc/content")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer example")
        XCTAssertNil(req.value(forHTTPHeaderField: "X-Orna-Mobile-Version"))
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Orna-Reset-Version"), "7")
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Orna-Record-Created-At"), "11")
        XCTAssertThrowsError(try MobileService.request("../../settings", token:"example"))
        XCTAssertThrowsError(try MobileService.request("https://example.org/", token:"example"))
        let src = MobileService.externalRequest(URL(string:"https://example.org/book.pdf")!)
        XCTAssertNil(src.value(forHTTPHeaderField:"Authorization"))
        XCTAssertNil(src.value(forHTTPHeaderField: "X-Orna-Mobile-Version"))
        XCTAssertFalse(src.httpShouldHandleCookies)
    }
    func testSharedLibraryAndBoundProgress() throws {
        let query = ShelfQuery(after: 7, since: 12, scope: "library-web")
        let request = try MobileService.request("library/list", token: "t", version: 1, body: Wire.encode(query))
        XCTAssertEqual(request.url?.path, "/api/orna/v1/library/list")
        XCTAssertEqual(request.httpMethod, "POST")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
        XCTAssertEqual(body["view"] as? String, "shelf")
        XCTAssertEqual(body["after"] as? Int, 7)
        XCTAssertEqual(body["since"] as? Int, 12)
        XCTAssertNil(body["key"])
        let change = Change(key: "book", createdAt: 11, page: 2, operationAt: 14, baseRevision: 1)
        let write = ProgressWrite(key: "position", deviceId: "device", change: change)
        let data = try Wire.encode(["changes": [write]])
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: [[String: Any]]])
        let first = try XCTUnwrap(payload["changes"]?.first)
        XCTAssertEqual(first["key"] as? String, "position")
        XCTAssertEqual(first["record_key"] as? String, "book")
        XCTAssertEqual(first["device_id"] as? String, "device")
        XCTAssertEqual(first["created_at"] as? Int, 11)
        XCTAssertEqual(first["mutation_id"] as? String, change.mutationId)
    }

    func testSessionAndRotation() throws {
        let sample = Data("""
        {"access_token":"a","refresh_token":"b","device_id":"d","expires_at":1234,"user":{"id":"j","name":"J","email":"j@example.org"},"plan":"plus","reset_version":2}
        """.utf8)
        let session = try Wire.decode(Credential.self,sample)
        XCTAssertEqual(session.deviceId, "d")
        XCTAssertEqual(session.resetVersion, 2)
        let rotation = Rotation.propose(session)
        XCTAssertEqual(rotation.nextAccessToken.count,43)
        XCTAssertNotEqual(rotation.nextAccessToken,rotation.nextRefreshToken)
        XCTAssertNotNil(rotation.nextRefreshToken.range(of: "^[a-zA-Z0-9_-]{43}$",options:.regularExpression))
    }
}
