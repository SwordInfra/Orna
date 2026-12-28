import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif
import XCTest
@testable import OrnaCore

// Use URLProtocol for complete fixture responses, including an inconsistent
// Content-Length that a real HTTP stack may reject before delivering the body.
private final class PDFProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        var status = 200
        var headers = [String: String]()
        var chunks = ["%P", "DF-1.7"]
        switch url.lastPathComponent {
        case "content":
            let key = url.deletingLastPathComponent().lastPathComponent
            let probe = request.httpMethod == "HEAD"
            if request.value(forHTTPHeaderField: "Authorization") != "Bearer access" ||
                request.value(forHTTPHeaderField: "X-Orna-Reset-Version") != "7" ||
                request.value(forHTTPHeaderField: "X-Orna-Record-Created-At") != "11" {
                status = 403
            } else if probe && key == "legacy" { status = 405 }
            headers["X-Orna-File-Version"] = probe && key == "changed" ? "replacement" : "original"
            headers["Content-Length"] = "8"
            chunks = probe ? [] : ["%PDF-new"]
        case "versioned":
            headers["X-Orna-File-Version"] = "original"
            headers["Content-Length"] = "8"
        case "understated":
            headers["Content-Length"] = "8"
            chunks.append("!")
        case "missing":
            status = 404
            chunks = [#"{"error":"pdf_missing"}"#]
        case "redirect":
            status = 302
            headers["Location"] = "https://example.org/other"
        case "malformed", "html":
            headers["Content-Type"] = url.lastPathComponent == "html" ? "text/html" : "application/pdf"
            chunks = ["not PDF"]
        default:
            headers["Content-Length"] = "8"
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        for chunk in chunks { client?.urlProtocol(self, didLoad: Data(chunk.utf8)) }
        client?.urlProtocolDidFinishLoading(self)
    }
}

// Apple URLProtocol may buffer an unfinished synthetic response. Use real
// loopback HTTP for partial transfers. The server deliberately never sends
// EOF, so a timeout cannot satisfy any of the cancellation/limit assertions.
private struct HangingResponse {
    let url: URL

    // One endpoint per test. The only blocking I/O runs off the Swift
    // executor and is time-bounded, even if the client never connects.
    init(knownLength: Bool = false) throws {
        #if canImport(Darwin)
        let stream = SOCK_STREAM
        #else
        let stream = Int32(SOCK_STREAM.rawValue)
        #endif
        let listener = socket(AF_INET, stream, 0)
        guard listener >= 0 else { throw URLError(.cannotConnectToHost) }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        #if canImport(Darwin)
        address.sin_len = UInt8(length)
        #endif
        let ready = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(listener, $0, length) == 0 && listen(listener, 1) == 0 &&
                    getsockname(listener, $0, &length) == 0
            }
        }
        guard ready, let base = URL(string: "http://127.0.0.1:\(UInt16(bigEndian: address.sin_port))/") else {
            close(listener)
            throw URLError(.cannotConnectToHost)
        }
        url = base
        DispatchQueue.global().async {
            defer { close(listener) }
            guard Self.readable(listener) else { return }
            let client = accept(listener, nil, nil)
            guard client >= 0 else { return }
            defer { close(client) }
            #if canImport(Darwin)
            var enabled: Int32 = 1
            setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &enabled, socklen_t(MemoryLayout<Int32>.size))
            let flags: Int32 = 0
            #else
            let flags = Int32(MSG_NOSIGNAL)
            #endif
            var request = [UInt8](repeating: 0, count: 8192)
            guard Self.readable(client), recv(client, &request, request.count, 0) > 0 else { return }
            // Darwin may withhold the response callback until some bytes
            // arrive. Supply a prefix smaller than the known-length budget
            // and keep the connection open. Only the header can reject it.
            let length = knownLength ? "Content-Length: 1048577\r\n" : ""
            let headers = "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nX-Content-Type-Options: nosniff\r\n" +
                          "Connection: close\r\n" + length + "\r\n"
            var response = Data(headers.utf8)
            response.append(Data("%PDF-1.7".utf8))
            response.append(Data(count: 8192))
            response.withUnsafeBytes { bytes in
                var offset = 0
                while offset < bytes.count {
                    let n = send(client, bytes.baseAddress!.advanced(by: offset), bytes.count - offset, flags)
                    guard n > 0 else { return }
                    offset += n
                }
            }
            // Leave the response unfinished until the client closes it.
            _ = Self.readable(client)
        }
    }

    private static func readable(_ fd: Int32) -> Bool {
        var event = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        return poll(&event, 1, 8000) > 0
    }
}

