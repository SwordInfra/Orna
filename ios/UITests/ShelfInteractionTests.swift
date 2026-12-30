import XCTest

final class ShelfInteractionTests: XCTestCase {
    @MainActor
    func testLayoutAndOrderSurviveRelaunch() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }

        let layout = app.buttons["shelf.layout"]
        let sort = app.buttons["shelf.order"]
        XCTAssertTrue(layout.waitForExistence(timeout: 15))
        let expected = layout.label == "切换为列表" ? "切换为网格" : "切换为列表"
        layout.tap()
        XCTAssertEqual(layout.label, expected)
        let byTitle = !sort.label.contains("书名排序")
        sort.tap()
        let option = app.buttons[byTitle ? "shelf.order.title" : "shelf.order.recent"]
        XCTAssertTrue(option.waitForExistence(timeout: 5))
        option.tap()
        XCTAssertTrue(option.waitForNonExistence(timeout: 5))
        app.terminate()
        app.launch()
        XCTAssertTrue(layout.waitForExistence(timeout: 15))
        XCTAssertEqual(layout.label, expected)
        XCTAssertEqual(sort.label, byTitle ? "书架排序，书名排序" : "书架排序，最近阅读")
    }

    @MainActor
    func testAccountAndSortDoNotOpenResumeCard() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }

        let resume = app.buttons["shelf.resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 15))
        for (id, title) in [("shelf.account", "我的账号"), ("shelf.order", "书架排序")] {
            let button = app.buttons[id]
            XCTAssertTrue(button.waitForExistence(timeout: 5))
            // Tap screen coordinates so an overlapping image can't be bypassed
            // by accessibility activation of the intended control.
            button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 5))
            XCTAssertFalse(app.alerts.firstMatch.exists)
            app.buttons["关闭"].firstMatch.tap()
        }
        // The illustrated part of the card must still be tappable.
        resume.coordinate(withNormalizedOffset: CGVector(dx: 0.87, dy: 0.45)).tap()
        XCTAssertTrue(app.alerts.staticTexts["打开示例书籍"].waitForExistence(timeout: 5))
    }
}
