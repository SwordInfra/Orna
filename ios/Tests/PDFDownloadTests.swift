import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrnaCore

// The oversized responses never finish. The client has to stop the transfer
// from the headers or the first oversized chunk, not at EOF.
private final class PDFProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        var status = 200
        var headers = [String: String]()
        var chunks = ["%P", "DF-1.7"]
        var finish = true
        switch url.lastPathComponent {
        case "known":
            headers["Content-Length"] = "9"
            chunks = []
            finish = false
        case "unknown", "understated":
            if url.lastPathComponent == "understated" { headers["Content-Length"] = "8" }
            chunks.append("!")
            finish = false
        case "cancel":
            finish = false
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
        if finish { client?.urlProtocolDidFinishLoading(self) }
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

    private func fetch(_ path: String, cloud: Bool = false,
                       progress: @escaping @Sendable (Int64, Int64?) -> Void = { _, _ in }) async throws -> URL {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PDFProtocol.self]
        config.timeoutIntervalForResource = 3
        let request = URLRequest(url: try XCTUnwrap(URL(string: "https://example.org/" + path)))
        return try await PDFDownload.fetch(request, cloud: cloud, configuration: config, directory: folder,
                                            limit: 8, progress: progress)
    }

    func testStopsWithAndWithoutAnAnnouncedLength() async throws {
        for name in ["known", "unknown", "understated"] {
            do {
                let transfer = Task { try await fetch(name) }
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

    func testCancellationClosesAPartialFile() async {
        let started = expectation(description: "Received bytes with unknown length")
        let task = Task {
            try await fetch("cancel") { bytes, total in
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
