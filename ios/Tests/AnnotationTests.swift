import Foundation
import XCTest
@testable import OrnaCore

final class AnnotationTests: XCTestCase {
    func testSharedEndpoint() throws {
        let auth = Credential(accessToken: "token", refreshToken: "secret", deviceId: "d", expiresAt: 1,
            user: AccountUser(id: "u", name: "Reader", email: "r@example.org"), plan: "pro", resetVersion: 3)
        let key = String(repeating: "A", count: 43)
        let row = LibraryRow(key: key, title: "book", source: "local_pdf", createdAt: 42,
                             revision: 9, stored: true, cover: false)
        var book = Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
        let request = try MobileService.annotationRequest(book, auth)
        XCTAssertEqual(request.url?.absoluteString, "https://swordlab.dev/api/orna/v1/annotations/" + key)
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertNil(request.httpBody)
        XCTAssertFalse(request.httpShouldHandleCookies)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer token")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Reset-Version"), "3")
        XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Record-Created-At"), "42")
        book.row.key = key + "?query"
        XCTAssertThrowsError(try MobileService.annotationRequest(book, auth))
        book.row.key = key
        book.row.stored = false
        XCTAssertThrowsError(try MobileService.annotationRequest(book, auth))
        book.row.source = "web"
        book.row.url = "https://example.org"
        XCTAssertThrowsError(try MobileService.annotationRequest(book, auth))
    }

    func testIdentityAndSnapshot() {
        let identity = #"[["abcdef",null],42000000]"#
        XCTAssertTrue(PDFAnnotations.validIdentity(identity, bytes: 42_000_000))
        XCTAssertFalse(PDFAnnotations.validIdentity(identity, bytes: 42))
        let large = #"[["abcdef",null],1073741824]"#
        XCTAssertTrue(PDFAnnotations.validIdentity(large, bytes: PDFRanges.maxBytes))
        XCTAssertFalse(PDFAnnotations.validIdentity(large, bytes: PDFRanges.chunkSize))
        XCTAssertFalse(PDFAnnotations.validIdentity(#"[["abcdef",null],1073741825]"#, bytes: PDFRanges.maxBytes + 1))
        XCTAssertTrue(PDFAnnotations.validIdentity(#"[["abcd","cafe"],42]"#, bytes: 42))
        XCTAssertFalse(PDFAnnotations.validIdentity(#"[["title",null],42]"#, bytes: 42))
        let fingerprint = String(repeating: "a", count: 64)
        func accepted(_ raw: String) -> Bool {
            PDFAnnotations.snapshot(Data(raw.utf8), fingerprint: fingerprint) != nil
        }
        XCTAssertTrue(accepted(#"{"version":0,"items":[],"fingerprint":null}"#))
        XCTAssertTrue(accepted(#"{"version":2,"items":[],"fingerprint":"\#(fingerprint)"}"#))
        XCTAssertFalse(accepted(#"{"version":1,"items":[],"fingerprint":null}"#))
        XCTAssertFalse(accepted(#"{"version":0,"items":[{}],"fingerprint":null}"#))
        XCTAssertFalse(accepted(#"{"version":0,"items":[],"fingerprint":"different"}"#))
        XCTAssertFalse(accepted(#"{"version":0,"items":[],"fingerprint":null,"token":"x"}"#))
        XCTAssertFalse(accepted(#"{"version":0,"items":[],"fingerprint":null}"# + String(repeating: " ", count: 32768)))
    }
}
