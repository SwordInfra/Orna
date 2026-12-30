import SwiftUI

enum ShelfOrder: String, CaseIterable {
    case recent, title, progress

    var label: String {
        switch self {
        case .recent: return "最近阅读"
        case .title: return "书名排序"
        case .progress: return "阅读进度"
        }
    }
}

private enum ShelfPanel: Identifiable {
    case account
    case order
    case blocked(Book)

    var id: String {
        switch self {
        case .account: return "account"
        case .order: return "order"
        case .blocked(let book): return "blocked-\(book.id)"
        }
    }
}

/// Sheets render in their own presentation hierarchy, above the app's privacy cover.
@MainActor
private struct ProtectedShelfPanel<Content: View>: View {
    @ObservedObject var model: MobileModel
    @Environment(\.scenePhase) private var phase
    @ViewBuilder var content: () -> Content

    var body: some View {
        let hidden = phase != .active || model.shielded || model.user == nil
        content()
            .privacySensitive()
            .opacity(hidden ? 0 : 1)
            .allowsHitTesting(!hidden)
            .accessibilityHidden(hidden)
            .overlay {
                if hidden {
                    OrnaStyle.card.ignoresSafeArea().accessibilityHidden(true)
                }
            }
            .transaction { transaction in
                if hidden {
                    transaction.animation = nil
                    transaction.disablesAnimations = true
                }
            }
    }
}

@MainActor
struct ShelfView: View {
    @ObservedObject var model: MobileModel
    @Environment(\.openURL) private var openURL
    @State private var panel: ShelfPanel?
    @State private var pendingSelection: Book?
    @State private var pendingRetry: (book: Book, source: Book.Source)?
    @Environment(\.scenePhase) private var scenePhase
    // First launch follows the available width. Only an explicit choice persists.
    @AppStorage("shelf.grid") private var showGrid: Bool?
    @AppStorage("shelf.order") private var order = ShelfOrder.recent
    @State private var query = ""
    @State private var searching = false
    @State private var collection: ShelfCollection?
    @State private var status: ReadingStatus?
    @FocusState private var searchFocused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    private var needsSync: Bool { model.syncPending || model.syncFailure != nil }
    private var hasAuthors: Bool { model.displayedBooks.contains { $0.shelfAuthor != nil } }
    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var privacyLocked: Bool { scenePhase != .active || model.shielded || model.user == nil }

    private var books: [Book] {
        let filter = term
        let known = Set(model.categories.map(\.id))
        let result = model.displayedBooks.filter { book in
            if let collection, collection != .all {
                guard !book.isWeb, ShelfCollection.group(book, known: known) == collection else { return false }
            }
            if let status, book.isWeb || book.readingStatus != status { return false }
            return filter.isEmpty || book.title.localizedStandardContains(filter) ||
                book.shelfAuthor?.localizedStandardContains(filter) == true
        }
        switch order {
        case .recent: return result
        case .title: return result.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case .progress: return result.sorted { ($0.readFraction ?? -1) > ($1.readFraction ?? -1) }
        }
    }

