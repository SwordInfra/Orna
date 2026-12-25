import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import OrnaCore
final class TransportTests: XCTestCase {
    func testIsolatesWebsiteSessionFromPDFOrigin() throws {
        let req = try MobileService.request("pdf/doc/content", token: "example", version: 7, created: 11)
        XCTAssertEqual(req.url?.absoluteString, "https://swordlab.dev/api/orna/v1/mobile/pdf/doc/content")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer example")
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Orna-Mobile-Version"), "2")
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Orna-Reset-Version"), "7")
        XCTAssertEqual(req.value(forHTTPHeaderField: "X-Orna-Record-Created-At"), "11")
        XCTAssertThrowsError(try MobileService.request("../../settings", token:"example"))
        XCTAssertThrowsError(try MobileService.request("https://example.org/", token:"example"))
        let src = MobileService.externalRequest(URL(string:"https://example.org/book.pdf")!)
        XCTAssertNil(src.value(forHTTPHeaderField:"Authorization"))
        XCTAssertNil(src.value(forHTTPHeaderField: "X-Orna-Mobile-Version"))
        XCTAssertFalse(src.httpShouldHandleCookies)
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
