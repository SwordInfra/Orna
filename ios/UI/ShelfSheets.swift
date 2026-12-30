import SwiftUI

private struct ShelfSheet<Content: View>: View {
    let title: String?
    let height: CGFloat
    @ViewBuilder var content: () -> Content
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var sizeClass

    private var floating: Bool { sizeClass == .regular }

    var body: some View {
        GeometryReader { proxy in
            let panelHeight = floating ? min(height, proxy.size.height) : proxy.size.height
            ScrollView {
                VStack(spacing: 16) {
                    if let title {
                        HStack {
                            Text(title).font(.title3.bold()).accessibilityAddTraits(.isHeader)
                            Spacer()
                            Button { dismiss() } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 13))
                                    .foregroundStyle(OrnaStyle.muted)
                                    .frame(width: 32, height: 32)
                                    .background(OrnaStyle.field, in: Circle())
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .padding(.trailing, -6)
                            .accessibilityLabel("关闭")
                        }
                    }
                    content()
                }
                .padding(.horizontal, 23)
                .padding(.vertical, 20)
                .frame(maxWidth: 430, minHeight: panelHeight)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(maxWidth: floating ? 406 : .infinity)
            .frame(height: panelHeight)
            .background(OrnaStyle.card, in: RoundedRectangle(cornerRadius: floating ? 26 : 0))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background {
                if floating {
                    Color.clear.contentShape(Rectangle()).onTapGesture { dismiss() }
                }
            }
        }
        .foregroundStyle(OrnaStyle.text)
        .tint(OrnaStyle.purple)
        .buttonStyle(.plain)
        .presentationDetents([.height(height), .large])
        .presentationCornerRadius(26)
        .presentationDragIndicator(floating ? .hidden : .visible)
        .presentationBackground(floating ? Color.clear : OrnaStyle.card)
    }
}

@MainActor
struct AccountSheet: View {
    @ObservedObject var model: MobileModel
    @AppStorage("appearance") private var appearance = 0
    @Environment(\.dismiss) private var dismiss

    private var cloudStatus: String {
        if model.busy { return "同步中…" }
        if model.syncFailure != nil { return "进度未能同步" }
        if model.syncPending { return "进度待同步" }
        if model.errorMessage != nil { return "请重试同步" }
        return "已同步"
    }

    private var cloudIcon: String {
        if model.syncFailure != nil || model.errorMessage != nil { return "exclamationmark.icloud" }
        return model.syncPending ? "icloud.and.arrow.up" : "checkmark.icloud"
    }

    var body: some View {
        ShelfSheet(title: "我的账号", height: model.syncFailure == nil ? 390 : 458) {
            if let user = model.user {
                identity(user)
            }
            Divider()
            Button {
                Task { await model.refresh() }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: cloudIcon)
                        .foregroundStyle(OrnaStyle.purple)
                    Text("Orna Cloud")
                    Spacer()
                    if model.busy { ProgressView() }
                    Text(cloudStatus).font(.footnote).foregroundStyle(OrnaStyle.muted)
                }
                .frame(minHeight: 38)
                .contentShape(Rectangle())
            }
            .disabled(model.busy)
            .accessibilityHint("重新同步书架")
            if let error = model.syncFailure ?? model.errorMessage {
                Text(error)
                    .font(.caption)
                    .foregroundStyle(.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 10) {
                    Image(systemName: "sun.max").foregroundStyle(OrnaStyle.purple)
                    Text("应用外观")
                }
                Picker("应用外观", selection: $appearance) {
                    Text("跟随系统").tag(0)
                    Text("浅色").tag(1)
                    Text("深色").tag(2)
                }
                .pickerStyle(.segmented)
            }
            Divider()
            SignOutButton(model: model, beforeExit: { dismiss() })
        }
        .font(.subheadline)
    }

    private func identity(_ user: AccountUser) -> some View {
        HStack(spacing: 15) {
            OrnaAvatar(user: user, size: 52)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 10) {
                    Text(user.name.isEmpty ? user.email : user.name)
                        .font(.headline).lineLimit(1)
                    Text(model.plan.capitalized)
                        .font(.caption2.bold())
                        .foregroundStyle(Color(red: 0.57, green: 0.31, blue: 0.04))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 4)
                        .background(Color(red: 0.99, green: 0.92, blue: 0.79), in: RoundedRectangle(cornerRadius: 6))
                }
                if !user.name.isEmpty {
                    Text(user.email).foregroundStyle(OrnaStyle.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
    }

}

