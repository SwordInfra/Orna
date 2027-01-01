import SwiftUI
#if DEBUG && targetEnvironment(simulator)
import UIKit
#endif

@main
@MainActor
struct OrnaApp: App {
    @StateObject private var model = MobileModel()
    @State private var readyFile: URL?
    @State private var readerPaper = "original"
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @AppStorage("appearance") private var appearance = 0

    var body: some Scene {
        WindowGroup {
            ZStack {
                OrnaStyle.background.ignoresSafeArea()
                ZStack {
                    Group {
                        if model.user != nil || model.starting || (model.hasSavedSession && model.busy) {
                            ShelfView(model: model)
                                .privacySensitive()
                        } else if model.hasSavedSession {
                            reconnect
                        } else {
                            LoginView(model: model)
                        }
                    }
                    .opacity(model.document == nil ? 1 : 0)
                    .allowsHitTesting(model.document == nil)
                    .accessibilityHidden(model.document != nil)
                    if let document = model.document {
                        ReaderView(file: document.file, title: document.book.title,
                                   readingKey: model.readingKey,
                                   page: document.book.page ?? 1,
                                   onPage: { model.observe($0, file: document.file) },
                                   onClose: { reason in
                                       guard document.file == model.document?.file else { return }
                                       model.closeDocument()
                                       if reason == .failed { model.errorMessage = "阅读器加载失败，请重新打开这份 PDF。" }
                                   },
                                   onTranslate: { text, target in
                                       try await model.translate(text, target: target, file: document.file)
                                   },
                                   onTranslationSettings: {
                                       guard phase == .active, !model.shielded, model.user != nil,
                                             document.file == model.document?.file else { return }
                                       openURL(ReaderTranslation.settingsURL)
                                   },
                                   onMetadata: { model.metadata(author: $0, pages: $1, file: document.file) },
                                   onChapter: { model.chapter($0, page: $1, file: document.file) },
                                   onFailure: { model.readerFailure($0, file: document.file) },
                                   onPainted: { model.readerPainted(file: document.file) },
                                   onAnnotations: { await model.annotations(file: document.file, fingerprint: $0) },
                                   needsThumbnail: model.needsThumbnail(document.book),
                                   onThumbnail: { model.thumbnail($0, file: document.file) },
                                   cachedThumbnail: { await model.cachedThumbnail(file: document.file) },
                                   rangeLength: document.copy.ranges?.length,
                                   readBlock: { try await model.readBlock($0, file: document.file) },
                                   knownPages: document.book.pageCount ?? 0,
                                   onPaper: { readerPaper = $0 },
                                   onReady: {
                                       if document.file == model.document?.file { readyFile = document.file }
                                   },
                                   canExportBookmark: {
                                       phase == .active && !model.shielded && model.user != nil &&
                                       model.document?.file == document.file
                                   },
                                   timing: document.timing)
                            .modifier(ReadingFrame(palette: readerPaper))
                            .id(document.file)
                            .allowsHitTesting(readyFile == document.file)
                            .accessibilityHidden(readyFile != document.file)
                        if readyFile != document.file {
                            ReaderOpening(book: document.book, preparing: true) {
                                if document.file == model.document?.file { model.closeDocument() }
                            }
                        }
                    }
                }
                .accessibilityHidden(phase != .active || model.shielded)
                .allowsHitTesting(phase == .active && !model.shielded)
                if phase != .active || model.shielded {
                    OrnaStyle.background.ignoresSafeArea()
                    if phase == .active && model.reconnectRequired { reconnect }
                    else { OrnaWordmark(wide: true) }
                }
            }
            .statusBarHidden(model.document != nil)
            .persistentSystemOverlays(model.document == nil ? .automatic : .hidden)
            .tint(OrnaStyle.purple)
            .preferredColorScheme(appearance == 0 ? nil : (appearance == 1 ? .light : .dark))
            .task {
                await model.start()
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(55)) } catch { return }
                    await model.heartbeat()
                }
            }
            .onChange(of: phase) { _, newPhase in
                if newPhase == .active { Task { await model.resume() } }
                else { model.suspend() }
            }
            #if DEBUG && targetEnvironment(simulator)
            .modifier(ReaderSelectionFixture())
            #endif
        }
    }

    private var reconnect: some View {
        GeometryReader { proxy in
            ScrollView {
                reconnectControls
                    .padding(20)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }

    private var reconnectControls: some View {
        VStack(spacing: 22) {
            OrnaWordmark(wide: true)
            Text(model.errorMessage ?? "需连接 Orna Cloud 验证设备。")
                .multilineTextAlignment(.center)
                .foregroundStyle(OrnaStyle.muted)
            if model.syncPending || model.syncFailure != nil {
                Text("本机有未同步的阅读进度。重新连接后可核对同步状态。")
                    .font(.footnote)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(OrnaStyle.muted)
            }
            Button {
                Task {
                    if model.user == nil { await model.retrySavedSession() }
                    else { await model.heartbeat() }
                }
            } label: {
                if model.busy { ProgressView().tint(.white) }
                else { Text("重新连接") }
            }
            .buttonStyle(OrnaActionStyle())
            .disabled(model.busy)
            SignOutButton(model: model)
        }
        .frame(maxWidth: 280)
    }
}

#if DEBUG && targetEnvironment(simulator)
// Replace the entire root, including its account startup task, for this test only.
@MainActor
private struct ReaderSelectionFixture: ViewModifier {
    private static let file: URL? = {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("reader-selection.pdf")
        let scrollable = ProcessInfo.processInfo.arguments.contains("-testReaderViewport")
        let pdf = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 480, height: scrollable ? 1440 : 720))
        do {
            try pdf.writePDF(to: url) { context in
                context.beginPage()
                ("Willow Meadow" as NSString).draw(at: CGPoint(x: 110, y: 150), withAttributes: [
                    .font: UIFont.monospacedSystemFont(ofSize: 32, weight: .regular),
                    .foregroundColor: UIColor.black
                ])
                if scrollable {
                    // Give fit-content enough ink to trim both margins on phones.
                    context.cgContext.setFillColor(UIColor.darkGray.cgColor)
                    context.cgContext.fill(CGRect(x: 110, y: 760, width: 260, height: 330))
                }
            }
            return url
        } catch { return nil }
    }()

    func body(content: Content) -> some View {
        if ProcessInfo.processInfo.arguments.contains("-testShare") {
            ShareFixture()
        } else if ProcessInfo.processInfo.arguments.contains("-testReaderSelection") {
            if let file = Self.file {
                ReaderView(file: file, title: "Selection", page: 1, onPage: { _ in }, onClose: { _ in })
            } else {
                Text("Failed to create selection fixture")
            }
        } else {
            content
        }
    }
}

