import SwiftUI

/// Every saved record belongs to one shelf. Reading activity remains PDF-only.
enum ShelfCollection: Hashable {
    case all, uncategorized, category(String)

    static func group(_ book: Book, known: Set<String>) -> Self {
        guard let id = book.categoryId, known.contains(id) else { return .uncategorized }
        return .category(id)
    }
}

struct ShelfStack: Identifiable {
    let id: ShelfCollection
    let title: String
    let books: [Book]

    var accessibilityID: String {
        if id == .all { return "shelf.all" }
        if case .category(let value) = id { return "category.\(value)" }
        return "shelf.uncategorized"
    }

    static func groups(books: [Book], categories: [ShelfCategory]) -> [Self] {
        let known = Set(categories.map(\.id))
        let grouped = Dictionary(grouping: books) { ShelfCollection.group($0, known: known) }
        var stacks = categories.compactMap { category -> Self? in
            let id = ShelfCollection.category(category.id)
            guard let members = grouped[id] else { return nil }
            return Self(id: id, title: category.name, books: members)
        }
        if let other = grouped[.uncategorized] {
            stacks.append(Self(id: .uncategorized, title: "未分类", books: other))
        }
        return stacks
    }
}

@MainActor
struct ReadingHome: View {
    @ObservedObject var model: MobileModel
    let width: CGFloat
    let height: CGFloat
    let pendingID: String?
    let select: (Book) -> Void
    let browse: (ShelfCollection) -> Void
    let openCategories: () -> Void
    @Binding var activityPeriod: Calendar.Component
    let openActivity: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    private var wide: Bool { width > 700 && height >= 470 && !typeSize.isAccessibilitySize }
    private var gap: CGFloat { wide ? 26 : 14 }

    var body: some View {
        let books = model.displayedBooks
        let hero = Book.resumeCandidate(in: books)
        let recent = books.lazy.filter {
            !$0.isWeb && $0.recentReadingAt != nil && $0.id != hero?.id
        }.prefix(3)
        let stacks = ShelfStack.groups(books: books, categories: model.categories)
        VStack(alignment: .leading, spacing: gap) {
            if wide, let hero {
                HStack(alignment: .top, spacing: gap) {
                    resume(hero)
                    recentRow(Array(recent), hasResume: true).frame(width: width * 0.33)
                }
            } else {
                if let hero { resume(hero) }
                recentRow(Array(recent), hasResume: hero != nil)
            }
            if !stacks.isEmpty { categories(stacks) }
            ReadingFootprint(activity: model.readingActivity, wide: wide, period: $activityPeriod, openDetails: openActivity)
        }
    }

    private func resume(_ book: Book) -> some View {
        Button { select(book) } label: {
            ResumeCard(book: book, wide: wide, compact: height < 470 || typeSize.isAccessibilitySize,
                       opening: model.openingID == book.id || pendingID == book.id)
        }
        .accessibilityIdentifier("shelf.resume")
        .accessibilityLabel("\(book.readAction)，\(book.title)，\(book.shelfCredit)，\(book.pageDescription)")
        .disabled(model.openingID != nil)
    }

