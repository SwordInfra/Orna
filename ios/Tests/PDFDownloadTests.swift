import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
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
private final class HangingResponse {
    let url: URL
    private let process = Process()

    init() throws {
        let port = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", "--input-type=module", "-e", """
        import {createServer} from 'node:http';
        const server = createServer((req, res) => {
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          if (req.url === '/known') {
            res.setHeader('Content-Length', '9');
            res.flushHeaders();
          } else {
            res.write(Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(65536)]));
          }
        });
        server.listen(0, '127.0.0.1', () => console.log(server.address().port));
        setTimeout(() => process.exit(1), 20000).unref();
        """]
        process.standardOutput = port
        try process.run()
        let value = String(decoding: port.fileHandleForReading.availableData, as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard let number = UInt16(value), let base = URL(string: "http://127.0.0.1:\(number)/") else {
            if process.isRunning { process.terminate() }
            throw URLError(.cannotConnectToHost)
        }
        url = base
    }

    func stop() {
        if process.isRunning { process.terminate() }
        process.waitUntilExit()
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
                                            limit: path == "cancel" ? 1_048_576 : 8, progress: progress)
    }

    func testStopsWithAndWithoutAnAnnouncedLength() async throws {
        let server = try HangingResponse()
        defer { server.stop() }
        for name in ["known", "unknown", "understated"] {
            do {
                let transfer = Task { try await fetch(name, server: name == "understated" ? nil : server) }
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
        defer { server.stop() }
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
