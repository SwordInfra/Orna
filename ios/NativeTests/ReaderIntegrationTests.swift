import XCTest
import UIKit
import WebKit
@testable import Orna

/// Runs in the simulator host app. Never signs in or changes the app's auth flow.
final class ReaderIntegrationTests: XCTestCase {
    @MainActor
    func testReadingAppearanceIsPrivateToOneAccountAndEnrollment() throws {
        let suite = "ReaderTest." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let parts = ["reader", "book", "1"]
        let original = try XCTUnwrap(ReaderView.Appearance(parts, defaults: defaults))
        XCTAssertFalse(original.reflow)
        XCTAssertEqual(original.fontSize, 20)
        original.reflow = true
        original.fontSize = 26
        original.palette = "night"
        let reopened = try XCTUnwrap(ReaderView.Appearance(parts, defaults: defaults))
        XCTAssertTrue(reopened.reflow)
        XCTAssertEqual(reopened.fontSize, 26)
        XCTAssertEqual(reopened.palette, "night")
        for other in [["reader", "other", "1"], ["another", "book", "1"], ["reader", "book", "2"]] {
            let fresh = try XCTUnwrap(ReaderView.Appearance(other, defaults: defaults))
            XCTAssertFalse(fresh.reflow)
            XCTAssertEqual(fresh.fontSize, 20)
            XCTAssertNil(fresh.palette)
        }
        reopened.reflow = false
        XCTAssertFalse(original.reflow)
        XCTAssertEqual(original.fontSize, 26)
    }

    @MainActor
    func testReadingDefaultsApplyOnlyToNewBooksAndRespectExplicitOriginal() throws {
        let suite = "ReaderTest." + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(true, forKey: "orna.reader.defaultReflow")
        defaults.set(26, forKey: "orna.reader.defaultFontSize")
        defaults.set("warm", forKey: "orna.reader.paper")
        let book = try XCTUnwrap(ReaderView.Appearance(["me", "book", "1"], defaults: defaults))
        XCTAssertTrue(book.reflow)
        XCTAssertEqual(book.fontSize, 26)
        XCTAssertEqual(book.paper, "warm")
        book.rememberDefaults()
        let savedMode = try XCTUnwrap(defaults.dictionaryRepresentation().keys.first { $0.hasPrefix("orna.reader.book.") && !$0.hasSuffix(".size") })
        defaults.set("original", forKey: savedMode + ".palette") // Legacy automatic snapshot.
        defaults.set(false, forKey: "orna.reader.defaultReflow")
        defaults.set(23, forKey: "orna.reader.defaultFontSize")
        defaults.set("green", forKey: "orna.reader.paper")
        let other = try XCTUnwrap(ReaderView.Appearance(["me", "other", "1"], defaults: defaults))
        XCTAssertFalse(other.reflow)
        XCTAssertEqual(other.fontSize, 20)
        XCTAssertEqual(other.paper, "green")
        XCTAssertTrue(book.reflow)
        XCTAssertEqual(book.fontSize, 26)
        XCTAssertEqual(book.paper, "green")
        book.palette = "original"
        XCTAssertEqual(ReaderView.Appearance(["me", "book", "1"], defaults: defaults)?.paper, "original")
        book.reflow = false
        defaults.set(true, forKey: "orna.reader.defaultReflow")
        XCTAssertFalse(book.reflow)
        XCTAssertTrue(other.reflow)

        let legacy = ["me", "legacy", "1"]
        let old = try XCTUnwrap(ReaderView.Appearance(legacy, defaults: defaults))
        old.palette = "night"
        defaults.set(28, forKey: "orna.reader.defaultFontSize")
        let reopened = try XCTUnwrap(ReaderView.Appearance(legacy, defaults: defaults))
        reopened.rememberDefaults()
        XCTAssertFalse(reopened.reflow)
        XCTAssertEqual(reopened.fontSize, 20)
        XCTAssertEqual(reopened.paper, "night")
    }

