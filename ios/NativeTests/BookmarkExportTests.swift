import XCTest
import UIKit
import Photos
@testable import Orna

final class BookmarkExportTests: XCTestCase {
    @MainActor
    private func image(_ width: Int = 1080, _ height: Int = 1200) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let size = CGSize(width: width, height: height)
        return UIGraphicsImageRenderer(size: size, format: format).image { renderer in
            UIColor.purple.setFill()
            renderer.fill(CGRect(origin: .zero, size: size))
        }
    }

    @MainActor
    func testPNGValidationAndMetadataRemoval() throws {
        let valid = image()
        var input = try XCTUnwrap(valid.pngData())
        // A complete tEXt chunk with CRC, inserted immediately before IEND.
        let text = try XCTUnwrap(Data(base64Encoded: "AAAAIHRFWHRBdXRob3IAcHJpdmF0ZS1ib29rbWFyay1tZXRhZGF0YWQfSYA="))
        input.insert(contentsOf: text, at: input.count - 12)
        let marker = Data("private-bookmark-metadata".utf8)
        XCTAssertNotNil(input.range(of: marker))
        let clean = try XCTUnwrap(BookmarkExport.sanitizedPNG(input.base64EncodedString()))
        XCTAssertNil(clean.range(of: marker))
        XCTAssertEqual(UIImage(data: clean)?.size, valid.size)
        XCTAssertTrue(clean.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]))
        for invalid in [try XCTUnwrap(valid.jpegData(compressionQuality: 0.8)),
                        try XCTUnwrap(image(1079).pngData()), try XCTUnwrap(image(1080, 1199).pngData()),
                        Data(input.dropLast()), input + Data([0])] {
            XCTAssertNil(BookmarkExport.sanitizedPNG(invalid.base64EncodedString()))
        }
        XCTAssertNil(BookmarkExport.sanitizedPNG("data:image/png;base64," + input.base64EncodedString()))
        XCTAssertNil(BookmarkExport.sanitizedPNG(String(repeating: "A", count: 11_184_816)))
    }

    @MainActor
    func testSavingChecksTheActiveReaderBeforeAndAfterAddOnlyPermission() async throws {
        XCTAssertNotNil(Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryAddUsageDescription"))
        XCTAssertNil(Bundle.main.object(forInfoDictionaryKey: "NSPhotoLibraryUsageDescription"))
        let source = UIView()
        let encoded = try XCTUnwrap(image().pngData()).base64EncodedString()
        let body = ["type": "bookmark", "action": "save", "png": encoded]
        var active = false
        var authorizations = 0
        var writes = 0
        let exporter = BookmarkExport(actions: .init(
            authorize: {
                authorizations += 1
                if authorizations == 1 { return .denied }
                if authorizations == 2 { active = false } // The book closed during the prompt.
                return .authorized
            },
            write: { png in
                XCTAssertEqual(UIImage(data: png)?.size, CGSize(width: 1080, height: 1200))
                writes += 1
            },
            present: { _, _ in XCTFail("Saving cannot present a share sheet"); return false }
        ))
        let inactive = await exporter.handle(body, from: source) { active }
        XCTAssertEqual(inactive, "cancelled")
        active = true
        let invalid = await exporter.handle(["type": "bookmark", "action": "save", "png": "invalid"], from: source) { active }
        XCTAssertEqual(invalid, "failed")
        var extra = body
        extra["url"] = "https://example.invalid/private"
        let rejected = await exporter.handle(extra, from: source) { active }
        XCTAssertEqual(rejected, "failed")
        let flaggedSave = await exporter.handle([
            "type": "bookmark", "action": "save", "png": encoded, "includeWebsite": true
        ], from: source) { active }
        XCTAssertEqual(flaggedSave, "failed")
        XCTAssertEqual(authorizations, 0)

        let denied = await exporter.handle(body, from: source) { active }
        XCTAssertEqual(denied, "denied")
        let stale = await exporter.handle(body, from: source) { active }
        XCTAssertEqual(stale, "cancelled")
        XCTAssertEqual(writes, 0)
        active = true
        let saved = await exporter.handle(body, from: source) { active }
        XCTAssertEqual(saved, "saved")
        XCTAssertEqual(writes, 1)
    }

    @MainActor
    func testShareItemsOnlyAddOrnasPublicWebsiteWhenRequested() throws {
        let bookmark = image()
        let plain = BookmarkExport.shareItems(bookmark, includeWebsite: false)
        XCTAssertEqual(plain.count, 1)
        XCTAssertTrue((plain.first as? UIImage) === bookmark)
        let linked = BookmarkExport.shareItems(bookmark, includeWebsite: true)
        XCTAssertEqual(linked.count, 2)
        XCTAssertTrue((linked.first as? UIImage) === bookmark)
        let website = try XCTUnwrap(linked.last as? URL)
        XCTAssertEqual(website.absoluteString, "https://swordlab.dev/products/orna/")
    }

    @MainActor
    func testShareUsesNoPhotosPermissionAndCancelsExactlyOnce() async throws {
        let source = UIView(frame: CGRect(x: 0, y: 0, width: 800, height: 1100))
        let encoded = try XCTUnwrap(image().pngData()).base64EncodedString()
        let body = ["type": "bookmark", "action": "share", "png": encoded]
        var presented: UIActivityViewController?
        var count = 0
        let exporter = BookmarkExport(actions: .init(
            authorize: { XCTFail("Sharing cannot ask for Photos access"); return .denied },
            write: { _ in XCTFail("Sharing cannot write to Photos") },
            present: { sheet, host in
                count += 1
                XCTAssertTrue(host === source)
                if let anchor = sheet.popoverPresentationController {
                    XCTAssertTrue(anchor.sourceView === source)
                    XCTAssertTrue(source.bounds.contains(anchor.sourceRect))
                }
                if count == 1 { presented = sheet }
                else { sheet.completionWithItemsHandler?(nil, true, nil, nil) }
                return true // No system presentation in tests.
            }
        ))
        let pending = Task { @MainActor in await exporter.handle(body, from: source) { true } }
        for _ in 0..<100 where presented == nil { try await Task.sleep(for: .milliseconds(50)) }
        guard let stale = presented?.completionWithItemsHandler else {
            pending.cancel()
            XCTFail("The mock presenter never received the share sheet")
            return
        }
        let duplicate = await exporter.handle(body, from: source) { true }
        XCTAssertEqual(duplicate, "cancelled")
        XCTAssertEqual(count, 1)
        exporter.cancel()
        let closed = await pending.value
        XCTAssertEqual(closed, "cancelled")
        stale(nil, true, nil, nil)
        var linked: [String: Any] = body
        for value in [1, "true", NSNull(), "https://example.invalid/private"] as [Any] {
            linked["includeWebsite"] = value
            let result = await exporter.handle(linked, from: source) { true }
            XCTAssertEqual(result, "failed")
        }
        linked["includeWebsite"] = true
        linked["url"] = "https://example.invalid/private"
        let extra = await exporter.handle(linked, from: source) { true }
        XCTAssertEqual(extra, "failed")
        XCTAssertEqual(count, 1)
        linked.removeValue(forKey: "url")
        let shared = await exporter.handle(linked, from: source) { true }
        XCTAssertEqual(shared, "shared")
        XCTAssertEqual(count, 2)
    }
}
