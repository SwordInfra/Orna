import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrnaCore

private final class RangeProtocol: URLProtocol {
    static let first = Data("%PDF-".utf8) + Data(count: 1_048_571)
    static let tail = Data("tail".utf8)
    static let whole = Data("%PDF-whole".utf8)
    private static let lock = NSLock()
    private static var log: [String: [URLRequest]] = [:]

    static func requests(_ name: String) -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return log[name] ?? []
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let cloud = url.lastPathComponent == "content"
        let name = cloud ? url.deletingLastPathComponent().lastPathComponent : url.lastPathComponent
        Self.lock.lock()
        Self.log[name, default: []].append(request)
        let count = Self.log[name]!.count
        Self.lock.unlock()
        let range = request.value(forHTTPHeaderField: "Range")
        let initial = range == "bytes=0-1048575"
        var headers = cloud ? ["X-Orna-File-Version": "original", "Cache-Control": "private, no-store"]
                            : ["ETag": "\"v1\""]
        var status = 206
        var body = initial ? Self.first : Self.tail
        if name == "denied" && count > 1 {
            status = 403
            body = Data(#"{"error":"pdf_storage_not_entitled"}"#.utf8)
        } else if request.httpMethod == "HEAD" {
            status = 200
            body = Data()
            headers["Content-Length"] = "1048580"
        } else if request.value(forHTTPHeaderField: "If-None-Match") == "\"v1\"" {
            status = 304
            body = Data()
        } else if range == nil || name == "full" || (!initial && name == "ignored") {
            status = 200
            body = Self.whole
        } else {
            headers["Content-Range"] = initial ? "bytes 0-1048575/1048580" : "bytes 1048576-1048579/1048580"
            switch name {
            case "weak": headers["ETag"] = "W/\"v1\""
            case "private": headers["Cache-Control"] = "private, NO-STORE"
            case "offset": headers["Content-Range"] = "bytes 1-1048576/1048580"
            case "oversized": headers["Content-Range"] = "bytes 0-1048575/1073741825"
            case "encoding": headers["Content-Encoding"] = "br"
            case "short": body.removeLast()
            case "changed" where !initial: headers["ETag"] = "\"v2\""
            case "cloud-changed" where !initial: headers["X-Orna-File-Version"] = "replacement"
            case "total" where !initial: headers["Content-Range"] = "bytes 1048576-1048578/1048579"; body.removeLast()
            default: break
            }
        }
        if !body.isEmpty && name != "short" { headers["Content-Length"] = String(body.count) }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if request.httpMethod != "HEAD", !body.isEmpty { client?.urlProtocol(self, didLoad: body) }
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class PDFRangeTests: XCTestCase {
    private let user = AccountUser(id: UUID().uuidString, name: "", email: "")
    private func auth(_ token: String = "access", reset: Int = 7) -> Credential {
        Credential(accessToken: token, refreshToken: "refresh", deviceId: "device", expiresAt: 1,
                   user: user, plan: "pro", resetVersion: reset)
    }

    private func open(_ name: String, cloud: Bool = false) async throws -> PDFCopy {
        let url = URL(string: "https://example.org/" + name)!
        let row = LibraryRow(fileVersion: "original", key: name, title: "Book", source: "online_pdf",
                             url: url.absoluteString, createdAt: 11, revision: 1, stored: true, cover: false)
        let book = Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RangeProtocol.self]
        let service = MobileService(configuration: config)
        let copy = try await service.pdf(cloud ? .cloud : .origin(url), book: book, session: auth(), cached: nil)
        addTeardownBlock { try? FileManager.default.removeItem(at: copy.file) }
        return copy
    }

    func testOriginRevalidatesOnceAndReusesBothVerifiedBlocks() async throws {
        let copy = try await open("origin")
        let ranges = try XCTUnwrap(copy.ranges)
        XCTAssertEqual(ranges.length, 1_048_580)
        XCTAssertNil(ranges.readAuthorized)
        XCTAssertNil(copy.checksum)
        let first = try await ranges.read(0)
        XCTAssertEqual(first, RangeProtocol.first)
        XCTAssertEqual(try Data(contentsOf: copy.file), first)
        XCTAssertEqual(RangeProtocol.requests("origin").count, 1)
        let tail = try await ranges.read(1)
        XCTAssertEqual(tail, RangeProtocol.tail)
        let reopened = try await open("origin")
        XCTAssertNotEqual(copy.file, reopened.file)
        let second = try XCTUnwrap(reopened.ranges)
        let hit = try await second.read(1)
        XCTAssertEqual(hit, tail)
        let requests = RangeProtocol.requests("origin")
        XCTAssertEqual(requests.compactMap { $0.value(forHTTPHeaderField: "Range") },
                       ["bytes=0-1048575", "bytes=1048576-1048579", "bytes=0-1048575"])
        XCTAssertEqual(requests.compactMap { $0.value(forHTTPHeaderField: "If-Match") }, ["\"v1\""])
        XCTAssertEqual(requests.last?.value(forHTTPHeaderField: "If-None-Match"), "\"v1\"")
        for request in requests {
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            XCTAssertNil(request.value(forHTTPHeaderField: "X-Orna-Reset-Version"))
            XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Encoding"), "identity")
        }
    }

    func testCloudCanRenewButCannotReadAcrossResetOrSkipHead() async throws {
        let copy = try await open("cloud", cloud: true)
        let read = try XCTUnwrap(copy.ranges?.readAuthorized)
        do { _ = try await read(1, auth(reset: 8)); XCTFail("Crossed reset") }
        catch is CancellationError {}
        let tail = try await read(1, auth("renewed"))
        XCTAssertEqual(tail, RangeProtocol.tail)
        let second = try await open("cloud", cloud: true)
        let ranges = try XCTUnwrap(second.ranges)
        let hit = try await ranges.read(1)
        XCTAssertEqual(hit, tail)
        let requests = RangeProtocol.requests("cloud")
        XCTAssertEqual(requests.compactMap(\.httpMethod), ["GET", "GET", "HEAD"])
        XCTAssertEqual(requests.compactMap { $0.value(forHTTPHeaderField: "Authorization") },
                       ["Bearer access", "Bearer renewed", "Bearer access"])
        XCTAssertTrue(requests.allSatisfy { $0.value(forHTTPHeaderField: "X-Orna-Record-Created-At") == "11" })
    }

    func testDenialDoesNotExposeCachedCloudData() async throws {
        _ = try await open("denied", cloud: true)
        do { _ = try await open("denied", cloud: true); XCTFail("Served stale copy") }
        catch let error as ServiceError { XCTAssertEqual(error.error, "pdf_storage_not_entitled") }
    }

    func testWholeAndWeakValidatorFallbackAndNoStore() async throws {
        for name in ["full", "weak"] {
            let copy = try await open(name)
            XCTAssertNil(copy.ranges)
            XCTAssertEqual(try Data(contentsOf: copy.file), RangeProtocol.whole)
        }
        XCTAssertEqual(RangeProtocol.requests("full").count, 1)
        let cached = try await open("full")
        XCTAssertEqual(try Data(contentsOf: cached.file), RangeProtocol.whole)
        XCTAssertEqual(RangeProtocol.requests("full").count, 2)
        XCTAssertEqual(RangeProtocol.requests("full").last?.value(forHTTPHeaderField: "If-None-Match"), "\"v1\"")
        XCTAssertEqual(RangeProtocol.requests("weak").count, 2)
        XCTAssertNil(RangeProtocol.requests("weak").last?.value(forHTTPHeaderField: "Range"))
        _ = try await open("private")
        _ = try await open("private")
        XCTAssertNil(RangeProtocol.requests("private").last?.value(forHTTPHeaderField: "If-None-Match"))
    }

    func testInvalidExtentsAndChangedResponsesFailClosed() async throws {
        for name in ["offset", "short", "oversized", "encoding"] {
            do { _ = try await open(name); XCTFail(name) }
            catch let error as ServiceError {
                XCTAssertEqual(error.error, name == "oversized" ? "pdf_too_large" : "invalid_pdf")
            }
            XCTAssertEqual(RangeProtocol.requests(name).count, 1)
        }
        for name in ["changed", "cloud-changed", "ignored", "total"] {
            let copy = try await open(name, cloud: name == "cloud-changed")
            let ranges = try XCTUnwrap(copy.ranges)
            do { _ = try await ranges.read(1); XCTFail(name) }
            catch let error as ServiceError { XCTAssertEqual(error.error, name == "ignored" ? "invalid_pdf" : "pdf_changed") }
            XCTAssertEqual(RangeProtocol.requests(name).count, 2)
        }
    }
}