    @MainActor
    func testOnlyBodySelectionsSuppressTheReadersOwnContextMenu() {
        let web = ReaderWebView(frame: .zero, configuration: WKWebViewConfiguration())
        let other = ReaderWebView(frame: .zero, configuration: WKWebViewConfiguration())
        XCTAssertTrue(web.configuration.preferences.isTextInteractionEnabled)
        XCTAssertFalse(web.suppressesMenu(in: .context))
        web.selectingBody = true
        XCTAssertTrue(web.suppressesMenu(in: .context))
        XCTAssertFalse(web.suppressesMenu(in: .main))
        XCTAssertFalse(other.suppressesMenu(in: .context))
        web.selectingBody = false
        XCTAssertFalse(web.suppressesMenu(in: .context))
        XCTAssertTrue(web.configuration.preferences.isTextInteractionEnabled)
    }

    @MainActor
    func testNavigationDeadlineIsCancelledWhenReaderHTMLCommits() async throws {
        var exits: [ReaderView.CloseReason] = []
        let reader = ReaderView(file: URL(fileURLWithPath: "/unused.pdf"), title: "Startup", page: 1,
                                onPage: { _ in XCTFail("Unexpected page") }, onClose: { exits.append($0) })
        let coordinator = reader.makeCoordinator()
        let web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        coordinator.host = web
        coordinator.expectOpen(within: .seconds(15), navigationTimeout: .milliseconds(20))
        coordinator.webView(web, didCommit: nil)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(exits.isEmpty)
        XCTAssertTrue(coordinator.waitingForOpen)
        coordinator.invalidate()
        coordinator.webView(web, didCommit: nil)
        XCTAssertFalse(coordinator.waitingForOpen)
    }

    @MainActor
    func testMissingBridgeFailsOnceAndReturnsToShelf() async throws {
        var exits: [ReaderView.CloseReason] = []
        let reader = ReaderView(file: URL(fileURLWithPath: "/unused.pdf"), title: "No bridge", page: 1,
                                onPage: { _ in XCTFail("Unexpected page") }, onClose: { exits.append($0) })
        let coordinator = reader.makeCoordinator()
        let web = reader.makeWebView(coordinator: coordinator, handshakeTimeout: .milliseconds(150),
                                     navigationTimeout: .milliseconds(150))
        defer { ReaderView.dismantleUIView(web, coordinator: coordinator) }
        // Remove the bridge before the main actor yields to WebKit. The HTML
        // can still load successfully, so navigation failures alone cannot help.
        web.configuration.userContentController.removeScriptMessageHandler(forName: "reader", contentWorld: .page)
        for _ in 0..<100 where exits.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(exits, [.failed])
        coordinator.webViewWebContentProcessDidTerminate(web)
        coordinator.close()
        XCTAssertEqual(exits, [.failed])
    }

    @MainActor
    func testDismantlingDuringStartupCancelsTimeoutWithoutReportingFailure() async throws {
        var exits: [ReaderView.CloseReason] = []
        let reader = ReaderView(file: URL(fileURLWithPath: "/unused.pdf"), title: "Sign out", page: 1,
                                onPage: { _ in XCTFail("Unexpected page") }, onClose: { exits.append($0) })
        let coordinator = reader.makeCoordinator()
        let web = reader.makeWebView(coordinator: coordinator, handshakeTimeout: .milliseconds(50),
                                     navigationTimeout: .milliseconds(50))
        XCTAssertTrue(coordinator.waitingForOpen)
        ReaderView.dismantleUIView(web, coordinator: coordinator)
        XCTAssertFalse(coordinator.waitingForOpen)
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(exits.isEmpty)
    }