// The same SwiftUI view as the embedded extension. Never load Keychain data here.
private struct ShareFixture: View {
    private static let file = ProcessInfo.processInfo.arguments.contains("dark")
    @State private var title = ShareFixture.file ? "瓦尔登湖" : "湖心亭看雪"
    @State private var selection = ShareSelection(id: ShareFixture.file ? "2" : nil, name: nil)
    @State private var message = ""

    var body: some View {
        let names = ["未分类", "文学随笔", "自然与地理", "Travel", "设计与艺术", "天文与物理", "计算机科学",
                     "历史与社会", "传记", "古典文学", "建筑", "摄影"]
        let counts = [8, 26, 14, 12, 21, 9, 35, 18, 6, 24, 5, 10]
        let rows = names.indices.map { ShareShelf(id: $0 == 0 ? nil : String($0), name: names[$0], count: counts[$0]) }
        if message.isEmpty {
            ShareShelfView(email: "reader@example.com", fileBytes: Self.file ? 2_800_000 : nil,
                url: URL(string: "https://zh.wikisource.org/wiki/Test")!, shelves: rows, existing: false,
                originalID: nil, title: $title, selection: $selection, saving: false, transferring: false, error: nil,
                cancel: { message = "Cancelled" }, submit: { message = selection.name ?? title })
                .frame(maxWidth: 390, maxHeight: 584)
        } else { Text(message).accessibilityIdentifier("share.result") }
    }
}
#endif
