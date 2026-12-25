import XCTest
import UIKit
import WebKit
@testable import Orna

final class ReaderMediaTests: XCTestCase {
    @MainActor
    func testThumbnailRequiresASmallDecodableJPEG() async throws {
        @MainActor func render(_ width: Int, _ height: Int) -> UIImage {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let size = CGSize(width: width, height: height)
            return UIGraphicsImageRenderer(size: size, format: format).image { renderer in
                UIColor.orange.setFill()
                renderer.fill(CGRect(origin: .zero, size: size))
            }
        }
        let valid = render(256, 384)
        let jpeg = try XCTUnwrap(valid.jpegData(compressionQuality: 0.7))
        XCTAssertEqual(ReaderView.thumbnail(jpeg.base64EncodedString()), jpeg)
        let png = try XCTUnwrap(valid.pngData())
        XCTAssertNil(ReaderView.thumbnail(png.base64EncodedString()))
        for photo in [render(257, 384), render(256, 385)] {
            let bytes = try XCTUnwrap(photo.jpegData(compressionQuality: 0.7))
            XCTAssertNil(ReaderView.thumbnail(bytes.base64EncodedString()))
        }
        XCTAssertNil(ReaderView.thumbnail("data:image/jpeg;base64," + jpeg.base64EncodedString()))
        XCTAssertNil(ReaderView.thumbnail(jpeg.prefix(100).base64EncodedString()))
        XCTAssertNil(ReaderView.thumbnail((jpeg + Data(count: 128 * 1024)).base64EncodedString()))
    }

    @MainActor
    func testBundledReaderReportsEitherAThumbnailOrADocumentFailure() async throws {
        @MainActor func keyWindow() -> UIWindow? {
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first { $0.isKeyWindow }
        }
        for _ in 0..<100 where keyWindow() == nil { try await Task.sleep(for: .milliseconds(100)) }
        let window = try XCTUnwrap(keyWindow())
        let pdf = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 400, height: 830))
        let valid = pdf.pdfData { context in
            context.beginPage()
            ("First page" as NSString).draw(at: CGPoint(x: 20, y: 30), withAttributes: nil)
        }
        for data in [Data("%PDF-1.7\ncorrupt".utf8), valid] {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
            try data.write(to: file)
            defer { try? FileManager.default.removeItem(at: file) }
            var thumbnails = [Data]()
            var failures = [Book.SourceFailure.Kind]()
            let reader = ReaderView(file: file, title: "Reader fixture", page: 1,
                                    onPage: { _ in XCTFail("Unexpected progress") },
                                    onClose: { _ in XCTFail("Unexpected close") },
                                    onFailure: { failures.append($0) }, needsThumbnail: true,
                                    onThumbnail: { thumbnails.append($0) })
            let coordinator = reader.makeCoordinator()
            let web = reader.makeWebView(coordinator: coordinator)
            web.frame = window.bounds
            window.addSubview(web)
            defer {
                ReaderView.dismantleUIView(web, coordinator: coordinator)
                web.removeFromSuperview()
            }
            let timeout = Date().addingTimeInterval(35)
            while failures.isEmpty && thumbnails.isEmpty && Date() < timeout {
                try await Task.sleep(for: .milliseconds(100))
            }
            if data == valid {
                XCTAssertEqual(thumbnails.count, 1)
                XCTAssertTrue(failures.isEmpty)
            } else {
                XCTAssertEqual(failures, [.invalidPDF])
                XCTAssertTrue(thumbnails.isEmpty)
            }
        }
    }
}