    var body: some View {
        GeometryReader { proxy in
            let width = min(proxy.size.width, 1440)
            let wide = width > 700
            let grid = showGrid ?? wide
            ScrollView {
                VStack(spacing: 0) {
                    header(wide: wide, width: width)
                    if collection == nil && term.isEmpty && !searching && !model.displayedBooks.isEmpty {
                        ReadingHome(model: model, width: width, height: proxy.size.height,
                                    pendingID: pendingSelection?.id, select: select, browse: browse)
                    } else if model.displayedBooks.isEmpty && collection == nil && term.isEmpty {
                        emptyState
                        if let activity = model.readingActivity, model.user != nil {
                            ReadingFootprint(activity: activity, wide: wide && !typeSize.isAccessibilitySize)
                        }
                    } else {
                        fullShelf(width: width, wide: wide, grid: grid)
                    }
                }
                .padding(.horizontal, width * (wide ? 0.052 : 0.053))
                .padding(.bottom, 50)
                .frame(maxWidth: 1440)
                .frame(maxWidth: .infinity)
            }
            .id(collection)
            .refreshable { await refreshIfIdle() }
            .onChange(of: model.categories.map(\.id)) { _, ids in
                if case .category(let id) = collection, !ids.contains(id) {
                    collection = .all
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: wide) { _, newValue in
                searching = !newValue && !query.isEmpty
            }
        }
        .foregroundStyle(OrnaStyle.text)
        .tint(OrnaStyle.purple)
        .background(OrnaStyle.background.ignoresSafeArea())
        .buttonStyle(.plain)
        .safeAreaInset(edge: .bottom) {
            if model.openingID != nil {
                DownloadStatus(model: model)
            }
        }
        .sheet(item: $panel, onDismiss: retryAfterDismissal) { item in
            ProtectedShelfPanel(model: model) {
                switch item {
                case .account:
                    AccountSheet(model: model)
                case .order:
                    OrderSheet(order: $order)
                case .blocked(let book):
                    BlockedBookSheet(book: book) { pendingRetry = (book, $0) }
                }
            }
        }
        .alert("Orna", isPresented: Binding(
            get: { !privacyLocked && model.errorMessage != nil && panel == nil },
            set: { if !$0 && !privacyLocked { model.errorMessage = nil } }
        )) {
            Button("知道了", role: .cancel) { model.errorMessage = nil }
        } message: {
            Text(model.errorMessage ?? "")
        }
        .onChange(of: model.busy) { _, busy in
            guard !busy, let pending = pendingSelection else { return }
            pendingSelection = nil
            guard !privacyLocked, panel == nil, model.errorMessage == nil,
                  let current = model.books.first(where: {
                      $0.id == pending.id && $0.createdAt == pending.createdAt &&
                      $0.row.source == pending.row.source && $0.row.url == pending.row.url
                  }) else { return }
            select(current)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { pendingSelection = nil }
        }
        .onChange(of: model.document?.book) { previous, current in
            guard current == nil, let previous, !privacyLocked,
                  let book = model.books.first(where: { $0.canResume(previous) }),
                  book.alternateSource != nil else { return }
            panel = .blocked(book)
        }
        .onChange(of: privacyLocked) { _, locked in
            guard locked else { return }
            // The app's reconnect controls must remain reachable after resuming.
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                searchFocused = false
                pendingRetry = nil
                panel = nil
            }
        }
    }

