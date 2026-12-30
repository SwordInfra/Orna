import Foundation
import XCTest
@testable import OrnaCore

final class ShelfCheckpointTests: XCTestCase {
    private func page(_ delta: Int, catalog: Int = 0, hints: String = "[]") throws -> LibraryPage {
        try Wire.decode(LibraryPage.self, Data("""
        {"plan":"plus","sync_local_pdfs":false,"online_pdf_preference":"source","reset_version":0,
         "records":[],"has_more":false,"next_cursor":9,"catalog_cursor":9,"delta":true,
         "shelf_version":\(100 + delta),"catalog_changes":\(catalog),"progress_hints":\(hints),"removed_keys":[]}
        """.utf8))
    }

    func testShelfVersionsCannotCrossScopesEvenWhenEqual() throws {
        let legacy = try page(0)
        var current = legacy
        current.shelfScope = "library-web"
        let checkpoint = try XCTUnwrap(ShelfCheckpoint(current, books: [:]))
        XCTAssertEqual(checkpoint.query, ShelfQuery(after: 9, since: 100, scope: "library-web"))
        XCTAssertEqual(checkpoint.lookups(for: current), [:])
        XCTAssertNil(checkpoint.lookups(for: legacy))
        XCTAssertNil(ShelfCheckpoint(legacy, books: [:])?.lookups(for: current))
        current.shelfScope = "export"
        XCTAssertNil(checkpoint.lookups(for: current))
        XCTAssertNil(ShelfCheckpoint(current, books: [:]))
        current.shelfScope = "other"
        XCTAssertNil(ShelfCheckpoint(current, books: [:]))
    }

    func testCategoryChangesParticipateInDeltaValidation() throws {
        let base = try XCTUnwrap(ShelfCheckpoint(try page(0), books: [:]))
        var delta = try page(1)
        delta.categories = [ShelfCategory(key: "key", id: "uuid", name: "Science")]
        XCTAssertNil(base.lookups(for: delta))
        delta.catalogChanges = 1
        XCTAssertEqual(base.lookups(for: delta), [:])
    }

    func testRevisionProofAndFallback() throws {
        let row = LibraryRow(progressKey: "opaque", key: "book", title: "Book", source: "online_pdf",
                             url: "https://example.org/a.pdf", createdAt: 1, revision: 3,
                             page: 57, pageCount: 71, operationAt: 1, stored: false, cover: false)
        let book = Book(row, plan: "plus", syncLocal: false, cloudFirst: false)
        let checkpoint = try XCTUnwrap(ShelfCheckpoint(try page(0), books: ["book": book]))
        XCTAssertEqual(checkpoint.query, ShelfQuery(after: 9, since: 100))
        XCTAssertEqual(try checkpoint.lookups(for: page(0)), [:])
        XCTAssertEqual(try checkpoint.lookups(for: page(1, catalog: 1)), [:])
        let repeated = #"[{"key":"opaque","revision":5}]"#
        XCTAssertEqual(try checkpoint.lookups(for: page(3, catalog: 1, hints: repeated)), ["book": 5])
        XCTAssertNil(try checkpoint.lookups(for: page(3, hints: repeated)))
        XCTAssertNil(try checkpoint.lookups(for: page(1, hints: repeated)))
        XCTAssertNil(try checkpoint.lookups(for: page(1, hints: #"[{"key":"other","revision":2}]"#)))
        XCTAssertNil(try checkpoint.lookups(for: page(4, hints: #"[{"key":"opaque","revision":5},{"key":"opaque","revision":5}]"#)))
        XCTAssertNil(try checkpoint.lookups(for: page(-1)))
        var old = try page(0)
        old.shelfVersion = nil
        XCTAssertNil(ShelfCheckpoint(old, books: [:]))
    }
}