@MainActor
struct SignOutButton: View {
    @ObservedObject var model: MobileModel
    var beforeExit: () -> Void = {}
    @State private var confirmSignOut = false

    var body: some View {
        Button("退出登录") {
            if model.syncPending || model.syncFailure != nil { confirmSignOut = true } else { signOut() }
        }
        .frame(minHeight: 44)
        .foregroundStyle(OrnaStyle.purple)
        .disabled(model.busy)
        .confirmationDialog("退出会清除本机未同步的阅读进度，仍要退出吗？", isPresented: $confirmSignOut, titleVisibility: .visible) {
            Button("退出登录", role: .destructive) { signOut() }
            Button("取消", role: .cancel) {}
        }
    }

    private func signOut() {
        beforeExit()
        Task { await model.signOut() }
    }
}

struct OrderSheet: View {
    @Binding var order: ShelfOrder
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ShelfSheet(title: "书架排序", height: 258) {
            VStack(spacing: 0) {
                ForEach(ShelfOrder.allCases, id: \.self) { option in
                    Button {
                        order = option
                        dismiss()
                    } label: {
                        HStack {
                            Text(option.label)
                            Spacer()
                            if option == order { Image(systemName: "checkmark") }
                        }
                        .foregroundStyle(option == order ? OrnaStyle.purple : OrnaStyle.text)
                        .frame(minHeight: 50)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("shelf.order.\(option.rawValue)")
                    .accessibilityAddTraits(option == order ? .isSelected : [])
                }
            }
        }
    }
}

struct BlockedBookSheet: View {
    let book: Book
    let retry: (Book.Source) -> Void
    @Environment(\.dismiss) private var dismiss

    private var status: String {
        if let page = book.page, page > 0 {
            if book.sourceFailure != nil { return "《\(book.title)》上次读到第 \(page) 页。" }
            return "《\(book.title)》已同步至第 \(page) 页。"
        }
        return "《\(book.title)》"
    }

    private var explanation: String {
        if let failure = book.sourceFailure { return failure.detail }
        if !book.local {
            return "这份 PDF 没有可用的安全链接或云端原件。请在原设备上检查文件来源。"
        }
        if book.plan != "pro" {
            return "Plus 可同步本地 PDF 的阅读进度，原文件需在添加它的设备上打开。"
        }
        if !book.syncLocal {
            return "请在原设备上开启本地 PDF 文件同步。同步完成后就可以在这里继续阅读。"
        }
        return "原设备尚未同步这份 PDF 文件。同步完成后就可以在这里继续阅读。"
    }

    var body: some View {
        let alternate = book.alternateSource
        let current: Book.Source? = book.sourceFailure.flatMap { $0.canRetry && book.sources.contains($0.source) ? $0.source : nil }
        let canRetry = alternate != nil || current != nil
        ShelfSheet(title: nil, height: canRetry ? 390 : 320) {
            Image(systemName: book.local && !canRetry ? "lock" : "exclamationmark.icloud")
                .font(.title2)
                .foregroundStyle(OrnaStyle.purple)
                .frame(width: 58, height: 58)
                .background(OrnaStyle.lavender, in: RoundedRectangle(cornerRadius: 20))
            Text(book.unavailableReason ?? "文件不可读")
                .font(.title3.bold())
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: 4) {
                Text(status)
                Text(explanation)
            }
            .multilineTextAlignment(.center)
            .foregroundStyle(OrnaStyle.muted)
            .font(.subheadline)
            .lineSpacing(4)
            if let preferred = alternate ?? current {
                let title = preferred == .cloud ? "尝试云端副本" : "尝试原链接"
                Button(alternate == nil ? "重新尝试" : title) {
                    retry(preferred)
                    dismiss()
                }
                .buttonStyle(OrnaActionStyle())
                .padding(.top, 8)
                HStack(spacing: 24) {
                    if alternate != nil, let current {
                        Button("重试当前来源") {
                            retry(current)
                            dismiss()
                        }
                        .frame(minHeight: 44)
                    }
                    Button("返回书架") { dismiss() }
                        .frame(minHeight: 44)
                }
                .foregroundStyle(OrnaStyle.purple)
            } else {
                Button("知道了") { dismiss() }
                    .buttonStyle(OrnaActionStyle())
                    .padding(.top, 8)
            }
        }
    }
}
