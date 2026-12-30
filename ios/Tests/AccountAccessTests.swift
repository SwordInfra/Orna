import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrnaCore

// Catch every route. The test session must never register, sign in or send mail.
private class AccountProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    func reply(_ path: String) -> (Int, String) {
        switch path {
        case "/api/products/orna/admission/v1/config": return (200, #"{"mode":"waitlist"}"#)
        case "/api/products/orna/admission/v1/waitlist": return (200, #"{"ok":true}"#)
        case "/api/auth/sign-up/email", "/api/auth/send-verification-email":
            return (200, #"{"status":"check_email"}"#)
        case "/api/orna/v1/account/token":
            return (200, """
            {"access_token":"a","refresh_token":"b","device_id":"d","expires_at":100,
             "user":{"id":"u","name":"Reader","email":"reader@example.test"},"plan":"plus","reset_version":2}
            """)
        default: return (404, "{}")
        }
    }

    override func startLoading() {
        let url = request.url!
        let (status, body) = reply(url.path)
        var headers = ["Content-Type": "application/json"]
        if status == 302 { headers["Location"] = "https://elsewhere.invalid/" }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

private final class FailureProtocol: AccountProtocol {
    override func reply(_ path: String) -> (Int, String) {
        switch path {
        case "/api/products/orna/admission/v1/config": return (200, #"{"mode":"unknown"}"#)
        case "/api/products/orna/admission/v1/waitlist": return (429, "slow down")
        case "/api/auth/sign-up/email": return (422, #"{"code":"USER_ALREADY_EXISTS","message":"Private"}"#)
        case "/api/auth/send-verification-email": return (302, #"{"status":"check_email"}"#)
        case "/api/orna/v1/account/token":
            return (409, #"{"error":"sync_mode_inactive","trial_active":false,"reset_version":2,"settings_updated_at":0}"#)
        default: return (404, "{}")
        }
    }
}

private final class UnconfirmedProtocol: AccountProtocol {
    override func reply(_ path: String) -> (Int, String) {
        switch path {
        case "/api/products/orna/admission/v1/config": return (200, #"{"mode":"open"}"#)
        case "/api/products/orna/admission/v1/waitlist": return (200, #"{"ok":false}"#)
        case "/api/auth/sign-up/email": return (200, #"{"ok":true}"#)
        case "/api/auth/send-verification-email": return (503, #"{"error":"email_unavailable"}"#)
        default: return (404, "{}")
        }
    }
}

final class AccountAccessTests: XCTestCase {
    private let email = "reader@example.test", password = " test passphrase ", proof = "fixture"
    private func service(_ stub: URLProtocol.Type) -> MobileService {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [stub]
        return MobileService(configuration: config)
    }

    func testPublicFormsUseOnlyTheRequiredFieldsOnTheSharedOrigin() throws {
        let origin = "https://swordlab.dev"
        let mode = try MobileService.accountRequest(.config)
        XCTAssertEqual(mode.httpMethod, "GET")
        XCTAssertEqual(mode.url?.absoluteString, origin + "/api/products/orna/admission/v1/config")
        XCTAssertNil(mode.httpBody)
        XCTAssertFalse(mode.httpShouldHandleCookies)
        let forms: [(AccountForm, String, [String: String])] = [
            (.apply(email: email, proof: proof), "/api/products/orna/admission/v1/waitlist",
             ["email": email, "turnstileToken": proof]),
            (.register(name: " Reader  ", email: " \(email) ", password: password, proof: proof), "/api/auth/sign-up/email",
             ["email": email, "name": "Reader", "password": password, "turnstileToken": proof, "productIntent": "orna_activation"]),
            (.resend(email: email), "/api/auth/send-verification-email", ["email": email, "productIntent": "orna_activation"])
        ]
        for (form, path, expected) in forms {
            let request = try MobileService.accountRequest(form)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.absoluteString, origin + path)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), origin)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            XCTAssertFalse(request.httpShouldHandleCookies)
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
            XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
            let data = try XCTUnwrap(request.httpBody)
            XCTAssertEqual(try JSONSerialization.jsonObject(with: data) as? [String: String], expected)
        }
    }

    func testValidationMatchesWebsiteUTF16LimitsAndRejectsEmptyOrOversizedProof() throws {
        XCTAssertTrue(AccountForm.validEmail("reader+invite@example.org"))
        XCTAssertFalse(AccountForm.validEmail("reader@local"))
        XCTAssertFalse(AccountForm.validEmail("x @example.org"))
        XCTAssertFalse(AccountForm.validEmail(String(repeating: "a", count: 250) + "@a.io"))
        XCTAssertTrue(AccountForm.validName("读者"))
        XCTAssertFalse(AccountForm.validName("单"))
        XCTAssertFalse(AccountForm.validName(String(repeating: "📖", count: 33)))
        XCTAssertTrue(AccountForm.validPassword(" 1234567890 "))
        XCTAssertFalse(AccountForm.validPassword(String(repeating: "🗝", count: 65)))
        XCTAssertThrowsError(try AccountForm.register(name: "  ", email: email, password: password, proof: proof).body())
        XCTAssertThrowsError(try AccountForm.register(name: "Ab", email: email, password: "short", proof: proof).body())
        XCTAssertThrowsError(try AccountForm.apply(email: email, proof: "").body())
        XCTAssertThrowsError(try AccountForm.apply(email: email, proof: String(repeating: "p", count: 2049)).body())
    }

    func testLoginDoesNotOptIntoActivationOrSync() throws {
        func payload(_ action: AccessAction) throws -> [String: Any] {
            let grant = try PasswordGrant(email: email, password: password, platform: "ipados", action: action)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: Wire.encode(grant)) as? [String: Any])
        }
        let base = try payload(.login)
        XCTAssertEqual(base as? [String: String], ["email": email, "password": password, "platform": "ipados",
                                                   "client_id": "orna-ios-v1", "grant_type": "password"])
        let activation = try payload(.activate)
        XCTAssertEqual(activation["action"] as? String, "activate")
        XCTAssertEqual(Set(activation.keys).subtracting(base.keys), ["action"])
        let sync = try payload(.enableSync(.init(trialActive: true, resetVersion: 11, settingsUpdatedAt: 0)))
        XCTAssertEqual(Set(sync.keys).subtracting(base.keys), ["action", "reset_version", "settings_updated_at"])
        XCTAssertEqual(sync["action"] as? String, "enable_sync")
        XCTAssertEqual(sync["reset_version"] as? Int, 11)
        XCTAssertEqual(sync["settings_updated_at"] as? Int, 0)
        XCTAssertThrowsError(try payload(.enableSync(.init(trialActive: false, resetVersion: -1, settingsUpdatedAt: 1))))
    }

    func testOnlyCompleteOffersOnConsentFailuresAllowSync() throws {
        let offer = SyncOffer(trialActive: true, resetVersion: 7, settingsUpdatedAt: 19)
        let details = #""trial_active":true,"reset_version":7,"settings_updated_at":19"#
        for code in ["sync_mode_inactive", "library_consent_required", "device_limit_reached", "orna_activation_required"] {
            let raw = Data("{\"error\":\"\(code)\",\(details)}".utf8)
            let failure = try Wire.decode(ServiceError.self, raw)
            XCTAssertEqual(failure.error, code)
            XCTAssertEqual(failure.syncOffer, ["sync_mode_inactive", "library_consent_required"].contains(code) ? offer : nil)
        }
        for fields in ["", #","trial_active":true,"reset_version":7"#,
                       #","trial_active":"false","reset_version":7,"settings_updated_at":4"#,
                       #","trial_active":false,"reset_version":7,"settings_updated_at":-1"#,
                       #","trial_active":false,"reset_version":9007199254740992,"settings_updated_at":4"#] {
            let raw = Data("{\"error\":\"sync_mode_inactive\"\(fields)}".utf8)
            let failure = try Wire.decode(ServiceError.self, raw)
            XCTAssertEqual(failure.error, "sync_mode_inactive")
            XCTAssertNil(failure.syncOffer)
        }
    }

    func testSharedEndpointsReturnOnlyTheirExpectedResult() async throws {
        let client = service(AccountProtocol.self)
        let mode = try await client.admissionMode()
        XCTAssertEqual(mode, .waitlist)
        try await client.apply(email: email, proof: proof)
        try await client.register(name: "Reader", email: email, password: password, proof: proof)
        try await client.resend(email: email)
        let credential = try await client.login(email: email, password: password, platform: "ios", action: .login)
        XCTAssertEqual(credential.user.email, email)
    }

    func testOpenModeAndUnconfirmedSubmissions() async throws {
        let client = service(UnconfirmedProtocol.self)
        let mode = try await client.admissionMode()
        XCTAssertEqual(mode, .open)
        do { try await client.apply(email: email, proof: proof); XCTFail() }
        catch let error as ServiceError { XCTAssertEqual(error.error, "registration_unavailable") }
        do { try await client.register(name: "Reader", email: email, password: password, proof: proof); XCTFail() }
        catch let error as ServiceError { XCTAssertEqual(error.error, "registration_unavailable") }
        do { try await client.resend(email: email); XCTFail() }
        catch let error as ServiceError { XCTAssertEqual(error.error, "email_unavailable") }
    }

    func testRedirectsUnknownModesAndFailuresCannotSkipARequiredStep() async throws {
        let client = service(FailureProtocol.self)
        do { _ = try await client.admissionMode(); XCTFail() }
        catch let error as ServiceError { XCTAssertEqual(error.error, "account_unavailable") }
        do { try await client.apply(email: email, proof: proof); XCTFail() }
        catch let error as ServiceError { XCTAssertEqual(error.error, "rate_limited") }
        do { try await client.register(name: "Reader", email: email, password: password, proof: proof); XCTFail() }
        catch let error as ServiceError {
            XCTAssertEqual(error.error, "account_exists")
            XCTAssertFalse(error.message.contains("Private"))
        }
        do { try await client.resend(email: email); XCTFail() }
        catch let error as ServiceError { XCTAssertEqual(error.error, "account_unavailable") }
        do { _ = try await client.login(email: email, password: password, platform: "ios", action: .activate); XCTFail() }
        catch let error as ServiceError {
            XCTAssertEqual(error.syncOffer, .init(trialActive: false, resetVersion: 2, settingsUpdatedAt: 0))
        }
    }
}
