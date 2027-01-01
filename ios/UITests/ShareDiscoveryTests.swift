import XCTest
import UIKit

/// Exercise system discovery and launch, not just the extension's activation predicate.
/// Each invocation starts a separate sender on verify.sh's clean simulator.
final class ShareDiscoveryTests: XCTestCase {
    @MainActor
    func testWebLink() { checkShare("web") }

    @MainActor
    func testPDFLink() { checkShare("pdf-link") }

    @MainActor
    func testPDFFile() { checkShare("pdf-file") }

    @MainActor
    private func checkShare(_ fixture: String) {
        continueAfterFailure = false
        let host = XCUIApplication(bundleIdentifier: "dev.swordlab.shareprobe")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        host.launch()
        defer { host.terminate() }
        let sender = host.buttons[fixture]
        XCTAssertTrue(sender.waitForExistence(timeout: 20), host.debugDescription)
        sender.tap()

        // UIKit remote presentation can expose the sheet and the running extension
        // through different accessibility roots. Do not launch Orna to simulate it.
        let roots = [host, springboard]
        func diagnostic(_ message: String) -> String {
            let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            screenshot.name = "Share discovery – \(fixture)"
            add(screenshot)
            return "\(fixture): \(message)\n\(host.debugDescription)\n\(springboard.debugDescription)"
        }

        let deadline = Date().addingTimeInterval(15)
        var opened = false
        repeat {
            for app in roots {
                if tapOrna(in: app) || openFromApps(in: app) {
                    opened = true
                    break
                }
            }
        } while !opened && Date() < deadline
        guard opened else {
            XCTFail(diagnostic("Orna missing from the share sheet and More"))
            return
        }

        let prompt = "请先打开 Orna 登录，再回来分享。"
        let timeout = Date().addingTimeInterval(20)
        repeat {
            for app in roots where app.staticTexts[prompt].firstMatch.exists { return }
        } while Date() < timeout
        XCTFail(diagnostic("Selecting Orna did not show the share extension's sign-in prompt"))
    }

    @MainActor
    private func tapOrna(in app: XCUIApplication) -> Bool {
        let isOrna = NSPredicate(format: "label == %@ OR identifier == %@", "Orna", "dev.swordlab.orna.Share")
        let matches = app.descendants(matching: .any).matching(isOrna).allElementsBoundByIndex
        // Never confuse a SpringBoard home-screen icon with the share target.
        guard let item = matches.first(where: {
            [.button, .cell, .staticText].contains($0.elementType) && $0.isHittable
        }) else { return false }
        item.tap()
        return true
    }

    @MainActor
    private func openFromApps(in app: XCUIApplication) -> Bool {
        // Find the horizontal application strip by its app tiles. The vertical
        // list of actions can have its own "More"/"View More" control.
        let apps = ["AirDrop", "Messages", "Mail", "Notes", "Reminders", "Books",
                    "隔空投送", "信息", "邮件", "备忘录", "提醒事项", "图书",
                    "訊息", "郵件", "備忘錄", "提醒事項", "書籍"]
        let activityIDs = ["com.apple.UIKit.activity.AirDrop", "com.apple.UIKit.activity.Message",
                           "com.apple.UIKit.activity.Mail", "com.apple.mobilenotes.SharingExtension"]
        let labels = NSPredicate(format: "label IN %@ OR identifier IN %@", apps as NSArray, activityIDs as NSArray)
        let candidates = app.descendants(matching: .any).matching(labels).allElementsBoundByIndex
        guard let tile = candidates.first(where: {
            [.button, .cell, .staticText].contains($0.elementType) && $0.frame.width < 140 && $0.isHittable
        }) else { return false }

        let y = tile.frame.midY
        let names = ["More", "More…", "更多", "更多…", "View More", "查看更多"] as NSArray
        let more = NSPredicate(format: "label IN %@ OR identifier IN %@", names, names)
        for attempt in 0...4 {
            if tapOrna(in: app) { return true }
            let buttons = app.descendants(matching: .any).matching(more).allElementsBoundByIndex
            if let button = buttons.first(where: {
                $0.frame.width < 140 && abs($0.frame.midY - y) < 42 && $0.isHittable
            }) {
                button.tap()
                _ = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Orna"))
                    .firstMatch.waitForExistence(timeout: 3)
                // The Apps list is vertical and can be a table or a collection.
                for _ in 0..<3 {
                    if tapOrna(in: app) { return true }
                    let lists = app.tables.allElementsBoundByIndex + app.collectionViews.allElementsBoundByIndex
                    guard let list = lists.last(where: { $0.frame.height > 120 && $0.isHittable }) else { break }
                    list.swipeUp()
                }
                return tapOrna(in: app)
            }
            guard attempt < 4 else { break }
            // Keep swiping on the same row even after the original tile scrolls away.
            let pane = app.otherElements["ActivityListView"].firstMatch
            let bounds = pane.exists ? pane.frame : app.frame
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let start = origin.withOffset(CGVector(dx: bounds.midX + 90 - app.frame.minX, dy: y - app.frame.minY))
            start.press(forDuration: 0.06, thenDragTo: start.withOffset(CGVector(dx: -180, dy: 0)))
        }
        return false
    }
}
