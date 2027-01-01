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
        XCTAssertNil(Book.resumeCandidate(in: [limited, unread]))
        XCTAssertNil(Book.resumeCandidate(in: [limited]))
    }

    func testNewImportsLeadTheShelfWithoutChangingReadingHistory() {
        var read = book("read", 4, time: 1)
        read.row.operationAt = 500
        let web = Book(LibraryRow(key: "web", title: "网页", source: "web", url: "https://example.org/",
                                  createdAt: 200, revision: 1, stored: false, cover: false),
                       plan: "plus", syncLocal: false, cloudFirst: false)
        let books = [read, web, book("new", nil, time: 201)]
        XCTAssertEqual(books.sorted(by: Book.newest).map(\.id), ["new", "web", "read"])
        XCTAssertEqual(books.sorted(by: Book.recent).first?.id, "read")
        XCTAssertEqual(Book.resumeCandidate(in: books.sorted(by: Book.recent)), read)
        XCTAssertNil(web.recentReadingAt)
    }

    func testRecentReadingMatchesTheExtensionEvenWithoutPageTurns() {
        let justAdded = book("new", nil, time: 900)
        let turned = book("turned", 3, time: 80)
        var still = book("still", nil, time: 4)
        still.row.lastReadAt = 95
        XCTAssertEqual([justAdded, turned, still].sorted(by: Book.recent).map(\.id), ["still", "turned", "new"])
        XCTAssertEqual(Book.resumeCandidate(in: [still, turned]), still)
        still.row.lastReadAt = 3
        XCTAssertNil(still.recentReadingAt, "A timestamp from an older generation must be ignored")
        still.row.page = 2
        still.row.operationAt = 96
        still.row.lastReadAt = 95
        XCTAssertEqual(still.recentReadingAt, 96)

        var first = book("z", 2, time: 80)
        first.row.url = "https://example.org/a.pdf"
        XCTAssertTrue(Book.recent(first, turned), "Stable tie-breaker is the URL, not a device-local row id")
        first.row.source = "local_pdf"
        first.row.localId = "local-id"
        XCTAssertTrue(Book.recent(first, turned))
    }

    func testReenrolledURLDoesNotResumeOrPromoteAnOldPage() {
        var item = book("again", 28, time: 500)
        item.row.categoryId = "new-category"
        item.row.readingStatus = .unread
        item.row.operationAt = 499
        item.row.lastReadAt = 483
        XCTAssertNil(item.page)
        XCTAssertNil(item.recentReadingAt)
        XCTAssertNil(Book.resumeCandidate(in: [item]))
        XCTAssertEqual(item.readingStatus, .unread)
        XCTAssertEqual(item.categoryId, "new-category")
        item.row.operationAt = 501
        item.row.lastReadAt = Int.max
        XCTAssertEqual(item.recentReadingAt, 501)
        XCTAssertEqual(item.readingStatus, .reading)
        item.row.operationAt = Int.max
        item.row.lastReadAt = 502
        XCTAssertEqual(item.recentReadingAt, 502)
        XCTAssertEqual(item.readingStatus, .unread)
    }

    func testStatusResetAndCompletedBooks() {
        var value = book("a", 12, time: 100)
        value.row.readingStatus = .unread
        value.row.readingStatusAt = 100
        XCTAssertEqual(value.readingStatus, .unread)
        value.row.operationAt = 101
        XCTAssertEqual(value.readingStatus, .reading)
        value.row.readingStatus = .finished
        XCTAssertEqual(value.readingStatus, .finished)
        value.row.readingStatus = .reading
        value.row.page = 1
        XCTAssertEqual(value.readingStatus, .reading)
    }

    func testShelfFieldsDecodeFromTheSharedAPI() throws {
        let page = try Wire.decode(LibraryPage.self, Data("""
        {"plan":"plus","sync_local_pdfs":false,"online_pdf_preference":"source","reset_version":0,
         "categories":[{"key":"cat-key","id":"cat-a","name":"文学"}],
         "records":[{"key":"k","title":"A","source":"local_pdf","created_at":1,"revision":0,
                     "category_id":"cat-a","local_id":"local-id","reading_status":"finished",
                     "reading_status_at":89,"last_read_at":99,"stored":false,"cover":false}],
         "next_cursor":2,"has_more":false}
        """.utf8))
        let item = try XCTUnwrap(page.books.first)
        XCTAssertEqual(item.categoryId, page.categories?.first?.id)
        XCTAssertEqual(item.row.localId, "local-id")
        XCTAssertEqual(item.readingStatus, .finished)
        XCTAssertEqual(item.row.readingStatusAt, 89)
        XCTAssertEqual(item.recentReadingAt, 99)
        XCTAssertNotNil(item.unavailableReason)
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
