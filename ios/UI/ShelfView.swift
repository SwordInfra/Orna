import SwiftUI
import UIKit

enum ShelfOrder: String, CaseIterable {
    case added, recent, title, progress

    var label: String {
        switch self {
        case .added: return "最近添加"
        case .recent: return "最近阅读"
        case .title: return "书名排序"
        case .progress: return "阅读进度"
        }
    }
}

private enum ShelfPanel: Identifiable {
    case choice(AccountChoice)
    case cloud
    case order
    case collections
    case blocked(Book)

    var id: String {
        switch self {
        case .choice(let choice): return "profile." + choice.id
        case .cloud: return "cloud"
        case .order: return "order"
        case .collections: return "collections"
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
    private enum HomePage { case activity, categories }

    @ObservedObject var model: MobileModel
    @Environment(\.openURL) private var openURL
    @State private var panel: ShelfPanel?
    @State private var pendingSelection: Book?
    @State private var pendingRetry: (book: Book, source: Book.Source)?
    @Environment(\.scenePhase) private var scenePhase
    // First launch follows the available width. Only an explicit choice persists.
    @AppStorage("shelf.grid") private var showGrid: Bool?
    @AppStorage("shelf.order") private var order = ShelfOrder.added
    @State private var query = ""
    @State private var searching = false
    @State private var collection: ShelfCollection?
    @State private var status: ReadingStatus?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var homePage: HomePage?
    @State private var showingAccount = false
    @State private var shelfHeight: CGFloat = 0
    @State private var detailHeight: CGFloat = 0
    @State private var activityPeriod = Calendar.Component.month
    @FocusState private var searchFocused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    private var needsSync: Bool { model.progressOverdue }
    private var hasAuthors: Bool { model.displayedBooks.contains { $0.shelfAuthor != nil } }
    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var privacyLocked: Bool { scenePhase != .active || model.shielded || model.user == nil }

    private var shelves: [ShelfStack] {
        let all = model.displayedBooks
        return [ShelfStack(id: .all, title: "全部书籍", books: all)]
            + ShelfStack.groups(books: all, categories: model.categories)
    }

    private func books(in source: [Book]) -> [Book] {
        let filter = term
        let result = source.filter { book in
            if let status, book.isWeb || book.readingStatus != status { return false }
            return filter.isEmpty || book.title.localizedStandardContains(filter) ||
                book.shelfAuthor?.localizedStandardContains(filter) == true
        }
        switch order {
        case .added: return result.sorted(by: Book.newest)
        case .recent: return result
        case .title: return result.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
        case .progress: return result.sorted { ($0.readFraction ?? -1) > ($1.readFraction ?? -1) }
        }
    }

    private var opening: Book? {
        if let queued = pendingSelection, !queued.isWeb { return queued }
        return model.openingBook
    }

    private var showingCategoryDetail: Bool { homePage == .categories && collection != nil }

    private var shelfPages: some View {
        // Each level keeps its own scroll container when the next page is pushed.
        ZStack {
            shelf(covered: homePage != nil, contentHeight: $shelfHeight)
                .allowsHitTesting(homePage == nil)
                .accessibilityHidden(homePage != nil)
            if homePage == .activity {
                ReadingFootprintPage(model: model, period: $activityPeriod) { homePage = nil }
                    .refreshable { await refreshIfIdle() }
                    .accessibilityAddTraits(.isModal)
                    .transition(.move(edge: .trailing))
            }
            if homePage == .categories {
                HomeDetailPage(title: "分类书架", backID: "categories.back", close: { homePage = nil }) { width, wide in
                    let categories = shelves.dropFirst()
                    if categories.isEmpty {
                        Text("暂无分类书架").foregroundStyle(OrnaStyle.muted)
                    } else {
                        ShelfCategoryGrid(model: model, stacks: categories, width: width, wide: wide, browse: browse)
                            .frame(maxWidth: 1356)
                    }
                }
                .buttonStyle(.plain)
                .refreshable { await refreshIfIdle() }
                .allowsHitTesting(!showingCategoryDetail)
                .accessibilityHidden(showingCategoryDetail)
                .accessibilityAddTraits(.isModal)
                .transition(.move(edge: .trailing))
            }
            if showingCategoryDetail {
                shelf(covered: false, contentHeight: $detailHeight)
                    .accessibilityAction(.escape) { browse(nil) }
                    .accessibilityAddTraits(.isModal)
                    .transition(.move(edge: .trailing))
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: homePage)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: showingCategoryDetail)
    }

    private var pages: some View {
        ZStack {
            shelfPages
                .allowsHitTesting(!showingAccount)
                .accessibilityHidden(showingAccount)
            if showingAccount {
                AccountPage(model: model, backTitle: collection == nil && term.isEmpty ? "首页" : "返回",
                            choose: { panel = .choice($0) }, cloud: { panel = .cloud },
                            close: { showingAccount = false })
                    .accessibilityAddTraits(.isModal)
                    .transition(.move(edge: .trailing))
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: showingAccount)
        .allowsHitTesting(opening == nil)
        .accessibilityHidden(opening != nil)
        .overlay {
            if let opening {
                ReaderOpening(book: opening, received: model.downloadedBytes, total: model.downloadTotal) {
                    pendingSelection = nil
                    model.cancelOpening()
                }
            }
        }
    }

    private func openPage(_ page: HomePage) {
        guard !privacyLocked, model.openingID == nil else { return }
        pendingSelection = nil
        searchFocused = false
        homePage = page
    }

    private func shelf(covered: Bool, contentHeight: Binding<CGFloat>) -> some View {
        GeometryReader { proxy in
            let width = min(proxy.size.width, 1440)
            let wide = width > 700
            let grid = showGrid ?? wide
            ScrollView {
                // A transparent background can still expose its buttons to
                // VoiceOver. Preserve only its height and the scroll offset.
                if covered || showingAccount || opening != nil || model.document != nil {
                    Color.clear.frame(height: contentHeight.wrappedValue).accessibilityHidden(true)
                } else {
                    VStack(spacing: 0) {
                        header(wide: wide, width: width)
                        if collection == nil && term.isEmpty && !model.displayedBooks.isEmpty {
                            ReadingHome(model: model, width: width, height: proxy.size.height,
                                        pendingID: pendingSelection?.id, select: select, browse: browse,
                                        openCategories: { openPage(.categories) },
                                        activityPeriod: $activityPeriod, openActivity: { openPage(.activity) })
                        } else if model.displayedBooks.isEmpty && collection == nil && term.isEmpty {
                            emptyState
                            if let activity = model.readingActivity, model.user != nil {
                                ReadingFootprint(activity: activity, wide: wide && !typeSize.isAccessibilitySize,
                                                 period: $activityPeriod, openDetails: { openPage(.activity) })
                            }
                        } else {
                            fullShelf(width: width, wide: wide, grid: grid)
                        }
                    }
                    .padding(.horizontal, width * (wide ? 0.052 : 0.053))
                    .padding(.bottom, 50)
                    .frame(maxWidth: 1440)
                    .frame(maxWidth: .infinity)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                        if height > 0 { contentHeight.wrappedValue = height }
                    }
                }
            }
            .id(covered ? nil : collection)
            .refreshable { await refreshIfIdle() }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: wide) { _, newValue in
                if !covered { searching = !newValue && !query.isEmpty }
            }
        }
        .foregroundStyle(OrnaStyle.text)
        .background(OrnaStyle.background.ignoresSafeArea())
        .buttonStyle(.plain)
    }

    var body: some View {
        pages
        .sheet(item: $panel, onDismiss: retryAfterDismissal) { item in
            ProtectedShelfPanel(model: model) {
                switch item {
                case .choice(let choice):
                    AccountChoiceSheet(choice: choice)
                case .cloud:
                    CloudStatusSheet(model: model)
                case .order:
                    OrderSheet(order: $order)
                case .collections:
                    ShelfPicker(model: model, shelves: shelves, selection: collection ?? .all, choose: switchShelf)
                case .blocked(let book):
                    BlockedBookSheet(book: book) { pendingRetry = (book, $0) }
                }
            }
        }
        .alert("Orna", isPresented: Binding(
            get: { !privacyLocked && model.errorMessage != nil && panel == nil },
            set: { presented in
                guard !presented, !privacyLocked, let message = model.errorMessage else { return }
                // SwiftUI can dismiss an alert during a view update.
                Task { @MainActor in
                    if model.errorMessage == message { model.errorMessage = nil }
                }
            }
        )) {
            Button("知道了", role: .cancel) {}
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
        .onChange(of: model.user?.id) { _, _ in showingAccount = false }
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
                    if collection == nil && term.isEmpty && !typeSize.isAccessibilitySize {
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
                    guard !privacyLocked, model.openingID == nil else { return }
                    pendingSelection = nil
                    searchFocused = false
                    showingAccount = true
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
                .accessibilityLabel(needsSync ? "个人中心，有待同步的进度" : "个人中心")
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
        pendingSelection = nil
        query = ""
        searchFocused = false
        searching = false
        status = nil
        collection = target
    }

    private func switchShelf(_ target: ShelfCollection) {
        panel = nil
        if target != collection { browse(target) }
    }

    private func fullShelf(width: CGFloat, wide: Bool, grid: Bool) -> some View {
        let options = shelves
        let selection = collection ?? .all
        let visible = books(in: options.first { $0.id == selection }?.books ?? [])
        return LazyVStack(spacing: 0, pinnedViews: [.sectionHeaders]) {
            toolbar(grid: grid)
            Section {
                if !term.isEmpty {
                    Text("搜索结果 · \(visible.count) 项")
                        .font(.footnote)
                        .foregroundStyle(OrnaStyle.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 10)
                }
                if collection != nil {
                    statusFilter
                        .frame(maxWidth: wide && !typeSize.isAccessibilitySize ? 380 : .infinity)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if visible.isEmpty { emptyState }
                else { tiles(visible, width: width, grid: grid) }
            } header: {
                ShelfRail(shelves: options, selection: selection, visibleCount: visible.count,
                          wide: wide && UIDevice.current.userInterfaceIdiom == .pad, choose: switchShelf) {
                    searchFocused = false
                    panel = .collections
                }
                .disabled(model.user == nil)
            }
        }
        .onChange(of: options.map(\.id)) { _, ids in
            if let collection, !ids.contains(collection) { browse(.all) }
        }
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
        .padding(.top, 14)
        .padding(.bottom, 6)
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

    private func toolbar(grid: Bool) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
        return layout {
            Button { browse(nil) } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.left")
                    Text(showingCategoryDetail ? "分类书架" : "返回首页")
                }
                .frame(minHeight: 44)
            }
            .accessibilityIdentifier(showingCategoryDetail ? "categories.detail.back" : "shelf.home")
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                Button {
                    searchFocused = false
                    panel = .order
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.up.arrow.down")
                        Text(order.label)
                    }
                    .frame(minHeight: 44)
                    .padding(.trailing, 8)
                }
                .accessibilityIdentifier("shelf.order")
                .accessibilityLabel("书架排序，\(order.label)")
                .disabled(model.user == nil)
                Button { showGrid = !grid } label: {
                    Image(systemName: grid ? "list.bullet" : "square.grid.2x2")
                        .font(.system(size: 17))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .padding(.trailing, -10)
                .accessibilityIdentifier("shelf.layout")
                .accessibilityLabel(grid ? "切换为列表" : "切换为网格")
            }
        }
        .font(.subheadline.weight(.medium))
        .foregroundStyle(OrnaStyle.purple)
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
        } else if status != nil {
            VStack(spacing: 10) {
                Text("没有符合条件的书籍").font(.headline)
                Button("清除筛选") { status = nil; query = "" }.foregroundStyle(OrnaStyle.purple).frame(minHeight: 44)
            }
            .padding(.vertical, 40)
        } else if let collection, collection != .all && term.isEmpty {
            Text("此分类暂无书籍或网页").foregroundStyle(OrnaStyle.muted).padding(.vertical, 40)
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
struct ReaderOpening: View {
    let book: Book
    var received: Int64 = 0
    var total: Int64? = nil
    var preparing = false
    let back: () -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var slide = false

    private var fraction: CGFloat? {
        guard let total, total > 0, received < total else { return nil }
        return CGFloat(max(0, received)) / CGFloat(total)
    }

    private var label: String {
        if preparing || (total != nil && received > 0 && fraction == nil) { return "正在排版" }
        return received > 0 || total != nil ? "正在读取正文" : "正在检查书籍"
    }

    private var position: String {
        let page = max(1, book.page ?? 1)
        guard let count = book.pageCount, count > 0 else { return "第 \(page) 页" }
        return "第 \(min(page, count)) 页　/　共 \(count) 页"
    }

    var body: some View {
        VStack(spacing: 0) {
            Text(book.title)
                .font(.system(size: 16, weight: .semibold))
                .lineLimit(1)
                .padding(.horizontal, 58)
                .frame(maxWidth: .infinity, minHeight: 56)
                .overlay(alignment: .leading) {
                    Button(action: back) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 17, weight: .medium))
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(OrnaStyle.purple)
                    .buttonStyle(.plain)
                    .padding(.leading, 8)
                    .accessibilityLabel("返回")
                    .accessibilityIdentifier("reader.opening.back")
                }
            Divider()
            VStack(spacing: 14) {
                Image("OrnaMark")
                    .resizable().scaledToFit()
                    .frame(width: 66, height: 66)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .shadow(color: OrnaStyle.purple.opacity(0.14), radius: 9, y: 5)
                    .padding(.bottom, 16)
                    .accessibilityHidden(true)
                HStack {
                    Text(label).font(.body.weight(.medium))
                    if let fraction {
                        Spacer()
                        Text("\(Int(fraction * 100))%")
                            .monospacedDigit().fontWeight(.semibold).foregroundStyle(OrnaStyle.purple)
                    }
                }
                GeometryReader { proxy in
                    let width = proxy.size.width
                    ZStack(alignment: .leading) {
                        Capsule().fill(OrnaStyle.line)
                        if let fraction {
                            Capsule().fill(OrnaStyle.purple).frame(width: width * fraction)
                        } else {
                            Capsule().fill(OrnaStyle.purple)
                                .frame(width: width * 0.3)
                                .offset(x: width * (reduceMotion ? 0.35 : (slide ? 0.7 : 0)))
                                .animation(reduceMotion ? nil : .easeInOut(duration: 0.95).repeatForever(), value: slide)
                                .onAppear { slide = true }
                                .onDisappear { slide = false }
                        }
                    }
                }
                .frame(height: 5)
                Text(position).font(.subheadline.monospacedDigit()).foregroundStyle(OrnaStyle.muted)
            }
            .accessibilityElement(children: .combine)
            .frame(maxWidth: 232)
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .offset(y: -28)
        }
        .foregroundStyle(OrnaStyle.text)
        .background((scheme == .dark ? Color(red: 0.106, green: 0.102, blue: 0.129) : Color.white).ignoresSafeArea())
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { back() }
    }
}
