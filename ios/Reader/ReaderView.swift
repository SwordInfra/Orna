import SwiftUI
import UIKit
import WebKit
import ImageIO
import UniformTypeIdentifiers
import OSLog
import CryptoKit

/// Only PDF text uses Orna's floating toolbar. Leave WebKit's selection
/// gestures, handles, keyboard commands and form-field editing intact.
@MainActor
final class ReaderWebView: WKWebView, WKUIDelegate {
    var selectingBody = false {
        didSet {
            // A selection change can arrive after WebKit starts presentation.
            if selectingBody && !oldValue { dismissBodyMenuIfNeeded() }
        }
    }
    private var presentingEditMenu = false

    func suppressesMenu(in system: UIMenuSystem) -> Bool {
        selectingBody && system === UIMenuSystem.context
    }

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard suppressesMenu(in: builder.system) else { return }
        builder.replaceChildren(ofMenu: .root) { _ in [] }
    }

    func webView(_ webView: WKWebView, willPresentEditMenuWithAnimator animator: any UIEditMenuInteractionAnimating) {
        presentingEditMenu = true
        // Some system actions can be appended after the responder chain
        // builds the menu. Avoid re-entering UIKit during presentation.
        Task { @MainActor [weak self] in self?.dismissBodyMenuIfNeeded() }
    }

    func webView(_ webView: WKWebView, willDismissEditMenuWithAnimator animator: any UIEditMenuInteractionAnimating) {
        presentingEditMenu = false
    }

    private func dismissBodyMenuIfNeeded() {
        guard selectingBody, presentingEditMenu else { return }
        var views: [UIView] = [self]
        while let view = views.popLast() {
            for case let menu as UIEditMenuInteraction in view.interactions { menu.dismissMenu() }
            views.append(contentsOf: view.subviews)
        }
    }
}

/// The app owns authorization and transport. WebKit can request only numbered
/// blocks of this document and the Reader assets bundled with this build.
struct ReaderView: UIViewRepresentable {
    enum CloseReason: Equatable { case back, failed }

    let file: URL
    let title: String
    var readingKey: [String]? = nil
    let page: Int
    let onPage: (Int) -> Void
    let onClose: (CloseReason) -> Void
    var onTranslate: ReaderTranslationBridge.Translate? = nil
    var onTranslationSettings: @MainActor () -> Void = {}
    var onMetadata: (String?, Int) -> Void = { _, _ in }
    var onChapter: (String, Int) -> Void = { _, _ in }
    var onFailure: (Book.SourceFailure.Kind) -> Void = { _ in }
    var onPainted: () -> Void = {}
    var onAnnotations: @MainActor (String) async -> String? = { _ in nil }
    var needsThumbnail = false
    var onThumbnail: (Data) -> Void = { _ in }
    var cachedThumbnail: () async -> Data? = { nil }
    var rangeLength: Int? = nil
    var readBlock: (@MainActor (Int) async throws -> Data)? = nil
    var knownPages = 0
    var onPaper: (String) -> Void = { _ in }
    var onReady: () -> Void = {}
    var canExportBookmark: @MainActor () -> Bool = { false }
    var timing: (start: ContinuousClock.Instant, source: String)? = nil

