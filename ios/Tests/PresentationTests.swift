import Foundation
import XCTest
@testable import OrnaCore

final class PresentationTests: XCTestCase {
    private func book(_ id: String, _ page: Int?, time: Int = 1, local: Bool = false) -> Book {
        let row = LibraryRow(key: id, title: id, source: local ? "local_pdf" : "online_pdf",
                             url: "https://example.org/book.pdf", createdAt: time, revision: 2,
                             page: page, pageCount: 200, operationAt: time, stored: true, cover: false)
        return Book(row, plan: "plus", syncLocal: false, cloudFirst: true)
    }

    func testProgressNeverRoundsUpToFinished() {
        XCTAssertNil(book("unread", nil).percentageText)
        XCTAssertEqual(book("half", 100).percentageText, "50%")
        XCTAssertEqual(book("nearly", 199).percentageText, "99%")
        XCTAssertEqual(book("done", 200).percentageText, "100%")
        XCTAssertNil(book("bad", 201).percentageText)
    }

    func testResumePrefersMostRecentReadableProgress() {
        let limited = book("locked", 57, time: 6, local: true)
        let unread = book("new", nil, time: 5)
        let recent = book("recent", 2, time: 4)
        let older = book("old", 55, time: 3)
        XCTAssertEqual(Book.resumeCandidate(in: [limited, unread, recent, older]), recent)
        XCTAssertEqual(Book.resumeCandidate(in: [limited, unread]), unread)
        XCTAssertNil(Book.resumeCandidate(in: [limited]))
    }

    func testAlternateRequiresAnotherPermittedSource() throws {
        var item = book("both", 3)
        let origin = Book.Source.origin(try XCTUnwrap(URL(string: "https://example.org/book.pdf")))
        XCTAssertNil(item.alternateSource)
        item.sourceFailure = .init(source: .cloud, kind: .invalidPDF)
        XCTAssertEqual(item.alternateSource, origin)
        item.row.url = "http://example.org/book.pdf"
        XCTAssertNil(item.alternateSource)
        item = book("both", 3)
        item.sourceFailure = .init(source: origin, kind: .tooLarge)
        XCTAssertEqual(item.alternateSource, .cloud)
        item.row.stored = false
        XCTAssertNil(item.alternateSource)
        item = book("locked", 3, local: true)
        item.sourceFailure = .init(source: .cloud, kind: .invalidPDF)
        XCTAssertNil(item.alternateSource)
    }
}
