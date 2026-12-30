import XCTest

final class ShelfInteractionTests: XCTestCase {
    @MainActor
    private func openShelf(_ app: XCUIApplication) {
        let all = app.buttons["shelf.all"]
        XCTAssertTrue(all.waitForExistence(timeout: 15))
        all.tap()
        XCTAssertTrue(app.buttons["shelf.home"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testLayoutAndOrderSurviveRelaunch() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }

        openShelf(app)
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
        openShelf(app)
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
            if id == "shelf.order" { openShelf(app) }
            let button = app.buttons[id]
            XCTAssertTrue(button.waitForExistence(timeout: 5))
            // Tap screen coordinates so an overlapping image can't be bypassed
            // by accessibility activation of the intended control.
            button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            let heading = app.staticTexts[title]
            XCTAssertTrue(heading.waitForExistence(timeout: 5))
            XCTAssertFalse(app.alerts.firstMatch.exists)
            app.buttons["关闭"].firstMatch.tap()
            XCTAssertTrue(heading.waitForNonExistence(timeout: 5))
        }
        app.buttons["shelf.home"].tap()
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        // The illustrated part of the card must still be tappable.
        resume.coordinate(withNormalizedOffset: CGVector(dx: 0.87, dy: 0.45)).tap()
        XCTAssertTrue(app.alerts.staticTexts["打开示例书籍"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testReadingHomeAndCategoryFilters() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }
        let resume = app.buttons["shelf.resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 15))
        XCTAssertTrue(resume.label.contains("示例书籍"))
        XCTAssertFalse(app.buttons["recent.sample"].exists)
        XCTAssertFalse(app.buttons["recent.unread"].exists)
        for id in ["second", "third", "finished"] {
            XCTAssertTrue(app.buttons["recent.\(id)"].exists)
        }

        let fiction = app.buttons["category.fiction"]
        if !fiction.isHittable { app.swipeUp() }
        XCTAssertTrue(fiction.waitForExistence(timeout: 5))
        XCTAssertTrue(fiction.label.contains("2 本"))
        fiction.tap()
        let reading = app.buttons["shelf.book.second"]
        let unread = app.buttons["shelf.book.unread"]
        XCTAssertTrue(reading.waitForExistence(timeout: 5))
        XCTAssertTrue(unread.exists)
        XCTAssertFalse(app.buttons["shelf.book.sample"].exists)
        XCTAssertFalse(app.buttons["shelf.book.site"].exists)
        app.buttons["status.unread"].tap()
        XCTAssertTrue(reading.waitForNonExistence(timeout: 5))
        XCTAssertTrue(unread.exists)
        app.buttons["status.reading"].tap()
        XCTAssertTrue(reading.waitForExistence(timeout: 5))
        XCTAssertFalse(unread.exists)
        app.buttons["status.finished"].tap()
        XCTAssertTrue(app.buttons["查看所有状态"].waitForExistence(timeout: 5))
        app.buttons["shelf.all"].tap()
        XCTAssertTrue(app.buttons["shelf.book.sample"].waitForExistence(timeout: 5))
        app.buttons["shelf.home"].tap()
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
    }

    @MainActor
    func testActivityDetailsShowBothSeries() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }
        let details = app.buttons["activity.details"]
        XCTAssertTrue(details.waitForExistence(timeout: 15))
        if !details.isHittable { app.swipeUp() }
        details.tap()
        app.swipeUp()
        XCTAssertTrue(app.staticTexts["最近 30 天"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["activity.year"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testEmptyShelfHasNoSyntheticResume() {
        let app = XCUIApplication()
        app.launchArguments += ["-testEmptyShelf", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.staticTexts["书架还是空的"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["shelf.resume"].exists)
        XCTAssertFalse(app.buttons["activity.details"].exists)
        XCTAssertTrue(app.buttons["shelf.account"].isHittable)
    }
}