    private func header(wide: Bool, width: CGFloat) -> some View {
        HStack(spacing: wide ? 15 : 9) {
            if searching && !wide {
                searchBox
                    .onAppear { searchFocused = true }
                Button("取消") {
                    query = ""
                    searchFocused = false
                    searching = false
                }
                .foregroundStyle(OrnaStyle.purple)
                .frame(minHeight: 44)
            } else {
                OrnaWordmark(wide: wide)
                Spacer()
                if wide {
                    if collection == nil && !typeSize.isAccessibilitySize {
                        Button { browse(.all) } label: {
                            Label("全部书籍", systemImage: "books.vertical")
                                .font(.subheadline.bold())
                                .foregroundStyle(OrnaStyle.purple)
                                .frame(minHeight: 44)
                        }
                        .accessibilityIdentifier("shelf.library")
                    }
                    searchBox.frame(width: min(310, width * 0.30))
                } else {
                    Button {
                        searching = true
                    } label: {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 19))
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("搜索书架")
                    .accessibilityIdentifier("shelf.search")
                }
                Button {
                    searchFocused = false
                    panel = .account
                } label: {
                    OrnaAvatar(user: model.user, size: wide ? 38 : 33)
                        .overlay(alignment: .topTrailing) {
                            if needsSync {
                                Circle().fill(.orange).frame(width: 9, height: 9)
                                    .overlay(Circle().stroke(OrnaStyle.background, lineWidth: 1))
                            }
                        }
                        .frame(width: 44, height: 44, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .accessibilityIdentifier("shelf.account")
                .accessibilityLabel(needsSync ? "账号与外观，有待同步的进度" : "账号与外观")
                .disabled(model.openingID != nil || model.user == nil)
            }
        }
        .frame(minHeight: wide ? 90 : 70)
    }

    private var searchBox: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(OrnaStyle.muted)
            TextField(hasAuthors ? "搜索书名或已知作者" : "搜索书名", text: $query)
                .accessibilityIdentifier("shelf.query")
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($searchFocused)
                .onSubmit { searchFocused = false }
            if !query.isEmpty {
                Button {
                    query = ""
                    searchFocused = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(OrnaStyle.muted)
                        .frame(width: 36, height: 42)
                }
                .accessibilityLabel("清除搜索")
            }
        }
        .font(.callout)
        .padding(.horizontal, 13)
        .frame(minHeight: 42)
        .background(OrnaStyle.field, in: Capsule())
    }

    private func browse(_ target: ShelfCollection?) {
        query = ""
        searchFocused = false
        searching = false
        status = nil
        collection = target
    }

    @ViewBuilder
    private func fullShelf(width: CGFloat, wide: Bool, grid: Bool) -> some View {
        let visible = books
        if collection != nil {
            HStack {
                Button { browse(nil) } label: {
                    Label("返回首页", systemImage: "chevron.left")
                        .frame(minHeight: 44)
                }
                .accessibilityIdentifier("shelf.home")
                Spacer()
                if collection != .all {
                    Button("全部书籍") { browse(.all) }
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("shelf.all")
                }
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(OrnaStyle.purple)
        }
        toolbar(wide: wide, grid: grid, count: visible.count)
        if collection != nil {
            statusFilter
        }
        if visible.isEmpty { emptyState }
        else { tiles(visible, width: width, grid: grid) }
    }

    private var statusFilter: some View {
        let count = typeSize.isAccessibilitySize ? 2 : 4
        let tracks = Array(repeating: GridItem(.flexible(), spacing: 4), count: count)
        return LazyVGrid(columns: tracks, spacing: 4) {
            statusButton(nil)
            ForEach(ReadingStatus.allCases, id: \.self) { statusButton($0) }
        }
        .padding(3)
        .background(OrnaStyle.field, in: RoundedRectangle(cornerRadius: 12))
        .padding(.vertical, 8)
    }

    private func statusButton(_ value: ReadingStatus?) -> some View {
        Button { status = value } label: {
            Text(value?.label ?? "全部")
                .font(.subheadline.weight(status == value ? .bold : .regular))
                .foregroundStyle(status == value ? OrnaStyle.purple : OrnaStyle.muted)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(status == value ? OrnaStyle.card : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                .contentShape(Rectangle())
        }
        .accessibilityIdentifier("status.\(value?.rawValue ?? "all")")
        .accessibilityAddTraits(status == value ? .isSelected : [])
    }

    private func toolbar(wide: Bool, grid: Bool, count: Int) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
        return layout {
            HStack(alignment: .firstTextBaseline, spacing: wide ? 9 : 6) {
                Text(term.isEmpty ? (collection?.name(in: model.categories) ?? "全部书籍") : "搜索结果")
                    .font(wide ? .title2.bold() : .title3.bold())
                    .accessibilityAddTraits(.isHeader)
                Text(String(count))
                    .font(.footnote)
                    .foregroundStyle(OrnaStyle.subtle)
                Spacer(minLength: 0)
            }
            HStack(spacing: 0) {
                Button {
                    searchFocused = false
                    panel = .order
                } label: {
                    HStack(spacing: 6) {
                        Text(order.label)
                        Image(systemName: "chevron.down").font(.system(size: 9))
                    }
                    .font(.footnote)
                    .foregroundStyle(OrnaStyle.muted)
                    .frame(minHeight: 44)
                    .padding(.trailing, 12)
                }
                .accessibilityIdentifier("shelf.order")
                .accessibilityLabel("书架排序，\(order.label)")
                .disabled(model.user == nil)
                Rectangle().fill(OrnaStyle.line).frame(width: 1, height: 15)
                Button { showGrid = !grid } label: {
                    Image(systemName: grid ? "list.bullet" : "square.grid.2x2")
                        .font(.system(size: 17))
                        .frame(width: 44, height: 44, alignment: .center)
                        .contentShape(Rectangle())
                }
                .padding(.trailing, -10)
                .accessibilityIdentifier("shelf.layout")
                .accessibilityLabel(grid ? "切换为列表" : "切换为网格")
            }
        }
    }

    private func tiles(_ visible: [Book], width: CGFloat, grid: Bool) -> some View {
        let wide = width > 700
        let gridCount = width >= 1270 ? 6 : width > 1000 ? 5 : wide ? 4 : width > 370 ? 3 : 2
        let columns = grid ? gridCount : (wide ? 2 : 1)
        let count = typeSize.isAccessibilitySize ? max(1, columns / 2) : columns
        let gap: CGFloat = grid ? width * (wide ? 0.034 : 0.05) : 50
        let tracks = Array(repeating: GridItem(.flexible(), spacing: gap, alignment: .top), count: count)
        return LazyVGrid(columns: tracks, spacing: grid ? (wide ? 34 : 23) : 0) {
            ForEach(visible) { book in
                Button { select(book) } label: {
                    ShelfTile(model: model, book: book, grid: grid, wide: wide, opening: model.openingID == book.id || pendingSelection?.id == book.id)
                        .contentShape(Rectangle())
                }
                .accessibilityIdentifier("shelf.book.\(book.id)")
                .accessibilityLabel(book.shelfDescription)
                .accessibilityHint(book.unavailableReason ?? book.readAction)
                .disabled(model.openingID != nil || (model.user == nil && model.startupPreview == nil && book.sources.isEmpty))
            }
        }
        .padding(.top, grid ? (wide ? 20 : 13) : 0)
    }

    @ViewBuilder
    private var emptyState: some View {
        if model.user == nil && model.startupPreview == nil && term.isEmpty {
            VStack(spacing: 18) {
                ForEach(0..<3, id: \.self) { _ in
                    HStack(spacing: 16) {
                        RoundedRectangle(cornerRadius: 5).frame(width: 56, height: 84)
                        VStack(alignment: .leading, spacing: 12) {
                            Capsule().frame(maxWidth: 190, maxHeight: 13)
                            Capsule().frame(maxWidth: 116, maxHeight: 9)
                        }
                        Spacer()
                    }
                }
            }
            .foregroundStyle(OrnaStyle.line)
            .padding(.vertical, 16)
            .accessibilityHidden(true)
        } else if status != nil && term.isEmpty {
            VStack(spacing: 10) {
                Text("没有符合此阅读状态的书籍").font(.headline)
                Button("查看所有状态") { status = nil }.foregroundStyle(OrnaStyle.purple).frame(minHeight: 44)
            }
            .padding(.vertical, 40)
        } else if let collection, collection != .all && term.isEmpty {
            Text("此分类暂无 PDF").foregroundStyle(OrnaStyle.muted).padding(.vertical, 40)
        } else {
            VStack(spacing: 13) {
                Image(systemName: term.isEmpty ? "books.vertical" : "magnifyingglass")
                    .font(.system(size: 36))
                    .foregroundStyle(OrnaStyle.subtle)
                Text(term.isEmpty ? "书架还是空的" : "没找到这本书").font(.headline)
                Text(term.isEmpty ? "从「文件」或浏览器轻点分享，选择 Orna 即可添加 PDF 或网页。" : (hasAuthors ? "试试书名，作者仅限已打开且有作者信息的 PDF。" : "试试书名中的其他关键词。"))
                    .foregroundStyle(OrnaStyle.muted)
                    .font(.subheadline)
                if !term.isEmpty {
                    Button("清除搜索") { query = "" }
                        .foregroundStyle(OrnaStyle.purple)
                }
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 320)
        }
    }

    private func select(_ book: Book) {
        searchFocused = false
        if model.busy && (model.user != nil || model.startupPreview != nil) {
            // A tap during refresh follows the same record once the live list arrives.
            pendingSelection = pendingSelection?.id == book.id ? nil : book
            return
        }
        pendingSelection = nil
        if book.isWeb {
            guard !privacyLocked, let url = book.webURL else {
                model.errorMessage = "网页链接不可用。"
                return
            }
            openURL(url) { accepted in
                if !accepted { model.errorMessage = "无法打开网页，请检查浏览器设置。" }
            }
        } else if book.unavailableReason != nil {
            panel = .blocked(book)
        } else {
            Task { await model.open(book) }
        }
    }

    private func refreshIfIdle() async {
        guard model.openingID == nil, !model.busy else { return }
        await model.refresh()
        await model.finishPendingShare()
    }

    private func retryAfterDismissal() {
        guard let retry = pendingRetry else { return }
        pendingRetry = nil
        guard !privacyLocked else { return }
        Task { await model.open(retry.book, preferredSource: retry.source) }
    }
}

