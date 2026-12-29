import UIKit
import SwiftUI

@MainActor
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let content = ShareForm(providers: providers) { [weak self] saved in
            if saved {
                self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
            } else {
                self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
            }
        }
        let host = UIHostingController(rootView: content)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

private struct ShareForm: View {
    let providers: [NSItemProvider]
    let close: (Bool) -> Void
    @State private var account: ShareAccess?
    @State private var attachment: ShareAttachment?
    @State private var title = ""
    @State private var pdf = false
    @State private var error: String?
    @State private var result: String?
    @State private var saving = false
    @State private var transferring = false
    @State private var confirmStop = false
    @State private var task: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let result {
                        Label(result, systemImage: "checkmark.circle.fill")
                            .font(.headline).foregroundStyle(OrnaStyle.purple)
                        Button("完成") { close(true) }.buttonStyle(OrnaActionStyle())
                    } else if let item = attachment, let account {
                        Label(item.file != nil ? "本地 PDF" : (item.url.host ?? "链接"),
                              systemImage: item.file != nil ? "doc.richtext" : "link")
                            .foregroundStyle(OrnaStyle.purple).font(.headline).lineLimit(2)
                        TextField("书名或标题", text: $title, axis: .vertical)
                            .lineLimit(1...4).padding(14)
                            .background(OrnaStyle.field, in: RoundedRectangle(cornerRadius: 12))
                            .accessibilityLabel("书架标题")
                        if item.url.scheme?.lowercased() == "https" {
                            Picker("打开方式", selection: $pdf) {
                                Text("网页").tag(false)
                                Text("在线 PDF").tag(true)
                            }.pickerStyle(.segmented)
                        }
                        if item.file == nil {
                            Text(item.url.absoluteString).font(.caption).lineLimit(3)
                                .foregroundStyle(OrnaStyle.muted)
                        }
                        Text(item.file != nil ? "文件将上传至 Orna Cloud。" :
                                (pdf ? "保存链接，使用 Orna 阅读。" : "保存链接，使用系统浏览器打开。"))
                            .font(.subheadline)
                        Text(account.email).font(.footnote).foregroundStyle(OrnaStyle.muted)
                        if let error { Text(error).foregroundStyle(.red).font(.callout) }
                        Button(saving ? "正在添加…" : "添加到书架") {
                            guard !saving else { return }
                            saving = true
                            error = nil
                            task = Task { await submit(item, account) }
                        }.buttonStyle(OrnaActionStyle())
                    } else if let error {
                        Text(error).font(.body)
                    } else {
                        ProgressView("正在读取…")
                    }
                }
                .disabled(saving).padding(24).frame(maxWidth: 540, alignment: .leading)
            }
            .background(OrnaStyle.background)
            .navigationTitle("Orna").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if result == nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(transferring ? "停止" : "取消") {
                            if transferring { confirmStop = true }
                            else { task?.cancel(); close(false) }
                        }.disabled(saving && !transferring)
                    }
                }
            }
        }
        .confirmationDialog("停止添加？", isPresented: $confirmStop, titleVisibility: .visible) {
            Button("停止请求", role: .destructive) { task?.cancel() }
            Button("继续添加", role: .cancel) {}
        } message: {
            Text("请求可能已送达。停止后请先检查书架，重复分享不会覆盖进度。")
        }
        .privacySensitive()
        .tint(OrnaStyle.purple)
        .task {
            guard attachment == nil, result == nil else { return }
            do {
                guard let current = ShareAccess.load() else { throw ServiceError("sign_in_required") }
                let item = try await ShareAttachment.load(providers)
                try Task.checkCancellation()
                account = current
                title = item.title
                pdf = item.isOnlinePDF
                attachment = item
            } catch {
                self.error = (error as? ServiceError)?.shareMessage ?? "无法读取分享内容，请选择一份 PDF 或一个网页链接。"
            }
        }
        .onDisappear { task?.cancel() }
    }

    @MainActor
    private func submit(_ input: ShareAttachment, _ original: ShareAccess) async {
        defer {
            confirmStop = false
            transferring = false
            saving = false
            task = nil
        }
        do {
            guard let current = ShareAccess.load(), current.owner == original.owner else {
                throw ServiceError("share_changed")
            }
            let now = Int(Date().timeIntervalSince1970 * 1000)
            let item: SharedItem
            if input.file != nil {
                item = .pdf(title: title, at: now)
            } else {
                item = try .online(input.url, title: title, pdf: pdf, at: now)
            }
            try Task.checkCancellation()
            if current.expiresAt <= now + 5_000 {
                try item.checkFileAccess(plan: current.plan, sync: current.syncLocal)
                guard let inbox = ShareAccess.inbox else { throw ServiceError("share_unavailable") }
                let file = input.file
                try await Task.detached(priority: .userInitiated) {
                    try inbox.enqueue(item, file: file, owner: current.owner)
                }.value
                result = "已暂存，请打开 Orna 完成添加。"
            } else {
                transferring = true
                let receipt = try await MobileService().share(item, file: input.file, user: current.owner.user, token: current.token,
                                                               reset: current.owner.reset)
                try Task.checkCancellation()
                result = receipt.status == "existing" ? "已在书架中" : "已添加到书架"
            }
            attachment = nil
        } catch {
            if Task.isCancelled {
                self.error = "已停止请求，请检查书架。若尚未添加，可以重试。"
            } else {
                self.error = (error as? ServiceError)?.shareMessage ?? "未能确认添加结果，请检查网络后重试。"
            }
        }
    }
}
