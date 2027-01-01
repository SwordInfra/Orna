import XCTest
import UIKit

final class ShelfInteractionTests: XCTestCase {
    @MainActor
    func testFirstAccessWithoutSubmittingAnAccount() {
        let app = XCUIApplication()
        app.launchArguments.append("-testAccount")
        app.launch()
        defer { app.terminate() }

        let apply = app.buttons["account.apply"]
        XCTAssertTrue(apply.waitForExistence(timeout: 15))
        apply.tap()
        let login = app.buttons["account.login"]
        XCTAssertTrue(login.waitForExistence(timeout: 5))
        XCTAssertTrue(app.textFields["account.email"].exists)
        XCTAssertFalse(app.secureTextFields["account.password"].exists)
        let submit = app.buttons["account.primary"]
        XCTAssertTrue(submit.exists)
        XCTAssertFalse(submit.isEnabled)

        app.buttons["account.register"].tap()
        XCTAssertTrue(app.textFields["account.name"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.secureTextFields["account.password"].exists)
        XCTAssertFalse(submit.isEnabled)
        login.tap()
        XCTAssertTrue(apply.waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["account.name"].exists)
        XCTAssertTrue(app.secureTextFields["account.password"].exists)
    }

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
    func testReturnFromReaderWhileLoading() {
        let app = XCUIApplication()
        app.launchArguments += ["-testShelf", "-testOpening"]
        app.launch()
        defer { app.terminate() }
        let resume = app.buttons["shelf.resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 15))
        resume.tap()
        let back = app.buttons["reader.opening.back"]
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["示例书籍"].exists)
        XCTAssertTrue(resume.waitForNonExistence(timeout: 5))
        back.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        XCTAssertFalse(back.exists)
        XCTAssertFalse(app.alerts.firstMatch.exists)
    }

    @MainActor
    func testAccountAndSortDoNotOpenResumeCard() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }

        let resume = app.buttons["shelf.resume"]
        XCTAssertTrue(resume.waitForExistence(timeout: 15))
        for (id, title) in [("shelf.account", "个人中心"), ("shelf.order", "书架排序")] {
            if id == "shelf.order" { openShelf(app) }
            let button = app.buttons[id]
            XCTAssertTrue(button.waitForExistence(timeout: 5))
            // Tap screen coordinates so an overlapping image can't be bypassed
            // by accessibility activation of the intended control.
            button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            let heading = app.staticTexts[title]
            XCTAssertTrue(heading.waitForExistence(timeout: 5))
            XCTAssertFalse(app.alerts.firstMatch.exists)
            app.buttons[id == "shelf.account" ? "profile.back" : "关闭"].firstMatch.tap()
            XCTAssertTrue(heading.waitForNonExistence(timeout: 5))
        }
        app.buttons["shelf.home"].tap()
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
        // The illustrated part of the card must still be tappable.
        resume.coordinate(withNormalizedOffset: CGVector(dx: 0.87, dy: 0.45)).tap()
        XCTAssertTrue(app.alerts.staticTexts["打开示例书籍"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testProfileReadingPreferencesAndDeveloperInfo() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }

        let avatar = app.buttons["shelf.account"]
        XCTAssertTrue(avatar.waitForExistence(timeout: 15))
        avatar.tap()
        let back = app.buttons["profile.back"]
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        XCTAssertEqual(back.label, "首页")
        XCTAssertFalse(app.buttons["shelf.resume"].exists)
        XCTAssertTrue(app.staticTexts["test@example.invalid"].exists)
        app.buttons["profile.cloud"].tap()
        XCTAssertTrue(app.buttons["profile.sync"].waitForExistence(timeout: 5))
        app.buttons["关闭"].firstMatch.tap()
        XCTAssertTrue(app.buttons["profile.sync"].waitForNonExistence(timeout: 5))

        let mode = app.buttons["profile.mode"]
        if !mode.isHittable { app.swipeUp() }
        let wasReflow = (mode.value as? String) == "图文重排"
        mode.tap()
        let other = app.buttons[wasReflow ? "choice.mode.0" : "choice.mode.1"]
        XCTAssertTrue(other.waitForExistence(timeout: 5))
        other.tap()
        XCTAssertTrue(other.waitForNonExistence(timeout: 5))
        XCTAssertEqual(mode.value as? String, wasReflow ? "原版自适应" : "图文重排")

        let info = app.buttons["profile.about"]
        if !info.isHittable { app.swipeUp() }
        XCTAssertTrue(info.isHittable)
        let infoValue = info.value as? String
        let y = info.frame.midY
        info.tap()
        let profile = app.buttons["about.back"]
        XCTAssertTrue(profile.waitForExistence(timeout: 5))
        let version = app.staticTexts["about.version"].label
        XCTAssertTrue(version.hasPrefix("版本 "))
        XCTAssertFalse(version.contains("构建"))
        XCTAssertEqual(infoValue, String(version.dropFirst(3)) + " · SwordLab")
        XCTAssertEqual(app.buttons["profile.developer"].value as? String, "SwordLab")
        XCTAssertTrue(app.buttons["about.release"].exists)
        XCTAssertTrue(app.buttons["profile.contact"].exists)
        profile.tap()
        XCTAssertTrue(info.waitForExistence(timeout: 5))
        XCTAssertEqual(info.frame.midY, y, accuracy: 8)

        app.terminate()
        app.launch()
        XCTAssertTrue(avatar.waitForExistence(timeout: 15))
        avatar.tap()
        XCTAssertTrue(mode.waitForExistence(timeout: 5))
        XCTAssertEqual(mode.value as? String, wasReflow ? "原版自适应" : "图文重排")
        if !mode.isHittable { app.swipeUp() }
        mode.tap()
        let restore = app.buttons[wasReflow ? "choice.mode.1" : "choice.mode.0"]
        XCTAssertTrue(restore.waitForExistence(timeout: 5))
        restore.tap()
        XCTAssertTrue(restore.waitForNonExistence(timeout: 5))
        XCTAssertEqual(mode.value as? String, wasReflow ? "图文重排" : "原版自适应")
        back.tap()
        XCTAssertTrue(avatar.waitForExistence(timeout: 10))
    }

