import Foundation
import XCTest
@testable import OrnaCore

final class SyncTests: XCTestCase {
    private let fixture = """
    {"plan":"plus","sync_local_pdfs":false,"online_pdf_preference":"source","reset_version":0,
    "records":[{"key":"abc","source":"local_pdf","title":"读物","page":42,"page_count":168,
    "created_at":10,"operation_at":100,"revision":4,"stored":true,"cover":true}],
    "has_more":false,"next_cursor":5}
    """
    private func sample() throws -> Book {
        try XCTUnwrap(Wire.decode(LibraryPage.self, Data(fixture.utf8)).books.first)
    }

    func testPlanAndStorageAreDifferentGates() throws {
        let b = try sample()
        XCTAssertEqual(b.unavailableReason, "仅原设备可读")
        XCTAssertEqual(b.page, 42)
        XCTAssertEqual(b.pageCount, 168)
        XCTAssertTrue(b.hasCover)
        XCTAssertEqual(b.sources, [])
        var row = b.row
        XCTAssertEqual(Book(row, plan: "pro", syncLocal: false, cloudFirst: false).sources, [])
        row.stored = false
        XCTAssertEqual(Book(row, plan: "pro", syncLocal: true, cloudFirst: false).unavailableReason, "暂无云端文件")
        row.stored = true
        XCTAssertEqual(Book(row, plan: "pro", syncLocal: true, cloudFirst: false).sources, [.cloud])
    }

    func testURLPolicyNeverTreatsLocalPathAsAnOnlinePDF() throws {
        var r = try sample().row
        r.source = "online_pdf"
        for address in ["file:///private/doc.pdf","data:text/html,abc","http://old.test/x","https://u:p@example.org/x"] {
            r.url = address
            XCTAssertEqual(Book(r, plan:"plus", syncLocal:false, cloudFirst:false).sources, [.cloud])
        }
        let u = URL(string:"https://files.example.org/paper.pdf")!
        r.url = u.absoluteString
        XCTAssertEqual(Book(r, plan:"plus", syncLocal:false, cloudFirst:false).sources, [.origin(u), .cloud])
        XCTAssertEqual(Book(r, plan:"plus", syncLocal:false, cloudFirst:true).sources, [.cloud, .origin(u)])
    }

    func testLateAcknowledgementDoesNotEraseNewReading() throws {
        var book = try sample(), q = PendingPages()
        q.capture(book, page: 42, at: 102)
        XCTAssertTrue(q.entries.isEmpty)
        q.capture(book, page: 62, at: 105)
        let old = try XCTUnwrap(q.entries[book.id])
        book.row.page = 62
        q.capture(book, page: 19, at: 109)
        q.merge(book.id, remote: Position(page: 62, revision: 5, operationAt: 105))
        let next = try XCTUnwrap(q.entries[book.id])
        XCTAssertNotEqual(old.mutationId, next.mutationId)
        XCTAssertEqual(next.baseRevision, 5)
        XCTAssertEqual(next.page, 19)
        XCTAssertEqual(next.operationAt, 109)
        q.merge(book.id, remote: Position(page: 83, revision: 6, operationAt: 109))
        XCTAssertTrue(q.entries.isEmpty)
    }

    func testRestartRetryAndRecreatedRecord() throws {
        var b = Book(try sample().row, plan: "pro", syncLocal: true, cloudFirst: false), q = PendingPages()
        q.capture(b, page: 0, at: 101)
        q.capture(b, page: 169, at: 102)
        XCTAssertTrue(q.entries.isEmpty)
        q.capture(b, page: 28, at: 110)
        var retry = try JSONDecoder().decode(PendingPages.self, from: JSONEncoder().encode(q))
        retry.reconcile([b])
        XCTAssertEqual(retry.entries[b.id], q.entries[b.id])
        b.row.createdAt += 1
        retry.reconcile([b])
        XCTAssertTrue(retry.entries.isEmpty)
        q.reconcile([])
        XCTAssertTrue(q.entries.isEmpty)
    }

    func testPayloadMatchesWorker() throws {
        var q = PendingPages()
        let b = try sample()
        q.capture(b, page: 23, at: 1234)
        let body = try Wire.encode(XCTUnwrap(q.entries[b.id]))
        let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String:Any])
        XCTAssertEqual(Set(obj.keys), Set(["key","created_at","base_revision","page","operation_at","mutation_id"]))
        XCTAssertEqual(obj["base_revision"] as? Int, 4)
    }
}

extension SyncTests {
    func testRevokeLocalPDFDuringRetry() throws {
        var b = try sample(), q = PendingPages()
        let authorized = Book(b.row, plan: "pro", syncLocal: true, cloudFirst: false)
        q.capture(authorized, page: 70, at: 120)
        q.reconcile([b])
        XCTAssertTrue(q.entries.isEmpty)
        b.sourceFailure = "文件过大"
        XCTAssertEqual(b.unavailableReason, "文件过大")
    }

    func testAdmissionAndProgressResponse() throws {
        let a = try Wire.decode(Admission.self, Data(#"{"plan":"pro","sync_local_pdfs":true,"reset_version":5}"#.utf8))
        XCTAssertTrue(a.syncLocalPdfs)
        let change = try Wire.decode(ProgressResult.self, Data(#"{"status":"applied","record":{"page":23,"revision":6,"operation_at":4500}}"#.utf8))
        XCTAssertEqual(change.record?.page, 23)
        XCTAssertEqual(change.record?.operationAt, 4500)
    }
}

extension SyncTests {
    func testAuthorStaysWithinThisDocumentGeneration() throws {
        var read = try sample()
        read.author = "Qian"
        var item = try sample()
        item.row.pageCount = nil
        let refreshed = item.retainingDetails(from: read)
        XCTAssertEqual(refreshed.author, read.author)
        XCTAssertEqual(refreshed.pageCount, 168)
        item.row.createdAt += 1
        let replaced = item.retainingDetails(from: read)
        XCTAssertNil(replaced.author)
        XCTAssertNil(replaced.pageCount)
    }
}

extension SyncTests {
    func testOnlineProgressSurvivesProToPlusWhileLocalPDFIsLocked() throws {
        var row = try sample().row
        row.source = "online_pdf"
        row.url = "https://example.org/book.pdf"
        let before = Book(row, plan: "pro", syncLocal: true, cloudFirst: true)
        var queue = PendingPages()
        queue.capture(before, page: 29, at: 120)
        let after = Book(row, plan: "plus", syncLocal: false, cloudFirst: true)
        XCTAssertTrue(after.canResume(before))
        queue.reconcile([after])
        XCTAssertEqual(queue.overlay(after).page, 29)
        row.createdAt += 1
        XCTAssertFalse(Book(row, plan: "plus", syncLocal: false, cloudFirst: true).canResume(before))
        XCTAssertFalse(try sample().canResume(before))
    }
}