    // Bound both allocations. Check the image header before decoding pixels,
    // then verify the dimensions of the actual decoded JPEG.
    static func thumbnail(_ encoded: String) -> Data? {
        let maxBytes = 128 * 1024
        guard encoded.utf8.count <= ((maxBytes + 2) / 3) * 4,
              let data = Data(base64Encoded: encoded), data.count <= maxBytes,
              let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source), type as String == UTType.jpeg.identifier,
              CGImageSourceGetCount(source) == 1,
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = info[kCGImagePropertyPixelWidth] as? Int, (1...256).contains(width),
              let height = info[kCGImagePropertyPixelHeight] as? Int, (1...384).contains(height),
              let image = CGImageSourceCreateImageAtIndex(
                source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
              ),
              image.width == width, image.height == height,
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { return nil }
        return data
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        makeWebView(coordinator: context.coordinator)
    }

    @MainActor
    func makeWebView(coordinator: Coordinator, handshakeTimeout: Duration = .seconds(15),
                     navigationTimeout: Duration = .seconds(20)) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(coordinator, forURLScheme: "orna")
        config.userContentController.addScriptMessageHandler(
            coordinator, contentWorld: .page, name: "reader"
        )
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("-testReaderSelection") {
            // Report only interaction state in the fixture's accessibility
            // tree so a failed long press can be diagnosed from the CI log.
            let trace = WKUserScript(source: """
            (() => {
                const counts = {};
                const events = [];
                const title = document.getElementById('reader-title');
                const bar = document.getElementById('selection-toolbar');
                const update = () => {
                    const s = getSelection();
                    title.setAttribute('aria-label', JSON.stringify({...counts, events,
                        length:s.toString().length, hidden:bar.hidden,
                        ready:!!document.getElementById('selection-copy').onclick}));
                };
                for (const kind of ['pointerdown','pointerup','pointercancel','selectionchange',
                                    'touchstart','touchend','touchcancel','click']) {
                    document.addEventListener(kind, event => {
                        counts[kind] = (counts[kind] || 0) + 1;
                        const target = event.target.closest?.('button')?.id || '-';
                        events.push(kind + '/' + target + '/' + getSelection().toString().length);
                        if (events.length > 13) events.shift();
                        requestAnimationFrame(update);
                    }, true);
                }
                new MutationObserver(update).observe(bar, {attributes:true, attributeFilter:['hidden']});
            })();
            """, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
            config.userContentController.addUserScript(trace)
        }
        #endif
        let web = ReaderWebView(frame: .zero, configuration: config)
        web.uiDelegate = web
        web.navigationDelegate = coordinator
        web.allowsLinkPreview = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        coordinator.host = web
        coordinator.expectOpen(within: handshakeTimeout, navigationTimeout: navigationTimeout)
        web.load(URLRequest(url: Coordinator.startURL))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        // Reconstruct the reader, including the private scheme handler, when
        // changing documents. SwiftUI updates for progress must never reload it.
        if file != context.coordinator.reader.file {
            context.coordinator.close()
        } else {
            // The scene may have been inactive when the Reader was created.
            context.coordinator.canExportBookmark = canExportBookmark
        }
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.invalidate()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "reader", contentWorld: .page)
        web.uiDelegate = nil
        web.navigationDelegate = nil
        web.stopLoading()
    }

    @MainActor
    // Mode and size are frozen at first use. Paper follows the device until explicitly chosen.
    // Preferences stay on this device. The key contains no readable account or URL.
    struct Appearance {
        private let key: String
        private let defaults: UserDefaults
        private let inheritsDefaults: Bool
        init?(_ parts: [String]?, defaults: UserDefaults = .standard) {
            guard let parts, let data = try? JSONEncoder().encode(parts) else { return nil }
            self.defaults = defaults
            let prefix = "orna.reader.book." + Data(SHA256.hash(data: data)).base64EncodedString()
            key = prefix
            // Older builds removed the mode key for Original. A saved size or
            // paper alone still identifies this enrollment as an existing book.
            inheritsDefaults = [prefix, prefix + ".size", prefix + ".palette"].allSatisfy {
                defaults.object(forKey: $0) == nil
            }
        }

        var reflow: Bool {
            get { (defaults.object(forKey: key) as? Bool) ?? (inheritsDefaults && defaults.bool(forKey: "orna.reader.defaultReflow")) }
            nonmutating set { defaults.set(newValue, forKey: key) }
        }

        var fontSize: Int {
            get {
                let size = (defaults.object(forKey: key + ".size") as? Int)
                    ?? (inheritsDefaults ? defaults.integer(forKey: "orna.reader.defaultFontSize") : 20)
                return (14...32).contains(size) && size.isMultiple(of: 2) ? size : 20
            }
            nonmutating set { defaults.set(newValue, forKey: key + ".size") }
        }

        var palette: String? {
            get {
                // Legacy builds also wrote "original" automatically on first open.
                let value = defaults.string(forKey: key + ".palette")
                return value == "original" && !defaults.bool(forKey: key + ".explicitPaper") ? nil : value
            }
            nonmutating set {
                defaults.set(newValue, forKey: key + ".palette")
                defaults.set(newValue == "original", forKey: key + ".explicitPaper")
            }
        }

        var paper: String {
            palette ?? defaults.string(forKey: "orna.reader.paper") ?? "original"
        }

        func rememberDefaults() {
            if defaults.object(forKey: key) == nil { defaults.set(reflow, forKey: key) }
            if defaults.object(forKey: key + ".size") == nil { defaults.set(fontSize, forKey: key + ".size") }
        }
    }

    @MainActor
    final class Coordinator: NSObject, WKURLSchemeHandler, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
        static let startURL = URL(string: "orna://reader/index.html")!
        private let appearance: Appearance?
        private let folder = Bundle.main.resourceURL?.appendingPathComponent("OrnaReader", isDirectory: true)
        let reader: ReaderView
        weak var host: WKWebView?
        private var closed = false
        private var total = 0
        private var length = 0
        private var failed = false
        private var bridgeAt: ContinuousClock.Instant?
        private var receivedAuthor = false
        private var receivedThumbnail = false
        private var requestedAnnotations = false
        private var handshake: Task<Void, Never>?
        private var bridgeTimeout: Duration?
        var waitingForOpen: Bool { handshake != nil }
        private var deliveries = [ObjectIdentifier: Task<Void, Never>]()
        private let translations = ReaderTranslationBridge()
        private let bookmarks = BookmarkExport()
        var canExportBookmark: @MainActor () -> Bool

        init(_ reader: ReaderView) {
            self.reader = reader
            canExportBookmark = reader.canExportBookmark
            appearance = Appearance(reader.readingKey)
        }

        // A cold WebKit process can consume most of the launch time before
        // reader.js gets to run. Give the bridge one bounded window after
        // the local HTML commits. Neither deadline covers PDF parsing.
        func expectOpen(within timeout: Duration, navigationTimeout: Duration) {
            bridgeTimeout = timeout
            armDeadline(navigationTimeout)
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            guard webView === host, !closed, let timeout = bridgeTimeout else { return }
            bridgeTimeout = nil
            armDeadline(timeout)
        }

        private func armDeadline(_ timeout: Duration) {
            handshake?.cancel()
            handshake = Task { @MainActor [weak self] in
                do { try await Task.sleep(for: timeout) } catch { return }
                guard !Task.isCancelled else { return }
                self?.close(.failed)
            }
        }

        private func cancelHandshake() {
            bridgeTimeout = nil
            handshake?.cancel()
            handshake = nil
        }

        func invalidate() {
            closed = true
            (host as? ReaderWebView)?.selectingBody = false
            translations.cancel()
            bookmarks.cancel()
            cancelHandshake()
            deliveries.values.forEach { $0.cancel() }
            deliveries.removeAll()
        }

        func close(_ reason: CloseReason = .back) {
            guard !closed else { return }
            invalidate()
            reader.onClose(reason)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard !closed, action.targetFrame?.isMainFrame == true,
                  action.request.url == Self.startURL else { return .cancel }
            return .allow
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { close(.failed) }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) { close(.failed) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!,
                     withError error: Error) { close(.failed) }

        func userContentController(_ userContentController: WKUserContentController,
                                   didReceive message: WKScriptMessage) async -> (Any?, String?) {
            guard !closed, message.webView === host, message.frameInfo.isMainFrame,
                  message.frameInfo.request.url == Self.startURL,
                  let body = message.body as? [String: Any] else { return (nil, "inactive") }
            switch body["type"] as? String {
            case "open":
                guard waitingForOpen else { return (nil, "inactive") }
                let size = reader.rangeLength ?? (try? reader.file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                guard (1...PDFRanges.maxBytes).contains(size) else {
                    close(.failed)
                    return (nil, "invalid length")
                }
                length = size
                bridgeAt = ContinuousClock.now
                cancelHandshake()
                reader.onReady()
                let palette = appearance?.paper ?? UserDefaults.standard.string(forKey: "orna.reader.paper") ?? "original"
                reader.onPaper(palette)
                return (["title": reader.title, "page": reader.page, "palette": palette,
                         "length": length, "pages": reader.knownPages,
                         "reflow": appearance?.reflow ?? false, "fontSize": appearance?.fontSize ?? 20,
                         "needsThumbnail": reader.needsThumbnail], nil)
            case "failure":
                guard !waitingForOpen, !failed, total == 0 else { return (nil, "invalid failure") }
                let reason: Book.SourceFailure.Kind
                switch body["reason"] as? String {
                case "invalid_pdf": reason = .invalidPDF
                case "too_many_pages": reason = .tooManyPages
                default: return (nil, "invalid failure")
                }
                failed = true
                reader.onFailure(reason)
            case "document":
                guard let count = body["pages"] as? Int, (1...20_000).contains(count),
                      !waitingForOpen, !failed, total == 0 else { return (nil, "invalid document") }
                total = count
                reader.onMetadata(nil, count)
            case "painted":
                guard total > 0, let bridgeAt else { return (nil, "invalid paint") }
                self.bridgeAt = nil
                appearance?.rememberDefaults()
                reader.onPainted()
                // Fixed source labels only. Never log a title, URL, book or account ID.
                if let timing = reader.timing {
                    let bridgeMS = Int(timing.start.duration(to: bridgeAt) / .milliseconds(1))
                    let paintMS = Int(timing.start.duration(to: ContinuousClock.now) / .milliseconds(1))
                    let log = Logger(subsystem: "dev.swordlab.orna", category: "Reader")
                    log.info("Open source=\(timing.source, privacy: .public) bridge_ms=\(bridgeMS) first_canvas_ms=\(paintMS)")
                }
            case "selectionScope":
                guard total > 0, !failed, body.count == 2, let value = body["body"] as? Bool,
                      let web = host as? ReaderWebView else { return (nil, "invalid selection scope") }
                web.selectingBody = value
            case "annotations":
                // A range-backed file only contains block zero. The open
                // handshake validated the length of the entire PDF.
                guard total > 0, bridgeAt == nil, !failed, !requestedAnnotations, body.count == 2,
                      let identity = body["identity"] as? String,
                      PDFAnnotations.validIdentity(identity, bytes: length) else { return (nil, "invalid identity") }
                requestedAnnotations = true
                // Web Crypto is not guaranteed on the private orna: scheme.
                let digest = SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
                let snapshot = await reader.onAnnotations(digest)
                guard !closed, message.webView === host else { return (nil, "inactive") }
                return (snapshot, nil)
            case "author":
                guard total > 0, !receivedAuthor, let name = body["name"] as? String,
                      !name.isEmpty, name.count <= 200 else { return (nil, "invalid author") }
                receivedAuthor = true
                reader.onMetadata(name, total)
            case "cachedThumbnail":
                guard total > 0, !failed, let data = await reader.cachedThumbnail(),
                      !closed, data.count <= CoverCache.maxJPEG else { return (nil, nil) }
                return (data.base64EncodedString(), nil)
            case "thumbnail":
                guard reader.needsThumbnail, total > 0, !receivedThumbnail,
                      let encoded = body["jpeg"] as? String,
                      let data = ReaderView.thumbnail(encoded) else { return (nil, "invalid thumbnail") }
                receivedThumbnail = true
                reader.onThumbnail(data)
            case "page":
                guard let page = body["page"] as? Int, page > 0, page <= total else {
                    return (nil, "invalid page")
                }
                reader.onPage(page)
            case "reflow":
                guard total > 0, let appearance, let enabled = body["enabled"] as? Bool else {
                    return (nil, "invalid layout")
                }
                appearance.reflow = enabled
            case "fontSize":
                guard total > 0, let appearance, let size = body["fontSize"] as? Int, (14...32).contains(size),
                      size.isMultiple(of: 2) else { return (nil, "invalid font size") }
                appearance.fontSize = size
            case "translate", "cancelTranslation", "translationSettings":
                guard total > 0, bridgeAt == nil, !waitingForOpen, !failed,
                      let web = host, message.webView === web, web.url == Self.startURL,
                      let translate = reader.onTranslate else { return (nil, "inactive") }
                let result = await translations.handle(body, translate: translate, settings: reader.onTranslationSettings)
                guard !closed, web === host, web.url == Self.startURL else { return (nil, "inactive") }
                return (result, nil)
            case "bookmark":
                guard let web = host else { return ("cancelled", nil) }
                let result = await bookmarks.handle(body, from: web) { [weak self, weak web] in
                    guard let self, let web, !self.closed, !self.failed, !self.waitingForOpen,
                          self.total > 0, self.bridgeAt == nil, self.host === web, web.url == Self.startURL,
                          let window = web.window, window.isKeyWindow,
                          window.windowScene?.activationState == .foregroundActive else { return false }
                    return self.canExportBookmark()
                }
                return (result, nil)
            case "palette":
                guard let value = body["palette"] as? String,
                      ["original", "warm", "green", "night"].contains(value) else {
                    return (nil, "invalid palette")
                }
                appearance?.palette = value
                reader.onPaper(value)
            case "close":
                if let chapter = body["chapter"] as? String, !chapter.isEmpty,
                   let page = body["page"] as? Int, page > 0, page <= total {
                    reader.onChapter(String(chapter.prefix(160)), page)
                }
                close()
            default: return (nil, "unsupported request")
            }
            return (true, nil)
        }

        private func resource(_ url: URL) -> (URL, String)? {
            guard url.scheme == "orna", url.host == "reader", url.user == nil,
                  url.password == nil, url.port == nil, url.query == nil, url.fragment == nil,
                  let folder else { return nil }
            if url.path.hasPrefix("/document-block/") {
                guard reader.file.isFileURL, length > 0, !failed,
                      let index = Int(url.lastPathComponent), index >= 0,
                      index <= (length - 1) / PDFRanges.chunkSize,
                      url.absoluteString == "orna://reader/document-block/\(index)" else { return nil }
                return (reader.file, "application/pdf")
            }
            let file = folder.appendingPathComponent(url.path).standardizedFileURL
            guard file.path.hasPrefix(folder.standardizedFileURL.path + "/") else { return nil }
            let mime: String
            switch url.path {
            case "/index.html": mime = "text/html"
            case "/reader.js": mime = "text/javascript"
            case "/reader/view.css", "/mobile.css": mime = "text/css"
            case "/assets/icon-128.png", "/assets/icon-32.png": mime = "image/png"
            case "/assets/activity-landscape.webp", "/assets/bookmark-scenes.webp": mime = "image/webp"
            case "/assets/bookmark-fonts/wen.woff2", "/assets/bookmark-fonts/brush.woff2",
                 "/assets/bookmark-fonts/cormorant-garamond.woff2", "/assets/bookmark-fonts/lora.woff2",
                 "/assets/bookmark-fonts/inter.woff2", "/assets/bookmark-fonts/caveat.woff2":
                mime = "font/woff2"
            default:
                guard url.path.hasPrefix("/vendor/") else { return nil }
                switch file.pathExtension {
                case "js", "mjs": mime = "text/javascript"
                case "wasm": mime = "application/wasm"
                default: mime = "application/octet-stream"
                }
            }
            return (file, mime)
        }

        func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
            guard !closed, task.request.httpMethod == "GET", let url = task.request.url,
                  let (file, mime) = resource(url) else {
                task.didFailWithError(URLError(.unsupportedURL))
                return
            }
            // Do not deliver any callbacks after stop(), even when a queued read
            // races WebKit tearing down the view. Never base64-encode the PDF.
            let id = ObjectIdentifier(task)
            deliveries[id] = Task { @MainActor [weak self] in
                defer { self?.deliveries.removeValue(forKey: id) }
                do {
                    guard let self, !self.closed, !Task.isCancelled else { return }
                    let data: Data
                    if mime == "application/pdf", let index = Int(url.lastPathComponent) {
                        let offset = index * PDFRanges.chunkSize
                        let count = min(PDFRanges.chunkSize, self.length - offset)
                        if self.reader.rangeLength != nil {
                            guard let read = self.reader.readBlock else { throw URLError(.unsupportedURL) }
                            data = try await read(index)
                        } else {
                            data = try await Task.detached(priority: .userInitiated) {
                                let handle = try FileHandle(forReadingFrom: file)
                                defer { try? handle.close() }
                                try handle.seek(toOffset: UInt64(offset))
                                return try handle.read(upToCount: count) ?? Data()
                            }.value
                        }
                        guard data.count == count else { throw URLError(.badServerResponse) }
                    } else {
                        data = try await Task.detached(priority: .userInitiated) {
                            let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize
                            guard let size, size > 0, size <= PDFCopy.maxBytes else {
                                throw URLError(.dataLengthExceedsMaximum)
                            }
                            return try Data(contentsOf: file, options: .mappedIfSafe)
                        }.value
                    }
                    guard !Task.isCancelled, !self.closed else { return }
                    let headers = ["Content-Type": mime, "Cache-Control": "no-store",
                                   "Content-Length": String(data.count), "Access-Control-Allow-Origin": "*"]
                    guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                                                         headerFields: headers) else {
                        throw URLError(.badServerResponse)
                    }
                    task.didReceive(response)
                    let chunk = 512 * 1024
                    for offset in stride(from: 0, to: data.count, by: chunk) {
                        guard !Task.isCancelled else { return }
                        task.didReceive(data.subdata(in: offset..<min(offset + chunk, data.count)))
                        await Task.yield()
                    }
                    if !Task.isCancelled { task.didFinish() }
                } catch {
                    if !Task.isCancelled, self?.closed == false {
                        task.didFailWithError(URLError(.cannotLoadFromNetwork))
                    }
                }
            }
        }

        func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
            deliveries.removeValue(forKey: ObjectIdentifier(task))?.cancel()
        }
    }
}
