import XCTest
import UIKit
import UniformTypeIdentifiers
@testable import Orna

final class ShareAttachmentTests: XCTestCase {
    func testSingleBrowserURLAndMultipleSelection() async throws {
        let url = try XCTUnwrap(URL(string: "https://example.org/books/Read.PDF?ref=1"))
        let provider = NSItemProvider(object: url as NSURL)
        let item = try await ShareAttachment.load([provider])
        XCTAssertTrue(item.isOnlinePDF)
        XCTAssertEqual(item.url, url)
        XCTAssertNil(item.file)
        let title = NSItemProvider(item: "A title" as NSString, typeIdentifier: UTType.plainText.identifier)
        let titled = try await ShareAttachment.load([provider, title])
        XCTAssertEqual(titled.url, url)
        let image = NSItemProvider(item: Data() as NSData, typeIdentifier: UTType.png.identifier)
        let pdf = NSItemProvider(item: Data() as NSData, typeIdentifier: UTType.pdf.identifier)
        for providers in [[provider, provider], [provider, image], [pdf, image], [pdf, title]] {
            do {
                _ = try await ShareAttachment.load(providers)
                XCTFail("A multiple selection must not silently import its first item")
            } catch {
                XCTAssertEqual((error as? ServiceError)?.error, "single_share_only")
            }
        }
    }

    func testBrowserWebpageFromURLObjectAndDataRepresentation() async throws {
        let url = try XCTUnwrap(URL(string: "https://example.org/a?view=web#section"))
        let bytes = NSItemProvider()
        bytes.registerDataRepresentation(forTypeIdentifier: UTType.url.identifier, visibility: .all) { complete in
            complete(url.dataRepresentation, nil)
            return nil
        }
        for source in [NSItemProvider(object: url as NSURL), bytes] {
            let page = try await ShareAttachment.load([source])
            XCTAssertEqual(page.url, url)
            XCTAssertNil(page.file)
            XCTAssertFalse(page.isOnlinePDF)
        }
    }

    @MainActor
    func testFilesImportOwnsProtectedCopyAfterProviderReturns() async throws {
        let provider = NSItemProvider()
        let original = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString).appendingPathExtension("pdf")
        defer { try? FileManager.default.removeItem(at: original) }
        let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 320, height: 480))
        try renderer.writePDF(to: original) { context in
            context.beginPage()
            ("Orna" as NSString).draw(at: CGPoint(x: 20, y: 36), withAttributes: nil)
        }
        provider.suggestedName = "论文.pdf"
        provider.registerFileRepresentation(forTypeIdentifier: UTType.pdf.identifier,
                                             fileOptions: [], visibility: .all) { completion in
            completion(original, false, nil)
            return nil
        }
        var item: ShareAttachment? = try await ShareAttachment.load([provider])
        let copy = try XCTUnwrap(item?.file)
        XCTAssertNotEqual(copy, original)
        XCTAssertEqual(item?.title, "论文")
        try? FileManager.default.removeItem(at: original)
        try SharedItem.validatePDF(copy)
        item = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: copy.path))
    }
}
