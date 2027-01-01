import XCTest
import UIKit
import UniformTypeIdentifiers
@testable import Orna

final class ShareAttachmentTests: XCTestCase {
    // Evaluate the activation rule from the embedded extension, then use
    // the same input objects as the share sheet. No live account is required.
    private func activates(_ items: [NSExtensionItem]) throws -> Bool {
        let plugins = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let bundle = try XCTUnwrap(Bundle(url: plugins.appendingPathComponent("OrnaShare.appex")))
        let info = try XCTUnwrap(bundle.infoDictionary?["NSExtension"] as? [String: Any])
        let attributes = try XCTUnwrap(info["NSExtensionAttributes"] as? [String: Any])
        let rule = try XCTUnwrap(attributes["NSExtensionActivationRule"] as? String)
        return NSPredicate(format: rule).evaluate(with: ["extensionItems": items])
    }

    func testBrowserLinkWithTitleAndOptionalText() async throws {
        let text = NSItemProvider(item: "Not the title" as NSString, typeIdentifier: UTType.text.identifier)
        let input = NSExtensionItem()
        input.attachments = [text]
        XCTAssertTrue(try activates([input]))
        do {
            _ = try await ShareAttachment.load(items: [input])
            XCTFail("Do not turn free text into a record")
        } catch { XCTAssertEqual((error as? ServiceError)?.error, "invalid_link") }
        input.attachments = [NSItemProvider(item: "https://example.org/text.pdf" as NSString,
                                            typeIdentifier: UTType.plainText.identifier)]
        XCTAssertTrue(try activates([input]))
        let plain = try await ShareAttachment.load(items: [input])
        XCTAssertTrue(plain.isOnlinePDF)
        input.attributedTitle = NSAttributedString(string: "  浏览器标题  ")
        for (address, automatic, asPDF, expected) in [
            ("https://example.org/article?ref=1#part", false, false, "https://example.org/article?ref=1#part"),
            ("https://example.org/Read.PDF?ref=1#page=2", true, true, "https://example.org/Read.PDF?ref=1"),
            ("https://example.org/download?id=2#page=1", false, true, "https://example.org/download?id=2")
        ] {
            let url = try XCTUnwrap(URL(string: address))
            let link = NSItemProvider(item: url as NSURL, typeIdentifier: UTType.url.identifier)
            input.attachments = [text, link]
            XCTAssertTrue(try activates([input]))
            let item = try await ShareAttachment.load(items: [input])
            XCTAssertEqual(item.title, "浏览器标题")
            XCTAssertEqual(item.isOnlinePDF, automatic)
            XCTAssertNil(item.file)
            let record = try SharedItem.online(item.url, title: item.title, pdf: asPDF, at: 100)
            let request = try MobileService.shareRequest(record, token: "test", reset: 1)
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Create-Only"), "1")
            let data = try XCTUnwrap(request.httpBody)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            let changes = try XCTUnwrap(body["changes"] as? [[String: Any]])
            let payload = try XCTUnwrap(changes.first?["payload"] as? [String: Any])
            XCTAssertEqual(payload["url"] as? String, expected)
            XCTAssertEqual(payload["title"] as? String, item.title)
            XCTAssertEqual(payload["source"] as? String, asPDF ? "online_pdf" : "web")
            input.attachments = [link, link]
            XCTAssertFalse(try activates([input]))
        }
    }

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
        let input = NSExtensionItem()
        let fileURL = NSItemProvider(item: original as NSURL, typeIdentifier: UTType.fileURL.identifier)
        let expectedKey = try MobileService.localKey(file: original, user: "test")
        for source in [fileURL, provider] {
            input.attachments = [source]
            XCTAssertTrue(try activates([input]))
            let file = try await ShareAttachment.load(items: [input])
            let url = try XCTUnwrap(file.file)
            XCTAssertFalse(file.isOnlinePDF)
            XCTAssertNotEqual(url, original)
            let key = try MobileService.localKey(file: url, user: "test")
            XCTAssertEqual(key, expectedKey)
            let record = SharedItem.pdf(title: file.title, at: 100)
            let request = try MobileService.shareRequest(record, token: "test", reset: 1, localKey: key)
            XCTAssertEqual(request.httpMethod, "PUT")
            XCTAssertEqual(request.url?.lastPathComponent, key)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/pdf")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Orna-Create-Only"), "1")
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
