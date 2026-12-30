import Foundation

extension MobileService {
    static var beforeTranslation: (() async throws -> Void)?
    func translate(_ selection: ReaderTranslation, token: String, version: Int,
                   active: @MainActor () throws -> Void) async throws -> String {
        try active()
        precondition(token == Vault.saved?.credential.accessToken && version == server.resetVersion)
        try await Self.beforeTranslation?()
        // Simulate a transport that delivers even after cancellation.
        return "translated"
    }
}

extension ModelTests {
    static func readerTranslation() async {
        let server = Fixture()
        var time = Date()
        let model = server.model(clock: { time })
        let auth = Vault.saved!.credential
        Vault.saved?.credential = Credential(accessToken: auth.accessToken, refreshToken: auth.refreshToken,
            deviceId: auth.deviceId, expiresAt: Int(time.timeIntervalSince1970 * 1000) + 91_000,
            user: auth.user, plan: auth.plan, resetVersion: auth.resetVersion)
        await model.start()
        await model.open(model.books[0])
        guard let file = model.document?.file else { check(false, "open translation fixture"); return }
        let run = { try await model.translate("selection", target: "en", file: file) }
        let early = try? await run()
        check(early == nil, "no translation before first paint")
        model.readerPainted(file: file)
        let result = try? await run()
        check(result == "translated", "translate a selection in the active reader")
        let wrong = try? await model.translate("selection", target: "en", file: file.appendingPathExtension("other"))
        check(wrong == nil, "another document cannot issue translation")
        var attempts = 0
        MobileService.beforeTranslation = {
            attempts += 1
            if attempts == 1 {
                time.addTimeInterval(2)
                await model.heartbeat()
                throw ServiceError("sign_in_required")
            }
        }
        let refreshed = try? await run()
        check(refreshed == "translated" && attempts == 2 && server.rotations.count == 1,
              "one config retry after a concurrent token rotation")
        MobileService.beforeTranslation = { attempts += 1; throw ReaderTranslation.Failure.invalidKey }
        let rejected = try? await run()
        check(rejected == nil && attempts == 3 && server.rotations.count == 1,
              "a rejected provider key must never refresh the account or resend the selection")
        MobileService.beforeTranslation = { model.suspend() }
        let background = try? await run()
        let hidden = try? await run()
        MobileService.beforeTranslation = nil
        await model.resume()
        let resumed = try? await run()
        check(background == nil && hidden == nil && resumed == "translated",
              "suspension drops late replies and a validated reader can retry")
        MobileService.beforeTranslation = {
            MobileService.beforeTranslation = nil
            _ = try? await run()
        }
        let old = try? await run()
        check(old == nil, "a newer selection supersedes the pending translation")
        MobileService.beforeTranslation = { model.closeDocument() }
        let stale = try? await run()
        check(stale == nil, "late translation after reader close is discarded")
        await model.open(model.books[0])
        if let next = model.document?.file {
            model.readerPainted(file: next)
            MobileService.beforeTranslation = {
                await Task { @MainActor in
                    await model.signOut()
                    server.loginUser = "different"
                    await model.signIn(email: "new@example.org", password: "fixture")
                }.value
            }
            let expired = try? await model.translate("selection", target: "en", file: next)
            check(expired == nil && model.user?.id == "different", "a new account cannot receive a late translation")
            await model.signOut()
        } else {
            check(false, "reopen translation fixture")
            await model.signOut()
        }
        MobileService.beforeTranslation = nil
    }
}