    @MainActor
    func testReadingHomeAndCategoryFilters() {
        let app = XCUIApplication()
        app.launchArguments += ["-testShelf", "-shelf.order", "added", "-shelf.grid", "NO"]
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
        XCTAssertTrue(fiction.label.contains("3 本"))
        fiction.tap()
        let reading = app.buttons["shelf.book.second"]
        let unread = app.buttons["shelf.book.unread"]
        XCTAssertTrue(reading.waitForExistence(timeout: 5))
        XCTAssertTrue(unread.exists)
        XCTAssertFalse(app.buttons["shelf.book.sample"].exists)
        let web = app.buttons["shelf.book.site"]
        XCTAssertTrue(web.exists)
        for other in [reading, unread] {
            // Wide layouts show two list columns. Check row first, then column.
            XCTAssertTrue(web.frame.maxY <= other.frame.minY || web.frame.maxX <= other.frame.minX)
        }
        app.buttons["status.unread"].tap()
        XCTAssertTrue(reading.waitForNonExistence(timeout: 5))
        XCTAssertFalse(app.buttons["shelf.book.site"].exists)
        XCTAssertTrue(unread.exists)
        app.buttons["status.reading"].tap()
        XCTAssertTrue(reading.waitForExistence(timeout: 5))
        XCTAssertFalse(unread.exists)
        app.buttons["status.finished"].tap()
        XCTAssertTrue(app.buttons["清除筛选"].waitForExistence(timeout: 5))
        app.buttons["shelf.all"].tap()
        XCTAssertTrue(app.buttons["shelf.book.sample"].waitForExistence(timeout: 5))
        app.buttons["shelf.home"].tap()
        XCTAssertTrue(resume.waitForExistence(timeout: 5))
    }

