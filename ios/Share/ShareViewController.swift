import UIKit
import SwiftUI

@MainActor
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let content = ShareForm(items: items) { [weak self] saved in
            if saved {
                self?.extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
            } else {
                self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
            }
        }
        preferredContentSize = CGSize(width: 390, height: 584)
        let host = UIHostingController(rootView: content)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

private struct ShareForm: View {
    let items: [NSExtensionItem]
    let close: (Bool) -> Void
    @State private var account: ShareAccess?
    @State private var attachment: ShareAttachment?
    @State private var title = ""
    @State private var catalog: ShareCatalog?
    @State private var selection: ShareSelection = .none
    @State private var retry = 0
    @State private var error: String?
    @State private var result: String?
    @State private var saving = false
    @State private var transferring = false
    @State private var confirmStop = false
    @State private var task: Task<Void, Never>?

    var body: some View {
        Group {
            if let result {
                VStack(spacing: 22) {
                    Label(result, systemImage: "checkmark.circle.fill")
                        .font(.headline).foregroundStyle(OrnaStyle.purple)
                    Button("完成") { close(true) }.buttonStyle(OrnaActionStyle())
                }.padding(24).frame(maxWidth: 540)
            } else if let item = attachment, let account, let catalog {
                ShareShelfView(email: account.email, fileBytes: item.fileBytes, url: item.url,
                    shelves: catalog.shelves, existing: catalog.existing != nil, originalID: catalog.selection.id,
                    title: $title, selection: $selection, saving: saving, transferring: transferring,
                    error: error, cancel: {
                        if transferring { confirmStop = true }
                        else { task?.cancel(); close(false) }
                    }, submit: {
                        guard !saving else { return }
                        saving = true
                        error = nil
                        task = Task { await submit(item, account, catalog) }
                    })
            } else {
                VStack(spacing: 22) {
                    if let error {
                        Text(error).accessibilityIdentifier("share.loadError")
                        Button("重新读取") { self.error = nil; retry += 1 }
                    } else {
                        ProgressView("正在读取…")
                    }
                    Button("取消") { close(false) }.accessibilityIdentifier("share.dismiss")
                }.padding(24)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(OrnaStyle.background.ignoresSafeArea())
        .confirmationDialog("停止添加？", isPresented: $confirmStop, titleVisibility: .visible) {
            Button("停止请求", role: .destructive) { task?.cancel() }
            Button("继续添加", role: .cancel) {}
        } message: {
            Text("请求可能已送达。停止后请先检查书架，重复分享不会覆盖进度。")
        }
        .privacySensitive()
        .tint(OrnaStyle.purple)
        .task(id: retry) {
            guard attachment == nil, result == nil else { return }
            do {
                guard let current = ShareAccess.load() else { throw ServiceError("sign_in_required") }
                let item = try await ShareAttachment.load(items: items)
                let choices: ShareCatalog
                if current.expiresAt <= Int(Date().timeIntervalSince1970 * 1000) + 5000 {
                    choices = ShareCatalog(resetVersion: current.owner.reset, shelves: current.cachedShelves, existing: nil)
                } else {
                    choices = try await MobileService().shareCatalog(item.url, user: current.owner.user,
                                                                    token: current.token, reset: current.owner.reset)
                    current.saveShelves(choices.shelves)
                }
                try Task.checkCancellation()
                guard ShareAccess.load()?.owner == current.owner else { throw ServiceError("share_changed") }
                account = current
                title = choices.existing?.title ?? item.title
                catalog = choices
                selection = choices.selection
                attachment = item
            } catch {
                self.error = (error as? ServiceError)?.shareMessage ?? "无法读取分享内容，请选择一份 PDF 或一个网页链接。"
            }
        }
        .onDisappear { task?.cancel() }
    }

    @MainActor
    private func submit(_ input: ShareAttachment, _ original: ShareAccess, _ catalog: ShareCatalog) async {
        defer {
            confirmStop = false
            transferring = false
            saving = false
            task = nil
        }
        do {
            guard ShareAccess.load()?.owner == original.owner else {
                throw ServiceError("share_changed")
            }
            let service = MobileService()
            let now = Int(Date().timeIntervalSince1970 * 1000)
            var item: SharedItem
            if input.file != nil {
                item = .pdf(title: title, at: now)
            } else {
                var pdf = input.isOnlinePDF
                if catalog.existing == nil && !pdf {
                    transferring = true
                    pdf = await service.isPDFLink(input.url)
                    transferring = false
                }
                item = try .online(input.url, title: title, pdf: pdf, at: now)
            }
            item.selection = selection
            item.moving = catalog.existing
            try Task.checkCancellation()
            guard let current = ShareAccess.load(), current.owner == original.owner else { throw ServiceError("share_changed") }
            let destination = selection.name ?? catalog.shelves.first { $0.id == selection.id }?.name ?? "未分类"
            if current.expiresAt <= Int(Date().timeIntervalSince1970 * 1000) + 5_000 {
                try item.checkFileAccess(plan: current.plan, sync: current.syncLocal)
                guard let inbox = ShareAccess.inbox else { throw ServiceError("share_unavailable") }
                let file = input.file
                let pending = item
                try await Task.detached(priority: .userInitiated) {
                    try inbox.enqueue(pending, file: file, owner: current.owner)
                }.value
                result = "已暂存，请打开 Orna 完成添加。"
            } else {
                transferring = true
                let receipt = try await service.share(item, file: input.file, user: current.owner.user, token: current.token,
                                                               reset: current.owner.reset)
                try Task.checkCancellation()
                switch receipt.status {
                case "existing": result = "已在书架中"
                case "moved": result = "已移动到「\(destination)」"
                default: result = "已添加到「\(destination)」"
                }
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
