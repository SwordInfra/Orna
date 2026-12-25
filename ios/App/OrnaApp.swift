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
                Group {
                    if model.starting {
                        ProgressView("正在同步书架…")
                    } else if model.user == nil {
                        LoginView(model: model)
                    } else {
                        ShelfView(model: model)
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
                                       onChapter: { model.chapter($0, page: $1, file: document.file) })
                                .id(document.file)
                        }
                    }
                }
                .accessibilityHidden(phase != .active || model.shielded)
                .allowsHitTesting(phase == .active && !model.shielded)
                if phase != .active || model.shielded {
                    OrnaStyle.background.ignoresSafeArea()
                    VStack(spacing: 24) {
                        OrnaWordmark(wide: true)
                        if phase == .active {
                            Text("需连接 Orna Cloud 验证设备。")
                                .foregroundStyle(OrnaStyle.muted)
                            Button("重新连接") { Task { await model.heartbeat() } }
                                .buttonStyle(OrnaActionStyle())
                            Button("退出登录") { Task { await model.signOut() } }
                        }
                    }
                    .frame(maxWidth: 280)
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
}