    private func recentRow(_ recent: [Book], hasResume: Bool) -> some View {
        VStack(alignment: .leading, spacing: wide ? 8 : 4) {
            HStack {
                Text("最近阅读").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                Button { browse(.all) } label: {
                    HomeLink(title: wide ? "查看全部" : "全部书籍")
                }
                .accessibilityLabel("全部书籍")
                .accessibilityIdentifier("shelf.all")
            }
            if recent.isEmpty {
                Text(hasResume ? "其他最近读过的 PDF 会出现在这里。" : "从全部书籍打开一本 PDF，就可以在这里继续阅读。")
                    .font(.subheadline)
                    .foregroundStyle(OrnaStyle.muted)
                    .padding(.vertical, 22)
            } else {
                let count = typeSize.isAccessibilitySize ? 1 : 3
                let tracks = Array(repeating: GridItem(.flexible(), spacing: 15, alignment: .top), count: count)
                LazyVGrid(columns: tracks, alignment: .leading, spacing: 12) {
                    ForEach(recent) { book in
                        Button { select(book) } label: {
                            recentTile(book).contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("recent.\(book.id)")
                        .accessibilityLabel("\(book.title)，\(book.readingStatus.label)，\(book.pageDescription)")
                        .accessibilityHint(book.unavailableReason ?? book.readAction)
                        .disabled(model.openingID != nil || (model.user == nil && model.startupPreview == nil && book.sources.isEmpty))
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func recentTile(_ book: Book) -> some View {
        let opening = model.openingID == book.id || pendingID == book.id
        if typeSize.isAccessibilitySize {
            ShelfTile(model: model, book: book, grid: false, wide: false, opening: opening)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                BookJacket(model: model, book: book)
                    .overlay { if opening { ProgressView().padding(8).background(.regularMaterial, in: Circle()) } }
                Text(book.title).font(.subheadline.weight(.semibold)).lineLimit(1).padding(.top, 3)
                if let reason = book.unavailableReason {
                    Text(reason).font(.caption).foregroundStyle(OrnaStyle.muted)
                } else {
                    HStack(spacing: 3) {
                        if let page = book.page, page > 0 { Text("第 \(page) 页") }
                        else { Text(book.readingStatus.label) }
                        Spacer(minLength: 0)
                        if let percent = book.percentageText { Text(percent) }
                    }
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(OrnaStyle.muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    if let fraction = book.readFraction {
                        ProgressView(value: fraction).tint(OrnaStyle.accent)
                    }
                }
            }
            .multilineTextAlignment(.leading)
        }
    }

    private func categories(_ stacks: [ShelfStack]) -> some View {
        let limit = wide ? 4 : 2
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("分类书架").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                Spacer()
                if stacks.count > limit {
                    Button(action: openCategories) {
                        HomeLink(title: "查看全部")
                    }
                    .accessibilityIdentifier("shelf.categories")
                }
            }
            .frame(minHeight: 44)
            ShelfCategoryGrid(model: model, stacks: stacks.prefix(limit), width: width, wide: wide, browse: browse)
        }
    }
}

@MainActor
struct ShelfCategoryGrid: View {
    let model: MobileModel
    let stacks: ArraySlice<ShelfStack>
    let width: CGFloat
    let wide: Bool
    let browse: (ShelfCollection) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let columns = typeSize.isAccessibilitySize ? 1 : (wide ? 4 : 2)
        let tracks = Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: columns)
        LazyVGrid(columns: tracks, spacing: 12) {
            ForEach(stacks) { stack in
                Button { browse(stack.id) } label: {
                    categoryCard(stack)
                }
                .accessibilityLabel("\(stack.title)，\(stack.books.count) 本")
                .accessibilityIdentifier(stack.accessibilityID)
            }
        }
    }

    private func categoryCard(_ stack: ShelfStack) -> some View {
        let large = wide && width >= 940
        let shape = RoundedRectangle(cornerRadius: 15, style: .continuous)
        return HStack(spacing: large ? 15 : 9) {
            ShelfCoverStack(model: model, stack: stack, large: large)
            VStack(alignment: .leading, spacing: 5) {
                Text(stack.title)
                    .font(large ? .headline : .subheadline.bold())
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 2)
                Text("\(stack.books.count) 本")
                    .font(.caption)
                    .foregroundStyle(OrnaStyle.muted)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            if large { Image(systemName: "chevron.right").font(.caption).foregroundStyle(OrnaStyle.subtle) }
        }
        .padding(.horizontal, large ? 16 : 10)
        .padding(.vertical, large ? 18 : 13)
        .frame(minHeight: large ? 96 : 86)
        .background(OrnaStyle.card, in: shape)
        .overlay(shape.strokeBorder(OrnaStyle.line))
        .contentShape(shape)
    }
}

@MainActor
struct ShelfCoverStack: View {
    let model: MobileModel
    let stack: ShelfStack
    let large: Bool

    var body: some View {
        let covers = Array(stack.books.sorted(by: Book.newest).prefix(3))
        ZStack {
            ForEach(covers.indices.reversed(), id: \.self) { index in
                let offset = CGFloat(index) - CGFloat(covers.count - 1) / 2
                BookJacket(model: model, book: covers[index])
                    .frame(width: large ? 39 : 30)
                    .rotationEffect(.degrees(Double(offset) * 10))
                    .offset(x: offset * (large ? 11 : 8))
            }
        }
        .frame(width: large ? 64 : 48)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

struct HomeLink: View {
    let title: String

    var body: some View {
        HStack(spacing: 5) {
            Text(title)
            Image(systemName: "chevron.right").font(.caption2)
        }
        .font(.subheadline)
        .foregroundStyle(OrnaStyle.purple)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}