    @MainActor
    func testCategoryTabsAndSelectedShelfPreserveFilter() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }
        openShelf(app)
        let fiction = app.buttons["tab.category.fiction"]
        XCTAssertTrue(fiction.waitForExistence(timeout: 5))
        fiction.tap()
        let unread = app.buttons["shelf.book.unread"]
        XCTAssertTrue(unread.waitForExistence(timeout: 5))
        XCTAssertEqual(fiction.value as? String, "3 项")
        app.buttons["status.unread"].tap()
        XCTAssertEqual(fiction.value as? String, "1 项")
        let picker = app.buttons["shelf.switch"]
        if UIDevice.current.userInterfaceIdiom == .phone {
            XCTAssertTrue(picker.waitForExistence(timeout: 5))
            picker.tap()
            let choice = app.buttons["choice.category.fiction"]
            XCTAssertTrue(choice.waitForExistence(timeout: 5))
            XCTAssertEqual(choice.value as? String, "3 项")
            choice.tap()
            XCTAssertTrue(choice.waitForNonExistence(timeout: 5))
        } else {
            XCTAssertFalse(picker.exists)
            fiction.tap()
        }
        XCTAssertEqual(fiction.value as? String, "1 项")
        XCTAssertFalse(app.buttons["shelf.book.second"].exists)
        // Only the simulator fixture intercepts open() with the selected title.
        unread.tap()
        XCTAssertTrue(app.alerts.staticTexts["打开诗经"].waitForExistence(timeout: 5))
        app.alerts.buttons["知道了"].tap()
        XCTAssertEqual(fiction.value as? String, "1 项")
        app.buttons["tab.shelf.uncategorized"].tap()
        XCTAssertTrue(app.buttons["shelf.book.sample"].waitForExistence(timeout: 5))
        XCTAssertFalse(unread.exists)
    }

    @MainActor
    func testOverflowingTabRailStaysPinnedAndRevealsPickerChoice() {
        let app = XCUIApplication()
        let device = XCUIDevice.shared
        let pad = UIDevice.current.userInterfaceIdiom == .pad
        let original = device.orientation
        app.launchArguments += ["-testShelf", "-testManyShelves"]
        app.launch()
        defer {
            device.orientation = original.isLandscape ? original : .portrait
            app.terminate()
        }
        device.orientation = pad ? .landscapeLeft : .portrait
        openShelf(app)
        XCTAssertEqual(app.frame.width > app.frame.height, pad)
        let picker = app.buttons["shelf.switch"]
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        let layout = app.buttons["shelf.layout"]
        if layout.label == "切换为列表" { layout.tap() }
        let initialY = picker.frame.midY
        app.swipeUp()
        XCTAssertTrue(picker.isHittable)
        XCTAssertLessThan(picker.frame.midY, initialY)
        XCTAssertFalse(app.buttons["shelf.home"].isHittable)

        let start = picker.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: -20, dy: picker.frame.height / 2))
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: -180, dy: 0)))
        XCTAssertFalse(app.buttons["shelf.all"].isHittable)
        picker.tap()
        let heading = app.staticTexts["切换书架"]
        XCTAssertTrue(heading.waitForExistence(timeout: 5))
        let last = app.buttons["choice.category.extra14"]
        for _ in 0..<5 {
            if last.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(last.isHittable)
        last.tap()
        XCTAssertTrue(heading.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["shelf.book.extra14"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["tab.category.extra14"].isHittable)
        XCTAssertTrue(app.buttons["shelf.home"].isHittable)
    }

    @MainActor
    func testAllCategoriesOpensPageAndRestoresBothScrollPositions() {
        let app = XCUIApplication()
        app.launchArguments += ["-testShelf", "-testManyShelves"]
        app.launch()
        defer { app.terminate() }

        let all = app.buttons["shelf.categories"]
        XCTAssertTrue(all.waitForExistence(timeout: 15))
        app.swipeUp()
        XCTAssertTrue(all.isHittable)
        let homeY = all.frame.midY
        let columns = app.frame.width > 700 && app.frame.height >= 470 ? 4 : 2
        let nextRow = app.buttons["category.extra\(columns - 1)"]
        XCTAssertFalse(nextRow.exists)
        all.tap()

        let home = app.buttons["categories.back"]
        XCTAssertTrue(home.waitForExistence(timeout: 5))
        XCTAssertEqual(home.label, "首页")
        XCTAssertTrue(all.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["分类书架"].exists)
        let first = app.buttons["category.fiction"]
        let rowEnd = app.buttons["category.extra\(columns - 2)"]
        XCTAssertEqual(first.frame.minY, rowEnd.frame.minY, accuracy: 3)
        XCTAssertGreaterThan(nextRow.frame.minY, first.frame.minY)
        app.swipeUp()
        let category = app.buttons["category.extra14"]
        XCTAssertTrue(category.isHittable)
        XCTAssertTrue(home.isHittable)
        let categoryY = category.frame.midY
        category.tap()

        let back = app.buttons["categories.detail.back"]
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        XCTAssertTrue(back.label.contains("分类书架"))
        XCTAssertTrue(app.buttons["shelf.book.extra14"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["shelf.home"].exists)
        app.buttons["shelf.account"].tap()
        let accountBack = app.buttons["profile.back"]
        XCTAssertTrue(accountBack.waitForExistence(timeout: 5))
        XCTAssertEqual(accountBack.label, "返回")
        XCTAssertFalse(back.exists)
        accountBack.tap()
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["shelf.book.extra14"].exists)
        back.tap()
        XCTAssertTrue(back.waitForNonExistence(timeout: 5))
        XCTAssertTrue(category.isHittable)
        XCTAssertEqual(category.frame.midY, categoryY, accuracy: 8)
        home.tap()
        XCTAssertTrue(home.waitForNonExistence(timeout: 5))
        XCTAssertTrue(all.isHittable)
        XCTAssertEqual(all.frame.midY, homeY, accuracy: 8)
        XCTAssertFalse(nextRow.exists)
    }

    @MainActor
    func testActivityPageShowsBothSeriesAndReturnsToHome() {
        let app = XCUIApplication()
        app.launchArguments.append("-testShelf")
        app.launch()
        defer { app.terminate() }
        let details = app.buttons["activity.details"]
        XCTAssertTrue(details.waitForExistence(timeout: 15))
        if !details.isHittable { app.swipeUp() }
        XCTAssertTrue(details.isHittable)
        let homeY = details.frame.midY
        details.tap()
        let back = app.buttons["activity.back"]
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        XCTAssertEqual(back.label, "首页")
        XCTAssertTrue(details.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["阅读足迹"].exists)
        XCTAssertTrue(app.staticTexts["近 30 天"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["activity.year"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.staticTexts["activity.day"].label, "当日阅读 10 分钟")

        back.tap()
        XCTAssertTrue(back.waitForNonExistence(timeout: 5))
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        XCTAssertTrue(details.isHittable)
        XCTAssertEqual(details.frame.midY, homeY, accuracy: 8)
        XCTAssertFalse(app.staticTexts["activity.day"].exists)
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
