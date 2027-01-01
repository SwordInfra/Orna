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
struct AccountChoiceSheet: View {
    let choice: AccountChoice
    @Environment(\.dismiss) private var dismiss

    private var paperSamples: [Color] {
        [.white, Color(red: 1, green: 0.98, blue: 0.94),
         Color(red: 0.90, green: 0.94, blue: 0.87), Color(red: 0.15, green: 0.15, blue: 0.17)]
    }

    var body: some View {
        let height = 112 + 50 * choice.labels.count + (choice.readerDefault ? 62 : 0)
        ShelfSheet(title: choice.title, height: CGFloat(height)) {
            VStack(spacing: 0) {
                ForEach(choice.labels.indices, id: \.self) { index in
                    let selected = index == choice.current
                    Button {
                        choice.apply(index)
                        dismiss()
                    } label: {
                        HStack(spacing: 12) {
                            if choice.id == "paper" {
                                Circle().fill(paperSamples[index]).frame(width: 21, height: 21)
                                    .overlay(Circle().strokeBorder(OrnaStyle.line))
                            }
                            Text(choice.labels[index])
                            Spacer()
                            if selected { Image(systemName: "checkmark") }
                        }
                        .foregroundStyle(selected ? OrnaStyle.purple : OrnaStyle.text)
                        .frame(minHeight: 50)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("choice.\(choice.id).\(index)")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            if choice.readerDefault {
                Text(choice.id == "paper" ? "未单独选择纸张的书会跟随这里的设置。" : "适用于这台设备上还没有阅读设置的书。每本书会记住自己的设置。")
                    .font(.footnote).foregroundStyle(OrnaStyle.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }
}

@MainActor
struct CloudStatusSheet: View {
    @ObservedObject var model: MobileModel

    var body: some View {
        ShelfSheet(title: "Orna Cloud", height: 266) {
            VStack(alignment: .leading, spacing: 8) {
                Text(model.shelfSyncStatus)
                if let error = model.syncFailure ?? model.errorMessage {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { await model.refresh() }
            } label: {
                Text("重新同步书架").frame(maxWidth: .infinity, minHeight: 48)
                    .foregroundStyle(OrnaStyle.purple)
                    .background(OrnaStyle.lavender, in: RoundedRectangle(cornerRadius: 14))
            }
            .disabled(model.busy)
            .accessibilityIdentifier("profile.sync")
        }
    }
}

@MainActor
struct SignOutButton: View {
    @ObservedObject var model: MobileModel
    var beforeExit: () -> Void = {}
    var tint: Color = OrnaStyle.purple
    @State private var confirmSignOut = false

    var body: some View {
        Button("退出登录") {
            if model.syncPending || model.syncFailure != nil { confirmSignOut = true } else { signOut() }
        }
        .frame(minHeight: 44)
        .foregroundStyle(tint)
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
