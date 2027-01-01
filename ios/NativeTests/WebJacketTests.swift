import UIKit
import XCTest
@testable import Orna

final class WebJacketTests: XCTestCase {
    func testExtensionCoverThemesAndPrivateLinkParts() throws {
        // Fixtures from coverTheme in src/web-covers.mjs, including UInt32 overflow.
        for (domain, paper, ink) in [
            ("mozilla.org", 0xe9e4f4, 0x51456f), ("example.com", 0xe1ece6, 0x426456),
            ("e.cn", 0xf3e6d6, 0x805b37), ("news.ycombinator.com", 0xe1ebf6, 0x375b86),
            ("example.org", 0xf2e3e6, 0x854b60), ("apple.com", 0xe7e8eb, 0x495567)
        ] {
            let address = try XCTUnwrap(URL(string: "https://WWW." + domain.uppercased() + ":8443/private?q=test#part"))
            let cover = WebJacket(url: address, title: "  ")
            XCTAssertEqual(cover.domain, domain)
            XCTAssertEqual(cover.headline, domain)
            XCTAssertEqual(cover.initial, domain.prefix(1).uppercased())
            XCTAssertEqual(cover.background, paper)
            XCTAssertEqual(cover.foreground, ink)
        }
        XCTAssertEqual(WebJacket(url: nil, title: "网页").initial, "W")
    }

    @MainActor
    func testRenderedJacketReuseAndInvalidation() async throws {
        let owner = NSObject()
        let link = try XCTUnwrap(URL(string: "https://www.example.org/post"))
        let cover = WebJacket(url: link, title: "  书架\n  Cover  ")
        XCTAssertEqual(cover.headline, "书架 Cover")
        let first = cover.image(owner: owner, account: "a", id: "one", createdAt: 1)
        XCTAssertEqual(first.size, CGSize(width: 252, height: 356))
        let again = cover.image(owner: owner, account: "a", id: "one", createdAt: 1)
        XCTAssertTrue(first === again)
        let other = cover.image(owner: owner, account: "b", id: "one", createdAt: 1)
        let readded = cover.image(owner: owner, account: "a", id: "one", createdAt: 2)
        XCTAssertFalse(first === other)
        XCTAssertFalse(first === readded)
        let renamed = WebJacket(url: link, title: String(repeating: "新的标题", count: 40))
            .image(owner: owner, account: "a", id: "one", createdAt: 1)
        XCTAssertNotEqual(try XCTUnwrap(first.pngData()), try XCTUnwrap(renamed.pngData()))
    }
}