final class PDFDownloadTests: XCTestCase {
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: folder.path) {
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), [])
            try FileManager.default.removeItem(at: folder)
        }
    }

    private func fetch(_ path: String, cloud: Bool = false, server: HangingResponse? = nil,
                       progress: @escaping @Sendable (Int64, Int64?) -> Void = { _, _ in }) async throws -> URL {
        let config = URLSessionConfiguration.ephemeral
        if server == nil { config.protocolClasses = [PDFProtocol.self] }
        config.timeoutIntervalForResource = 6
        let base = try server?.url ?? XCTUnwrap(URL(string: "https://example.org/"))
        let request = URLRequest(url: base.appendingPathComponent(path))
        return try await PDFDownload.fetch(request, cloud: cloud, configuration: config, directory: folder,
                                            limit: path == "cancel" || path == "known" ? 1_048_576 : 8, progress: progress).file
    }

    func testOnlyAFreshlyAuthorizedMatchingObjectCanSkipDownload() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PDFProtocol.self]
        let service = MobileService(configuration: config)
        let auth = Credential(accessToken: "access", refreshToken: "refresh", deviceId: "device", expiresAt: 1,
                              user: AccountUser(id: "user", name: "", email: ""), plan: "pro", resetVersion: 7)
        let cached = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: cached) }
        try Data("%PDF-old".utf8).write(to: cached)
        let candidate = PDFCandidate(file: cached, bytes: 8, checksum: try XCTUnwrap(PDFCopy.checksum(of: cached)))
        for key in ["match", "changed", "legacy", "damaged"] {
            if key == "damaged" { try Data("%PDF-bad".utf8).write(to: cached) }
            let row = LibraryRow(fileVersion: "original", key: key, title: "Book", source: "local_pdf",
                                 createdAt: 11, revision: 1, stored: true, cover: false)
            let book = Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
            let copy = try await service.pdf(.cloud, book: book, session: auth, cached: candidate)
            defer { try? FileManager.default.removeItem(at: copy.file) }
            XCTAssertNotEqual(copy.file, cached)
            XCTAssertEqual(try Data(contentsOf: copy.file), Data((key == "match" ? "%PDF-old" : "%PDF-new").utf8))
        }
    }

    func testCacheRequiresTheExpectedCloudVersionOnBothResponses() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PDFProtocol.self]
        let url = URL(string: "https://example.org/versioned")!
        for (name, cloud, version, reusable) in [("versioned", true, "original", true),
                                                 ("versioned", true, "replaced", false),
                                                 ("versioned", false, "original", false),
                                                 ("valid", true, "original", false)] {
            let request = URLRequest(url: url.deletingLastPathComponent().appendingPathComponent(name))
            let copy = try await PDFDownload.fetch(request, cloud: cloud, configuration: config,
                                                  directory: folder, version: version) { _, _ in }
            defer { try? FileManager.default.removeItem(at: copy.file) }
            XCTAssertEqual(copy.checksum != nil, reusable)
        }
        for (status, version, size, usable) in [(200, "original", 8, true), (200, "replaced", 8, false),
                                                (200, "original", 7, false), (405, "original", 8, false),
                                                (403, "original", 8, false), (200, "", 8, false)] {
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil,
                headerFields: ["Content-Length": String(size), "X-Orna-File-Version": version])!
            XCTAssertEqual(MobileService.validates(response, version: "original", bytes: 8), usable)
        }
    }

    func testStopsWithAndWithoutAnAnnouncedLength() async throws {
        for name in ["known", "unknown", "understated"] {
            let server = name == "understated" ? nil : try HangingResponse(knownLength: name == "known")
            do {
                let transfer = Task {
                    try await fetch(name, server: server) { _, _ in
                        if name == "known" { XCTFail("Started writing a declared oversized file") }
                    }
                }
                let timeout = Task {
                    try await Task.sleep(for: .seconds(3))
                    transfer.cancel()
                }
                defer { timeout.cancel() }
                _ = try await transfer.value
                XCTFail("Accepted oversized PDF")
            } catch let error as ServiceError {
                XCTAssertEqual(error.error, "pdf_too_large")
            }
        }
    }

    func testAcceptsExactLimitWithSplitHeaderAndReportsProgress() async throws {
        let finished = expectation(description: "Exact size reported")
        let file = try await fetch("valid") { bytes, total in
            if bytes == 8 && total == 8 { finished.fulfill() }
        }
        defer { try? FileManager.default.removeItem(at: file) }
        await fulfillment(of: [finished], timeout: 1)
        XCTAssertEqual(try Data(contentsOf: file), Data("%PDF-1.7".utf8))
    }

    func testCancellationClosesAPartialFile() async throws {
        let server = try HangingResponse()
        let started = expectation(description: "Received bytes with unknown length")
        let task = Task {
            try await fetch("cancel", server: server) { bytes, total in
                if bytes > 0 && total == nil { started.fulfill() }
            }
        }
        await fulfillment(of: [started], timeout: 2)
        task.cancel()
        do {
            _ = try await task.value
            XCTFail("Delivered a cancelled file")
        } catch is CancellationError {
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .cancelled)
        }
    }

    func testOnlyTrustsCloudErrorsAndRejectsNonPDFResponses() async throws {
        for (path, cloud, code) in [("missing", true, "pdf_missing"), ("missing", false, "source_unavailable"),
                                    ("redirect", false, "source_unavailable"), ("malformed", true, "invalid_pdf"),
                                    ("html", false, "source_unavailable"), ("malformed", false, "invalid_pdf")] {
            do {
                _ = try await fetch(path, cloud: cloud)
                XCTFail("Accepted invalid response")
            } catch let error as ServiceError {
                XCTAssertEqual(error.error, code)
            }
        }
    }
}