    // Select the real PDF.js text. A DOM click must reach the UI without
    // authorizing a translation through the native message handler.
    @MainActor
    private func attemptSyntheticTranslation(in web: WKWebView) async throws {
        let reader = try XCTUnwrap(web as? ReaderWebView)
        XCTAssertTrue(web.uiDelegate === reader)
        let deadline = Date().addingTimeInterval(15)
        var state = "waiting for page"
        while Date() < deadline {
            let result = try await web.evaluateJavaScript("""
                (() => {
                  const page = document.querySelector('.pdf-page[data-page="2"][data-rendered=true]');
                  const mark = page?.querySelector(
                    '.highlight-layer[aria-hidden=true] > .highlight-rect[data-color="2"][data-id="00000000-0000-4000-8000-000000000002"]'
                  );
                  if (!mark) return 'waiting for highlight';
                  const box = mark.getBoundingClientRect(), style = getComputedStyle(mark);
                  if (!box.width || !box.height || style.visibility === 'hidden' || style.pointerEvents !== 'none')
                    return 'highlight hidden or intercepting text selection';
                  const toolbar = document.getElementById('selection-toolbar');
                  const button = document.getElementById('selection-translate');
                  if (typeof button?.onclick !== 'function') return 'waiting for selection handlers';
                  const text = [...page.querySelectorAll('.textLayer span')].find(node => node.textContent.trim());
                  if (!text) return 'waiting for text';
                  const selected = window.getSelection();
                  if (!selected?.toString().trim() || !page.contains(selected.anchorNode)) {
                    const range = document.createRange();
                    range.selectNodeContents(text);
                    selected.removeAllRanges();
                    selected.addRange(range);
                    document.dispatchEvent(new Event('selectionchange'));
                    return 'selecting PDF text';
                  }
                  if (!toolbar || toolbar.hidden || button.disabled || !button.getClientRects().length) {
                    // A late initial layout can dismiss the selection toolbar.
                    document.dispatchEvent(new Event('selectionchange'));
                    return 'waiting for translation action';
                  }
                  return 'selected';
                })()
                """)
            state = result as? String ?? "missing reader state"
            if state == "selected", reader.suppressesMenu(in: .context) {
                // The scope notification alone must never clear the selection.
                let clicked = try await web.evaluateJavaScript("""
                    (() => {
                      if (!getSelection()?.toString().trim()) return false;
                      document.getElementById('selection-translate').click();
                      return true;
                    })()
                    """)
                if clicked as? Bool == true { return }
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTFail("Reader selection unavailable, \(state)")
        throw URLError(.cannotDecodeContentData)
    }

    @MainActor
    func testBundledReaderRestoresAndReportsANewPage() async throws {
        try await exerciseBundledReader(withHighlight: false)
    }

    @MainActor
    func testBundledHighlightAndSyntheticTranslationClick() async throws {
        try await exerciseBundledReader(withHighlight: true)
    }

    @MainActor
    private func exerciseBundledReader(withHighlight: Bool) async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".pdf")
        defer { try? FileManager.default.removeItem(at: file) }
        let format = UIGraphicsPDFRendererFormat()
        format.documentInfo = [kCGPDFContextAuthor as String: "Orna QA"]
        let pdf = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 400, height: 830), format: format)
        try pdf.writePDF(to: file) { context in
            for number in 1...3 {
                context.beginPage()
                let text = "Page \(number)" as NSString
                text.draw(at: CGPoint(x: 40, y: 90), withAttributes: [.font: UIFont.systemFont(ofSize: 20)])
            }
        }
        let rangedPDF: Data?
        if withHighlight {
            // Insert whitespace *after* the xref table so the PDF stays valid
            // and its last block is required to find the startxref pointer.
            var bytes = try Data(contentsOf: file)
            let marker = try XCTUnwrap(bytes.range(of: Data("startxref".utf8), options: .backwards))
            bytes.insert(contentsOf: Data(repeating: 10, count: PDFRanges.chunkSize), at: marker.lowerBound)
            rangedPDF = bytes
            try Data(bytes.prefix(PDFRanges.chunkSize)).write(to: file, options: .atomic)
        } else {
            rangedPDF = nil
        }

        @MainActor
        func keyWindow() -> UIWindow? {
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.first { $0.isKeyWindow }
        }
        for _ in 0..<100 where keyWindow() == nil { try await Task.sleep(nanoseconds: 100_000_000) }
        let window = try XCTUnwrap(keyWindow())
        var pages: [Int] = []
        var pageCount = 0
        var ready = false
        var blocks = Set<Int>()
        var painted = false
        var annotationReads = 0
        var author: String?
        var closed = false
        let title = "<b>Reader fixture</b>"
        let reader = ReaderView(file: file, title: title, page: 2,
                                onPage: { pages.append($0) }, onClose: { reason in
                                    XCTAssertEqual(reason, .back)
                                    closed = true
                                },
                                onTranslate: { _, _ in
                                    XCTFail("Reading, navigating or programmatic clicks must never submit a translation")
                                    throw CancellationError()
                                },
                                onTranslationSettings: { XCTFail("Unexpected account settings request") },
                                onMetadata: { author = $0; pageCount = $1 },
                                onPainted: {
                                    XCTAssertTrue(ready, "The loading screen hands off to the Reader before paint")
                                    painted = true
                                },
                                onAnnotations: { digest in
                                    XCTAssertTrue(painted, "Annotations cannot delay first paint")
                                    XCTAssertEqual(pageCount, 3)
                                    XCTAssertEqual(digest.count, 64)
                                    XCTAssertTrue(digest.allSatisfy { $0.isHexDigit })
                                    annotationReads += 1
                                    // Offline annotations must not interrupt author lookup or navigation.
                                    guard withHighlight else { return nil }
                                    return """
                                    {"version":1,"fingerprint":"\(digest)","items":[
                                      {"id":"00000000-0000-4000-8000-000000000002","color":2,"rects":[[2,35,706,155,742]]}
                                    ]}
                                    """
                                },
                                rangeLength: rangedPDF?.count,
                                readBlock: { index in
                                    let source = try XCTUnwrap(rangedPDF)
                                    XCTAssertTrue(ready)
                                    blocks.insert(index)
                                    let start = index * PDFRanges.chunkSize
                                    return source.subdata(in: start..<min(start + PDFRanges.chunkSize, source.count))
                                },
                                knownPages: 3,
                                onReady: {
                                    XCTAssertFalse(ready)
                                    ready = true
                                })
        let coordinator = reader.makeCoordinator()
        // A new simulator WebContent process can take over 18s to launch.
        // Keep one 35s page budget including cold startup. The bridge still
        // has its normal 15s deadline after commit, within that same budget.
        let pageBudget = 35
        let started = Date()
        let web = reader.makeWebView(coordinator: coordinator, navigationTimeout: .seconds(pageBudget))
        web.frame = window.bounds
        window.addSubview(web)
        defer {
            ReaderView.dismantleUIView(web, coordinator: coordinator)
            web.removeFromSuperview()
        }

        // Observe the actual PDF.js canvas and messages. Do not invoke the
        // native handler directly or install a replacement JavaScript bridge.
        @MainActor
        func waitForPage(_ page: Int, from start: Date = Date()) async throws {
            let deadline = start.addingTimeInterval(TimeInterval(pageBudget))
            var state = "loading"
            while !closed && Date() < deadline {
                if !web.isLoading, web.url == ReaderView.Coordinator.startURL {
                    let result = try await web.evaluateJavaScript("""
                        (() => {
                          const status = document.getElementById('status');
                          const stage = status?.dataset.stage;
                          if (stage !== 'ready') return stage || 'opening';
                          if (!status.hidden) return 'loading screen still visible';
                          const canvas = document.querySelector('.pdf-page[data-page="\(page)"][data-painted=true] canvas');
                          return canvas?.width && document.getElementById('page-number').value === '\(page)'
                            ? 'painted' : 'pending';
                        })()
                        """)
                    state = result as? String ?? "missing status"
                    if state == "painted" { return }
                    if state == "error" { break }
                }
                try await Task.sleep(nanoseconds: 100_000_000)
            }
            XCTFail("Reader failed on page \(page), stage \(state), closed \(closed)")
            throw URLError(.cannotDecodeContentData)
        }

        try await waitForPage(2, from: started)
        print("Orna Reader open to first canvas including WebContent startup (s): \(Date().timeIntervalSince(started))")
        XCTAssertTrue(ready)
        XCTAssertFalse(coordinator.waitingForOpen)
        XCTAssertTrue(pages.isEmpty, "Restoring a saved page must not write progress")
        XCTAssertEqual(pageCount, 3)
        if withHighlight {
            XCTAssertTrue(blocks.contains(0) && blocks.contains(1), "Open both the initial block and the PDF trailer")
            try await attemptSyntheticTranslation(in: web)
        } else {
            XCTAssertTrue(blocks.isEmpty)
            // Check actual orna:// assets on a canvas. Loading an image alone
            // would not catch origin restrictions that taint PNG readback.
            let bookmark = try await web.callAsyncJavaScript("""
                const canvas = document.createElement('canvas');
                canvas.width = 1080;
                canvas.height = 1200;
                const context = canvas.getContext('2d');
                async function draw(src, mime, x, y, w, h) {
                    const blob = await (await fetch(src)).blob();
                    if (blob.type !== mime) throw new Error('Unexpected bookmark asset type');
                    const url = URL.createObjectURL(blob);
                    try {
                        const image = new Image();
                        image.src = url;
                        await image.decode();
                        context.drawImage(image, x, y, w, h);
                    } finally { URL.revokeObjectURL(url); }
                }
                await draw('assets/bookmark-scenes.webp', 'image/webp', 0, 0, 1080, 540);
                await draw(document.getElementById('loading-logo').src, 'image/png', 32, 1040, 128, 128);
                for (const name of ['wen', 'brush', 'cormorant-garamond', 'lora', 'inter', 'caveat']) {
                    const font = await (await fetch('assets/bookmark-fonts/' + name + '.woff2')).blob();
                    if (font.type !== 'font/woff2') throw new Error('Unexpected font MIME type: ' + name);
                    await new FontFace('BookmarkTest', await font.arrayBuffer()).load();
                }
                return canvas.toDataURL('image/png').split(',')[1];
                """, arguments: [:], in: nil, contentWorld: .page)
            let encoded = try XCTUnwrap(bookmark as? String)
            XCTAssertNotNil(BookmarkExport.sanitizedPNG(encoded))
            // Exports default to disabled. No Photos permission or share sheet.
            let result = try await web.callAsyncJavaScript("""
                const reader = window.webkit.messageHandlers.reader;
                const share = {type: 'bookmark', action: 'share', png};
                return [
                    await reader.postMessage({type: 'bookmark', action: 'save', png}),
                    await reader.postMessage({...share, includeWebsite: true}),
                    await reader.postMessage({...share, includeWebsite: 1})
                ];
                """, arguments: ["png": encoded], in: nil, contentWorld: .page)
            XCTAssertEqual(result as? [String], ["cancelled", "cancelled", "failed"])
        }
        // An otherwise valid message carrying an arbitrary destination
        // must be rejected before the document's translation callback.
        let denied = try await web.callAsyncJavaScript("""
            return await window.webkit.messageHandlers.reader.postMessage({
              type:'translate', text:'fixture', target:'en', requestId:42, url:'https://invalid.test/'
            })
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual((denied as? [String: Any])?["ok"] as? Bool, false)
        if withHighlight {
            _ = try await web.evaluateJavaScript("""
                if (!document.getElementById('translation-panel').hidden)
                    document.getElementById('translation-close').click();
                getSelection()?.removeAllRanges();
                true
                """)
            let view = try XCTUnwrap(web as? ReaderWebView)
            for _ in 0..<50 where view.selectingBody { try await Task.sleep(for: .milliseconds(50)) }
            XCTAssertFalse(view.suppressesMenu(in: .context), "Form fields need their normal editing menu")
        }
        let paint = try await web.evaluateJavaScript("performance.getEntriesByName('orna.reader.firstPaint')[0].duration")
        let milliseconds = try XCTUnwrap(paint as? NSNumber)
        XCTAssertGreaterThan(milliseconds.doubleValue, 0)
        print("Orna Reader navigation to first canvas (ms): \(milliseconds)")
        for _ in 0..<100 where author == nil || annotationReads == 0 {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(author, "Orna QA")
        XCTAssertEqual(annotationReads, 1)
        XCTAssertTrue(pages.isEmpty)
        let renderedTitle = try await web.evaluateJavaScript("document.getElementById('reader-title').textContent")
        XCTAssertEqual(renderedTitle as? String, title)
        _ = try await web.evaluateJavaScript("document.getElementById('next').click(); true")
        try await waitForPage(3)
        for _ in 0..<50 where pages.isEmpty { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertEqual(pages, [3])
        XCTAssertEqual(annotationReads, 1, "A page turn must not download all annotations again")
        _ = try await web.evaluateJavaScript("document.getElementById('back').click(); true")
        for _ in 0..<50 where !closed { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertTrue(closed)
    }
}
