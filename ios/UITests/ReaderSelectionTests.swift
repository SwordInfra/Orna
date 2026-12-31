import XCTest
import UIKit

final class ReaderSelectionTests: XCTestCase {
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
        let bookmark = button(["制作书签", "製作書籤", "Bookmark", "しおり作成"])
        let preview = button(["预览书签", "預覽書籤", "Preview bookmark", "プレビュー"])
        let cancel = button(["取消", "Cancel", "キャンセル"])
        let copy = NSPredicate(format: "label IN %@", ["复制", "複製", "Copy", "コピー"])
        let center = CGVector(dx: 0.5, dy: 0.5)

        for word in ["Willow", "Meadow"] {
            // WebKit may expose one text node for the line or one per word.
            let text = web.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", word)).firstMatch
            XCTAssertTrue(text.waitForExistence(timeout: 35))
            let wholeLine = text.label.contains("Willow") && text.label.contains("Meadow")
            let x: CGFloat = wholeLine ? (word == "Willow" ? 0.25 : 0.75) : 0.5
            text.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).press(forDuration: 1.0)

            XCTAssertTrue(bookmark.waitForExistence(timeout: 5))
            XCTAssertFalse(app.menus.firstMatch.waitForExistence(timeout: 1))
            XCTAssertFalse(app.menuItems.firstMatch.exists)
            // Some versions expose the system edit menu as separate buttons.
            XCTAssertEqual(web.buttons.matching(copy).count, 1)
            XCTAssertEqual(app.buttons.matching(copy).count, 1)
            XCTAssertTrue(bookmark.isHittable)
            // A physical tap must reach the button even with the selection handles up.
            bookmark.coordinate(withNormalizedOffset: center).tap()
            XCTAssertTrue(preview.waitForExistence(timeout: 10))
            XCTAssertTrue(preview.wait(for: \.isEnabled, toEqual: true, timeout: 10))
            cancel.coordinate(withNormalizedOffset: center).tap()
            XCTAssertTrue(preview.waitForNonExistence(timeout: 5))
            XCTAssertFalse(bookmark.exists)
        }
    }
}
