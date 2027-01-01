import XCTest

final class ShareShelfTests: XCTestCase {
    @MainActor
    func testEditChooseSearchCreateAndConfirm() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-testShare", "light"]
        app.launch()
        defer { app.terminate() }
        let buttons = app.buttons
        XCTAssertTrue(buttons["share.editTitle"].waitForExistence(timeout: 25), app.debugDescription)
        buttons["share.editTitle"].tap()
        let title = app.textFields["share.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 5), app.debugDescription)
        title.tap()
        title.typeText("Journal\n")
        XCTAssertTrue(buttons["share.editTitle"].waitForExistence(timeout: 5))
        buttons["share.shelf.1"].tap()
        XCTAssertTrue(buttons["share.shelf.1"].isSelected)
        buttons["share.all"].tap()
        let search = app.textFields["share.search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5), app.debugDescription)
        search.tap()
        search.typeText("Travel")
        buttons["share.shelf.3"].tap()
        XCTAssertTrue(buttons["share.shelf.3"].isSelected)
        buttons["share.new"].tap()
        let name = app.textFields["share.shelfName"]
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText("Field notes")
        buttons["share.confirmNew"].tap()
        XCTAssertTrue(buttons["share.shelf.pending"].waitForExistence(timeout: 5), app.debugDescription)
        buttons["share.submit"].tap()
        let result = app.staticTexts["share.result"]
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        XCTAssertEqual(result.label, "Field notes")
    }
}
