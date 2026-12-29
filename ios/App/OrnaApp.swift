import SwiftUI

@main
@MainActor
struct OrnaApp: App {
    @StateObject private var model = MobileModel()
    @Environment(\.scenePhase) private var phase
    @AppStorage("appearance") private var appearance = 0

    var body: some Scene {
        WindowGroup {
            ZStack {
                OrnaStyle.background.ignoresSafeArea()
                ZStack {
                    Group {
                        if !model.initialPreview.isEmpty {
                            initialShelf
                        } else if model.starting {
                            ProgressView("正在同步书架…")
                        } else if model.user == nil && model.hasSavedSession {
                            reconnect
                        } else if model.user == nil {
                            LoginView(model: model)
                        } else {
                            ShelfView(model: model)
                        }
                    }
                    .opacity(model.document == nil ? 1 : 0)
                    .allowsHitTesting(model.document == nil)
                    .accessibilityHidden(model.document != nil)
                    if let document = model.document {
                        ReaderView(file: document.file, title: document.book.title,
                                   page: document.book.page ?? 1,
                                   onPage: { model.observe($0, file: document.file) },
                                   onClose: { reason in
                                       guard document.file == model.document?.file else { return }
                                       model.closeDocument()
                                       if reason == .failed { model.errorMessage = "阅读器加载失败，请重新打开这份 PDF。" }
                                   },
                                   onMetadata: { model.metadata(author: $0, pages: $1, file: document.file) },
                                   onChapter: { model.chapter($0, page: $1, file: document.file) },
                                   onFailure: { model.readerFailure($0, file: document.file) },
                                   needsThumbnail: model.needsThumbnail(document.book),
                                   onThumbnail: { model.thumbnail($0, file: document.file) },
                                   timing: document.timing)
                            .id(document.file)
                    }
                }
                .accessibilityHidden(phase != .active || model.shielded)
                .allowsHitTesting(phase == .active && !model.shielded)
                if phase != .active || model.shielded {
                    OrnaStyle.background.ignoresSafeArea()
                    if phase == .active { reconnect } else { OrnaWordmark(wide: true) }
                }
            }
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
        }
    }

    private var initialShelf: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                OrnaWordmark(wide: true)
                ProgressView("正在同步完整书架…")
                    .frame(maxWidth: .infinity)
                if model.openingID != nil {
                    Button("取消打开") { model.cancelOpening() }
                } else if let message = model.errorMessage {
                    Text(message).font(.caption).foregroundStyle(OrnaStyle.muted)
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 128, maximum: 174), spacing: 22)], spacing: 24) {
                    ForEach(model.initialPreview) { book in
                        Button {
                            Task { await model.open(book) }
                        } label: {
                            VStack(alignment: .leading, spacing: 10) {
                                BookJacket(model: model, book: book)
                                Text(book.title).font(.subheadline.weight(.medium)).lineLimit(2)
                                if let reason = book.unavailableReason {
                                    Text(reason).font(.caption).foregroundStyle(OrnaStyle.muted)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                        .disabled(model.openingID != nil || book.sources.isEmpty)
                    }
                }
            }
            .padding(24)
            .frame(maxWidth: 900)
        }
        .privacySensitive()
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