@MainActor
private struct DownloadStatus: View {
    @ObservedObject var model: MobileModel

    private var amounts: String {
        let size = ByteCountFormatter()
        size.countStyle = .file
        let read = size.string(fromByteCount: model.downloadedBytes)
        if let total = model.downloadTotal, total > 0 {
            return read + " / " + size.string(fromByteCount: total)
        }
        return model.downloadedBytes > 0 ? read : "正在连接…"
    }

    var body: some View {
        HStack(spacing: 14) {
            if let total = model.downloadTotal, total > 0 {
                let fraction = min(1, Double(model.downloadedBytes) / Double(total))
                ZStack {
                    Circle().stroke(OrnaStyle.lavender, lineWidth: 3)
                    Circle().trim(from: 0, to: CGFloat(fraction))
                        .stroke(OrnaStyle.purple, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                }
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)
            } else {
                ProgressView()
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("正在打开 PDF").font(.subheadline.weight(.semibold))
                Text(amounts).font(.caption.monospacedDigit()).foregroundStyle(OrnaStyle.muted)
            }
            .accessibilityElement(children: .combine)
            Spacer()
            Button("取消") { model.cancelOpening() }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(OrnaStyle.purple)
                .frame(minWidth: 44, minHeight: 44)
                .accessibilityLabel("取消下载")
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 10)
        .frame(maxWidth: 420)
        .background(OrnaStyle.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .shadow(color: .black.opacity(0.10), radius: 14, y: 4)
        .padding(.horizontal, 18)
        .padding(.bottom, 10)
    }
}
