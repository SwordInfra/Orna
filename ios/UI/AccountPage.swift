import SwiftUI

/// Only values and an explicit selection action cross into the shelf's protected sheet.
struct AccountChoice {
    let id: String
    let title: String
    let labels: [String]
    let current: Int
    let readerDefault: Bool
    let apply: (Int) -> Void
}

extension MobileModel {
    var shelfSyncStatus: String {
        if busy { return "同步中…" }
        if syncFailure != nil { return "进度未能同步" }
        if syncPending { return "进度待同步" }
        if errorMessage != nil { return "请重试同步" }
        return "已同步"
    }
}

@MainActor
struct AccountPage: View {
    @ObservedObject var model: MobileModel
    let backTitle: String
    let choose: (AccountChoice) -> Void
    let cloud: () -> Void
    let close: () -> Void

    @State private var showingAbout = false
    @AppStorage("appearance") private var appearance = 0
    @AppStorage("shelf.grid") private var grid: Bool?
    @AppStorage("shelf.order") private var order = ShelfOrder.recent
    @AppStorage("orna.reader.defaultReflow") private var reflow = false
    @AppStorage("orna.reader.paper") private var paper = "original"
    @AppStorage("orna.reader.defaultFontSize") private var fontSize = 20
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var typeSize

    private var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "—" }

    var body: some View {
        ZStack {
            HomeDetailPage(title: "个人中心", backID: "profile.back", backTitle: backTitle, close: close) { _, _ in
                profile.frame(maxWidth: 630)
            }
            .allowsHitTesting(!showingAbout)
            .accessibilityHidden(showingAbout)
            if showingAbout {
                HomeDetailPage(title: "关于 Orna", backID: "about.back", backTitle: "个人中心",
                               close: { showingAbout = false }) { _, _ in
                    about.frame(maxWidth: 630)
                }
                .accessibilityAddTraits(.isModal)
                .transition(.move(edge: .trailing))
            }
        }
        .buttonStyle(.plain)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: showingAbout)
    }

    private var profile: some View {
        VStack(spacing: 16) {
            if let user = model.user { identity(user) }
            group("账号与同步") {
                row("profile.cloud", "checkmark.icloud", "Orna Cloud", model.shelfSyncStatus, sync: true, action: cloud)
                separator
                link("devices", "desktopcomputer", "设备管理", "", "https://swordlab.dev/console/orna/devices/")
            }
            group("外观与书架") {
                setting("appearance", "circle.lefthalf.filled", "外观", $appearance,
                        [0, 1, 2], ["跟随系统", "浅色", "深色"])
                separator
                setting("layout", "square.grid.2x2", "书架视图", $grid,
                        [nil, false, true], ["自动", "列表", "卡片"])
                separator
                setting("order", "arrow.up.arrow.down", "书架排序", $order,
                        ShelfOrder.allCases, ShelfOrder.allCases.map(\.label))
            }
            reading
            group("") {
                row("profile.about", "info.circle", "关于 Orna", "\(version) · SwordLab") { showingAbout = true }
            }
            .padding(.top, 3)
            SignOutButton(model: model, beforeExit: close, tint: .red)
                .font(.subheadline)
        }
    }

    private var reading: some View {
        group("阅读") {
            setting("mode", "book", "默认阅读方式", $reflow,
                    [false, true], ["原版自适应", "图文重排"], reader: true)
            separator
            setting("paper", "doc.text", "默认纸张", $paper,
                    ["original", "warm", "green", "night"], ["原色", "米色", "护眼", "夜间"], reader: true)
            separator
            let sizes = Array(stride(from: 14, through: 32, by: 2))
            setting("size", "slider.horizontal.3", "重排字号", $fontSize, sizes, sizes.map { String($0) },
                    reader: true, fallback: sizes.firstIndex(of: 20) ?? 0)
            separator
            link("translation", "character.bubble", "划词翻译", "模型设置", ReaderTranslation.settingsURL.absoluteString)
        }
    }

    private func identity(_ user: AccountUser) -> some View {
        let name = user.name.isEmpty ? user.email : user.name
        let colors = [Color(red: 0.61, green: 0.46, blue: 0.87), Color(red: 0.39, green: 0.20, blue: 0.73)]
        let base = scheme == .dark ? Color(red: 0.16, green: 0.13, blue: 0.22) : OrnaStyle.lavender
        return HStack(spacing: 15) {
            Text(String(name.prefix(1)).uppercased())
                .font(.system(size: 27, weight: .medium))
                .foregroundStyle(.white)
                .frame(width: 59, height: 59)
                .background(LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing), in: Circle())
                .overlay(Circle().stroke(.white.opacity(0.75), lineWidth: 2))
                .shadow(color: OrnaStyle.purple.opacity(0.16), radius: 6, y: 4)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 12) {
                    Text(name).font(.title2.bold()).lineLimit(1)
                    if !model.plan.isEmpty {
                        Text(model.plan.uppercased()).font(.caption.bold())
                            .foregroundStyle(colors[1])
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(.white.opacity(0.86), in: RoundedRectangle(cornerRadius: 8))
                            .fixedSize()
                    }
                }
                if !user.name.isEmpty {
                    Text(user.email).font(.footnote).opacity(0.76).lineLimit(1).truncationMode(.middle)
                }
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 15)
        .frame(maxWidth: .infinity, minHeight: 92, alignment: .leading)
        .background {
            Image("Landscape").resizable().scaledToFill()
                .overlay(LinearGradient(colors: [base, base.opacity(0.72), base.opacity(0.36)],
                                        startPoint: .leading, endPoint: .trailing))
        }
        .clipShape(RoundedRectangle(cornerRadius: 21))
    }

    private var about: some View {
        VStack(spacing: 0) {
            Image("OrnaMark").resizable().scaledToFit()
                .frame(width: 82, height: 82)
                .clipShape(RoundedRectangle(cornerRadius: 21))
                .shadow(color: OrnaStyle.purple.opacity(0.09), radius: 12, y: 6)
                .accessibilityHidden(true)
            Text("Orna Reader").font(.title2.bold()).padding(.top, 18)
            Text("版本 \(version)")
                .font(.subheadline).foregroundStyle(OrnaStyle.muted).padding(.top, 6)
                .accessibilityIdentifier("about.version")
            Button { open("https://github.com/SwordInfra/Orna/releases/tag/ios-v\(version)") } label: {
                HStack(spacing: 4) {
                    Text("版本记录")
                    Image(systemName: "arrow.up.right")
                }
                    .font(.footnote).foregroundStyle(OrnaStyle.purple)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(OrnaStyle.lavender, in: RoundedRectangle(cornerRadius: 13))
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("about.release")
            .padding(.top, 11).padding(.bottom, 31)
            group("开发者信息") {
                link("developer", "pencil.tip", "开发者", "SwordLab", "https://swordlab.dev/")
                    .padding(.vertical, 3)
                separator
                link("website", "globe", "Orna 官网", "swordlab.dev", "https://swordlab.dev/products/orna/")
                    .padding(.vertical, 3)
                separator
                link("contact", "envelope", "联系开发者", "dj@swordlab.dev", "mailto:dj@swordlab.dev?subject=Orna%20Feedback")
                    .padding(.vertical, 3)
            }
        }
        .padding(.top, 48)
    }

    private var separator: some View { Divider().padding(.leading, 47) }

    private func group<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            if !title.isEmpty {
                Text(title).font(.footnote.weight(.medium)).foregroundStyle(OrnaStyle.muted)
                    .padding(.leading, 4).accessibilityAddTraits(.isHeader)
            }
            VStack(spacing: 0, content: content)
                .background(OrnaStyle.card, in: RoundedRectangle(cornerRadius: 18))
                .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(OrnaStyle.line))
        }
    }

    private func setting<Value: Equatable>(_ id: String, _ symbol: String, _ title: String,
                                          _ selection: Binding<Value>, _ values: [Value], _ labels: [String],
                                          reader: Bool = false, fallback: Int = 0) -> some View {
        let index = values.firstIndex(of: selection.wrappedValue) ?? fallback
        return row("profile." + id, symbol, title, labels[index]) {
            choose(AccountChoice(id: id, title: title, labels: labels, current: index, readerDefault: reader,
                                 apply: { selection.wrappedValue = values[$0] }))
        }
    }

    private func open(_ address: String) {
        guard phase == .active, !model.shielded, model.user != nil, let url = URL(string: address) else { return }
        openURL(url) { accepted in
            if !accepted { model.errorMessage = "无法打开链接，请检查浏览器或邮件设置。" }
        }
    }

    private func link(_ id: String, _ symbol: String, _ title: String, _ value: String, _ address: String) -> some View {
        row("profile." + id, symbol, title, value, external: true) { open(address) }
    }

    @ViewBuilder private var statusIndicator: some View {
        if model.busy {
            ProgressView().controlSize(.small)
        } else {
            let pending = model.syncPending || model.syncFailure != nil || model.errorMessage != nil
            Circle().fill(pending ? Color.orange : Color(red: 0.22, green: 0.59, blue: 0.51))
                .frame(width: 7, height: 7)
        }
    }

    private func row(_ id: String, _ symbol: String, _ title: String, _ value: String,
                     external: Bool = false, sync: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: symbol).font(.body).foregroundStyle(OrnaStyle.purple).frame(width: 21)
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
                    : AnyLayout(HStackLayout(spacing: 6))
                layout {
                    Text(title).font(.callout).layoutPriority(1)
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                    if !value.isEmpty {
                        HStack(spacing: 6) {
                            if sync { statusIndicator }
                            Text(value).font(.subheadline).foregroundStyle(OrnaStyle.muted)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: external ? "arrow.up.right" : "chevron.right")
                    .font(.footnote).foregroundStyle(OrnaStyle.subtle)
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 14).padding(.vertical, 9)
            .frame(minHeight: 47)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(title)
        .accessibilityValue(value)
        .accessibilityIdentifier(id)
    }
}
