import Foundation

extension MobileService {
    static var beforeTranslation: (() async -> Void)?
    func translate(_ selection: ReaderTranslation, token: String, version: Int,
                   active: @MainActor () throws -> Void) async throws -> String {
        try active()
        await Self.beforeTranslation?()
        // Simulate a transport that delivers even after cancellation.
        return "translated"
    }
}

extension ModelTests {
    static func readerTranslation() async {
        let server = Fixture(), model = server.model()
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
            MobileService.beforeTranslation = { await model.signOut() }
            let expired = try? await model.translate("selection", target: "en", file: next)
            check(expired == nil && model.user == nil, "logout cannot leak a late translation")
        } else {
            check(false, "reopen translation fixture")
            await model.signOut()
        }
        MobileService.beforeTranslation = nil
    }
}
