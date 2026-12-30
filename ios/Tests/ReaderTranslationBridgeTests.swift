import XCTest
@testable import OrnaCore

final class ReaderTranslationBridgeTests: XCTestCase {
    @MainActor func testPermittedMessagesAndRedactedReplies() async {
        let bridge = ReaderTranslationBridge()
        var calls = 0, opened = 0
        let translate: ReaderTranslationBridge.Translate = { text, target in
            calls += 1
            XCTAssertEqual(target, "en")
            switch text {
            case "missing": throw ReaderTranslation.Failure.notConfigured
            case "unknown": throw ServiceError("private detail")
            default: return "English result"
            }
        }
        for input in [
            ["type": "translate", "text": "test", "target": "en", "url": "https://invalid.test"],
            ["type": "translationSettings", "url": "https://invalid.test"],
            ["type": "translate", "text": "   ", "target": "en"],
            ["type": "translate", "text": "test", "target": "invalid"],
            ["type": "translation/config"]
        ] {
            var message: [String: Any] = input
            if input["type"] == "translate" { message["requestId"] = 1 }
            let result = await bridge.handle(message, translate: translate, settings: { opened += 1 })
            XCTAssertEqual(result["ok"] as? Bool, false)
        }
        XCTAssertEqual(calls, 0)
        XCTAssertEqual(opened, 0)
        for (text, expected) in ["missing":"translation_not_configured", "unknown":"translation_unavailable"] {
            let reply = await bridge.handle(["type":"translate", "text":text, "target":"en", "requestId":calls + 1],
                                            translate: translate, settings: { opened += 1 })
            XCTAssertEqual(Set(reply.keys), ["ok", "error"])
            XCTAssertEqual(reply["error"] as? String, expected)
        }
        let reply = await bridge.handle(["type":"translate", "text":"test", "target":"en", "requestId":3],
                                        translate: translate, settings: { opened += 1 })
        XCTAssertEqual(Set(reply.keys), ["ok", "text"])
        XCTAssertEqual(reply["text"] as? String, "English result")
        XCTAssertEqual(opened, 0)
        _ = await bridge.handle(["type":"translationSettings"], translate: translate, settings: { opened += 1 })
        XCTAssertEqual(opened, 1)
        XCTAssertEqual(calls, 3)
    }

    @MainActor func testClosedAndSupersededRequestsCannotDeliverEvenIfTransportIgnoresCancellation() async {
        for action in ["cancelTranslation", "replace", "close"] {
            let bridge = ReaderTranslationBridge()
            let request: [String: Any] = ["type":"translate", "text":"test", "target":"en", "requestId":1]
            let reply = await bridge.handle(request, translate: { _, _ in
                if action == "close" {
                    bridge.cancel()
                } else {
                    let next: [String: Any] = action == "replace"
                        ? ["type":"translate", "text":"test", "target":"ja", "requestId":2]
                        : ["type":action, "requestId":1]
                    // A new script message runs independently of the job it cancels.
                    let accepted = await Task { @MainActor in
                        let result = await bridge.handle(next, translate: { _, _ in "new" }, settings: {})
                        return result["ok"] as? Bool == true
                    }.value
                    XCTAssertTrue(accepted)
                }
                return "stale"
            }, settings: {})
            XCTAssertEqual(reply["ok"] as? Bool, false)
            XCTAssertNil(reply["text"])
        }
    }

    @MainActor func testLateCancellationAndReorderedDeliveryCannotReplaceNewLanguage() async {
        let bridge = ReaderTranslationBridge()
        let cancel: [String: Any] = ["type":"cancelTranslation", "requestId":1]
        let unexpected: ReaderTranslationBridge.Translate = { _, _ in XCTFail("stale request"); return "" }
        let latest = await bridge.handle(["type":"translate", "text":"test", "target":"ja", "requestId":2],
                                         translate: { _, _ in
            _ = await bridge.handle(cancel, translate: unexpected, settings: {})
            return "new"
        }, settings: {})
        XCTAssertEqual(latest["text"] as? String, "new")
        _ = await bridge.handle(["type":"cancelTranslation", "requestId":3], translate: unexpected, settings: {})
        for id in [1, 2, 3] {
            let stale = await bridge.handle(["type":"translate", "text":"test", "target":"en", "requestId":id],
                                            translate: unexpected, settings: {})
            XCTAssertEqual(stale["ok"] as? Bool, false)
        }
    }
}
