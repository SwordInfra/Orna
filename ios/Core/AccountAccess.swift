import Foundation

enum AdmissionMode: String, Decodable {
    case open, waitlist
}

struct SyncOffer: Equatable, Decodable {
    let trialActive: Bool
    let resetVersion: Int
    let settingsUpdatedAt: Int

    var isValid: Bool {
        // The shared service uses JavaScript safe integers for both clocks.
        let clock = 0...9_007_199_254_740_991
        return clock.contains(resetVersion) && clock.contains(settingsUpdatedAt)
    }
}

enum AccessAction: Equatable {
    case login, activate, enableSync(SyncOffer)
}

// Password grants stay on the shared token endpoint. Only explicit consent
// sends the two server clocks. Trial status is informational, never a grant.
struct PasswordGrant: Encodable {
    let clientId = Wire.clientId
    let grantType = "password"
    let email, password, platform: String
    private var action: String?
    private var resetVersion, settingsUpdatedAt: Int?

    init(email: String, password: String, platform: String, action: AccessAction) throws {
        guard ["ios", "ipados"].contains(platform), email.utf16.count <= 254,
              password.utf16.count <= 128 else { throw ServiceError("invalid_credentials") }
        self.email = email
        self.password = password
        self.platform = platform
        switch action {
        case .login: break
        case .activate: self.action = "activate"
        case .enableSync(let offer):
            guard offer.isValid else { throw ServiceError("sync_mode_confirmation_required") }
            self.action = "enable_sync"
            resetVersion = offer.resetVersion
            settingsUpdatedAt = offer.settingsUpdatedAt
        }
    }
}

// Website forms use camelCase, unlike the Orna token endpoint. String
// dictionaries preserve those literal keys through Wire's snake-case encoder.
enum AccountForm {
    case config
    case apply(email: String, proof: String)
    case register(name: String, email: String, password: String, proof: String)
    case resend(email: String)

    static func validEmail(_ email: String) -> Bool {
        email.utf16.count <= 254 &&
            email.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+\z"#, options: .regularExpression) != nil
    }

    static func validName(_ trimmedName: String) -> Bool {
        (2...64).contains(trimmedName.utf16.count)
    }

    static func validPassword(_ password: String) -> Bool {
        (12...128).contains(password.utf16.count)
    }

    var path: String {
        switch self {
        case .config: return "/api/products/orna/admission/v1/config"
        case .apply: return "/api/products/orna/admission/v1/waitlist"
        case .register: return "/api/auth/sign-up/email"
        case .resend: return "/api/auth/send-verification-email"
        }
    }

    func body() throws -> Data? {
        func address(_ value: String) throws -> String {
            let email = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard Self.validEmail(email) else { throw ServiceError("invalid_email") }
            return email
        }
        func token(_ value: String) throws -> String {
            guard (1...2048).contains(value.utf16.count) else { throw ServiceError("verification_failed") }
            return value
        }
        switch self {
        case .config: return nil
        case .apply(let email, let proof):
            return try Wire.encode(["email": address(email), "turnstileToken": token(proof)])
        case .register(let name, let email, let password, let proof):
            let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard Self.validName(name), Self.validPassword(password)
            else { throw ServiceError("invalid_registration") }
            return try Wire.encode(["name": name, "email": address(email), "password": password,
                                    "turnstileToken": token(proof), "productIntent": "orna_activation"])
        case .resend(let email):
            return try Wire.encode(["email": address(email), "productIntent": "orna_activation"])
        }
    }
}
