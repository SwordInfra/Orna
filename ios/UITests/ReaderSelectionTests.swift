import XCTest
import UIKit

final class ReaderSelectionTests: XCTestCase {
    @MainActor
    func testTappingKeepsTextStillAndDiagonalDragScrollsVertically() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments += ["-testReaderSelection", "-testReaderViewport"]
        app.launch()
        defer { app.terminate() }

        let web = app.webViews.firstMatch
        let line = web.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Willow")).firstMatch
        let slider = web.sliders.firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 45), web.debugDescription)
        XCTAssertTrue(line.wait(for: \.isHittable, toEqual: true, timeout: 10))
        XCTAssertFalse(slider.exists, web.debugDescription)
        let before = line.frame
        let bounds = web.frame
        let origin = app.frame.origin
        let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(
            dx: bounds.minX + bounds.width * 0.55 - origin.x,
            dy: bounds.minY + bounds.height * 0.6 - origin.y))
        start.tap()
        XCTAssertTrue(slider.waitForExistence(timeout: 5), web.debugDescription)
        XCTAssertEqual(line.frame.minY, before.minY, accuracy: 1)
        start.tap()
        XCTAssertTrue(slider.waitForNonExistence(timeout: 5))
        XCTAssertEqual(line.frame.minY, before.minY, accuracy: 1)
        start.tap()
        XCTAssertTrue(slider.waitForExistence(timeout: 5))
        XCTAssertEqual(line.frame.minY, before.minY, accuracy: 1)

        let end = start.withOffset(CGVector(dx: -65, dy: -95))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.35)
        XCTAssertTrue(slider.waitForNonExistence(timeout: 5))
        // WebKit can publish the toolbar change before its scrolled text frames.
        let deadline = Date().addingTimeInterval(10)
        var after = line.frame
        while after.minY >= before.minY - 15 && Date() < deadline { after = line.frame }
        XCTAssertLessThan(after.minY, before.minY - 15)
        XCTAssertEqual(after.minX, before.minX, accuracy: 1)
    }

    @MainActor
    func testLongPressOpensOneBookmarkEditorAndCanSelectAgain() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments.append("-testReaderSelection")
        app.launch()
        defer { app.terminate() }

        let web = app.webViews.firstMatch
        func button(_ labels: [String]) -> XCUIElement {
            web.buttons.matching(NSPredicate(format: "label IN %@", labels)).firstMatch
        }
        // WKWebView can expose aria-haspopup as a popup control. Locate
        // the named action regardless of its accessibility role, then
        // require a physical hit and the actual editor below.
        let names = ["制作书签", "製作書籤", "Bookmark", "しおり作成"]
        let bookmark = web.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == %@ OR label IN %@", "selection-bookmark", names)
        ).firstMatch
        let preview = button(["预览书签", "預覽書籤", "Preview bookmark", "プレビュー"])
        let cancel = button(["取消", "Cancel", "キャンセル"])
        let copy = NSPredicate(format: "label IN %@", ["复制", "複製", "Copy", "コピー"])
        let center = CGVector(dx: 0.5, dy: 0.5)

        for word in ["Willow", "Meadow"] {
            // WebKit may expose one text node for the line or one per word.
            let text = web.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", word)).firstMatch
            XCTAssertTrue(text.waitForExistence(timeout: 45), web.debugDescription)
            XCTAssertTrue(text.wait(for: \.isHittable, toEqual: true, timeout: 10), web.debugDescription)
            let wholeLine = text.label.contains("Willow") && text.label.contains("Meadow")
            let x: CGFloat = wholeLine ? (word == "Willow" ? 0.25 : 0.75) : 0.5
            text.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).press(forDuration: 1.0)

            guard bookmark.waitForExistence(timeout: 18) else {
                XCTFail("No selection action after pressing \(word) at \(text.frame)\n\(app.debugDescription)")
                return
            }
            XCTAssertFalse(app.menus.firstMatch.waitForExistence(timeout: 1))
            XCTAssertFalse(app.menuItems.firstMatch.exists)
            // Some versions expose the system edit menu as separate buttons.
            XCTAssertEqual(web.buttons.matching(copy).count, 1)
            XCTAssertEqual(app.buttons.matching(copy).count, 1)
            XCTAssertTrue(bookmark.isHittable, web.debugDescription)
            // A physical tap must reach the button even with the selection handles up.
            // Resolve the position once. The web button disappears on touch-down,
            // so XCTest cannot keep resolving it throughout the gesture.
            let target = bookmark.frame
            let origin = app.frame.origin
            app.coordinate(withNormalizedOffset: .zero)
                .withOffset(CGVector(dx: target.midX - origin.x, dy: target.midY - origin.y)).tap()
            XCTAssertTrue(preview.waitForExistence(timeout: 18), web.debugDescription)
            XCTAssertTrue(preview.wait(for: \.isEnabled, toEqual: true, timeout: 10))
            cancel.coordinate(withNormalizedOffset: center).tap()
            XCTAssertTrue(preview.waitForNonExistence(timeout: 5))
            XCTAssertTrue(bookmark.waitForNonExistence(timeout: 5), web.debugDescription)
        }
    }
}
