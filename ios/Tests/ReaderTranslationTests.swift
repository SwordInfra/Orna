import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrnaCore

// Intercept every scheme and reject any request outside the two fixed routes.
private final class TranslationProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let auth = request.value(forHTTPHeaderField: "Authorization")
        let version = request.value(forHTTPHeaderField: "X-Orna-Reset-Version")
        XCTAssertEqual(version, url.host == "swordlab.dev" ? "7" : nil)
        var status = 200
        let body: String
        switch (url.absoluteString, request.httpMethod, auth) {
        case ("https://swordlab.dev/api/orna/v1/translation/config", "GET", "Bearer account"):
            XCTAssertNil(request.httpBody)
            body = #"{"configured":true,"model":"fixture","api_key":"fixture-model-token","url":"https://invalid.test/"}"#
        case ("https://swordlab.dev/api/orna/v1/translation/config", "GET", "Bearer missing"):
            body = #"{"configured":false}"#
        case ("https://swordlab.dev/api/orna/v1/translation/config", "GET", "Bearer offline"):
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        case ("https://swordlab.dev/api/orna/v1/translation/config", "GET", "Bearer expired"):
            status = 401
            body = #"{"error":"sign_in_required"}"#
        case ("https://swordlab.dev/api/orna/v1/translation/config", "GET", "Bearer reset"):
            status = 409
            body = #"{"error":"reading_reset_required"}"#
        case ("https://swordlab.dev/api/orna/v1/translation/config", "GET", "Bearer stale"):
            body = #"{"configured":true,"model":"fixture","api_key":"expired-fixture-key"}"#
        case ("https://api.deepseek.com/chat/completions", "POST", "Bearer expired-fixture-key"):
            status = 401
            body = #"{"error":"private provider detail"}"#
        case ("https://swordlab.dev/api/orna/v1/translation/config", "GET", "Bearer redirected"):
            status = 307
            body = #"{"error":"untrusted detail"}"#
        case ("https://api.deepseek.com/chat/completions", "POST", "Bearer fixture-model-token"):
            XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
            body = #"{"choices":[{"finish_reason":"stop","message":{"content":"  译文  "}}]}"#
        default:
            XCTFail("Unexpected route, method or credential")
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let reply = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [:])!
        client?.urlProtocol(self, didReceive: reply, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class ReaderTranslationTests: XCTestCase {
    private let provider = URL(string: "https://api.deepseek.com/chat/completions")!
    private let token = "fixture-model-token"

    func testOnlySelectedTextAndFixedProviderAreUsed() throws {
        let text = "  Only this.\n保留段落。"
        for (target, language) in ["en": "English", "zh-CN": "Simplified Chinese",
                                    "zh-TW": "Traditional Chinese", "ja": "Japanese"] {
            let selection = try ReaderTranslation(text, target: target)
            let request = try selection.request(using: .init(configured: true, apiKey: token, model: "test:v4"))
            XCTAssertEqual(request.url, provider)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertFalse(request.httpShouldHandleCookies)
            XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
            let data = try XCTUnwrap(request.httpBody)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(Set(body.keys), ["messages","model","thinking","stream","max_tokens"])
            let messages = try XCTUnwrap(body["messages"] as? [[String: String]])
            XCTAssertEqual(messages.count, 2)
            XCTAssertTrue(messages[0]["content"]?.contains("into \(language).") == true)
            XCTAssertEqual(messages[1], ["role":"user","content":text])
            XCTAssertFalse(String(decoding: data, as: UTF8.self).contains(token))
        }
        XCTAssertEqual(ReaderTranslation.settingsURL.absoluteString, "https://swordlab.dev/console/orna/reading/#ai-model")
    }

    func testInvalidInputOrConfigurationCannotProduceARequest() throws {
        let limit = String(repeating: "📚", count: 3000)
        XCTAssertThrowsError(try ReaderTranslation(limit + "x", target: "en"))
        XCTAssertThrowsError(try ReaderTranslation(" \n", target: "en"))
        XCTAssertThrowsError(try ReaderTranslation("word", target: "auto"))
        let selection = try ReaderTranslation(limit, target: "en")
        let invalid: [ReaderTranslation.Settings] = [
            .init(configured: false, apiKey: token, model: "test"),
            .init(configured: true, apiKey: nil, model: "test"),
            .init(configured: true, apiKey: token + "\n", model: "test"),
            .init(configured: true, apiKey: token, model: "https://invalid.test/")
        ]
        for settings in invalid {
            XCTAssertThrowsError(try selection.request(using: settings)) {
                XCTAssertEqual($0 as? ReaderTranslation.Failure, .notConfigured)
            }
        }
    }

    func testProviderFailuresAreRedactedAndIncompleteResponsesRejected() {
        let cases: [Int: ReaderTranslation.Failure] = [400: .model, 401: .invalidKey, 402: .balance,
                                                       404: .model, 429: .rateLimited, 307: .unavailable, 500: .unavailable]
        for (status, failure) in cases {
            let response = HTTPURLResponse(url: provider, statusCode: status, httpVersion: nil, headerFields: nil)!
            XCTAssertThrowsError(try ReaderTranslation.result(Data("untrusted detail".utf8), response)) {
                XCTAssertEqual($0 as? ReaderTranslation.Failure, failure)
            }
        }
        let ok = HTTPURLResponse(url: provider, statusCode: 200, httpVersion: nil, headerFields: nil)!
        for body in ["{}", #"{"choices":[{"finish_reason":"length","message":{"content":"partial"}}]}"#,
                     #"{"choices":[{"finish_reason":"stop","message":{"content":"  "}}]}"#] {
            XCTAssertThrowsError(try ReaderTranslation.result(Data(body.utf8), ok))
        }
    }

    @MainActor func testSharedConfigAndSeparateModelCredentialWithSessionChecks() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [TranslationProtocol.self]
        let service = MobileService(configuration: config)
        let selection = try ReaderTranslation("sample", target: "zh-CN")
        var checks = 0
        let result = try await service.translate(selection, token: "account", version: 7) { checks += 1 }
        XCTAssertEqual(checks, 3)
        XCTAssertEqual(result, "译文")
        for (token, expected) in ["expired": "sign_in_required", "reset": "reading_reset_required"] {
            do {
                _ = try await service.translate(selection, token: token, version: 7) {}
                XCTFail("A rejected account grant cannot authorize a provider request")
            } catch let error as ServiceError { XCTAssertEqual(error.error, expected) }
        }
        for (token, failure) in ["missing": ReaderTranslation.Failure.notConfigured, "redirected": .unavailable,
                                 "offline": .unavailable, "stale": .invalidKey] {
            do {
                _ = try await service.translate(selection, token: token, version: 7) {}
                XCTFail("Configuration failure was ignored")
            } catch { XCTAssertEqual(error as? ReaderTranslation.Failure, failure) }
            let retried = try await service.translate(selection, token: "account", version: 7) {}
            XCTAssertEqual(retried, "译文", "retry must read fresh configuration without keeping the previous key")
        }
        for boundary in 1...3 {
            checks = 0
            do {
                _ = try await service.translate(selection, token: "account", version: 7) {
                    checks += 1
                    if checks == boundary { throw CancellationError() }
                }
                XCTFail("Expired reader session returned a result")
            } catch is CancellationError {
                XCTAssertEqual(checks, boundary)
            }
        }
    }
}
