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
            let result = await bridge.handle(input, translate: translate, settings: { opened += 1 })
            XCTAssertEqual(result["ok"] as? Bool, false)
        }
        XCTAssertEqual(calls, 0)
        XCTAssertEqual(opened, 0)
        for (text, expected) in ["missing":"translation_not_configured", "unknown":"translation_unavailable"] {
            let reply = await bridge.handle(["type":"translate", "text":text, "target":"en"],
                                            translate: translate, settings: { opened += 1 })
            XCTAssertEqual(Set(reply.keys), ["ok", "error"])
            XCTAssertEqual(reply["error"] as? String, expected)
        }
        let reply = await bridge.handle(["type":"translate", "text":"test", "target":"en"],
                                        translate: translate, settings: { opened += 1 })
        XCTAssertEqual(Set(reply.keys), ["ok", "text"])
        XCTAssertEqual(reply["text"] as? String, "English result")
        XCTAssertEqual(opened, 0)
        _ = await bridge.handle(["type":"translationSettings"], translate: translate, settings: { opened += 1 })
        XCTAssertEqual(opened, 1)
        XCTAssertEqual(calls, 3)
    }

    @MainActor func testClosedAndSupersededRequestsCannotDeliverEvenIfTransportIgnoresCancellation() async {
        let bridge = ReaderTranslationBridge()
        for action in ["cancelTranslation", "replace", "close"] {
            let request = ["type":"translate", "text":"test", "target":"en"]
            let reply = await bridge.handle(request, translate: { _, _ in
                if action == "close" {
                    bridge.cancel()
                } else {
                    let next = action == "replace" ? request : ["type":action]
                    // A new script message runs independently of the job it cancels.
                    let result = await Task { @MainActor in
                        await bridge.handle(next, translate: { _, _ in "new" }, settings: {})
                    }.value
                    XCTAssertEqual(result["ok"] as? Bool, true)
                }
                return "stale"
            }, settings: {})
            XCTAssertEqual(reply["ok"] as? Bool, false)
            XCTAssertNil(reply["text"])
        }
    }
}
