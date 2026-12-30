import SwiftUI

struct ShelfRail: View {
    let shelves: [ShelfStack]
    let selection: ShelfCollection
    let visibleCount: Int
    let wide: Bool
    let choose: (ShelfCollection) -> Void
    let showPicker: () -> Void

    @State private var available: CGFloat = 0
    @State private var tabBounds = CGRect.zero
    @Namespace private var viewport

    // Measure against the entire row, not the space left after inserting the arrow.
    private var needsPicker: Bool { !wide || tabBounds.width > available + 1 }

    var body: some View {
        HStack(spacing: 4) {
            ScrollViewReader { reader in
                ScrollView(.horizontal) {
                    HStack(spacing: wide ? 34 : 21) {
                        ForEach(shelves) { shelf in
                            tab(shelf).id(shelf.id)
                        }
                    }
                    .background {
                        GeometryReader { proxy in
                            Color.clear.onChange(of: proxy.frame(in: .named(viewport)), initial: true) { _, rect in
                                tabBounds = rect
                            }
                        }
                    }
                }
                .coordinateSpace(name: viewport)
                .scrollIndicators(.hidden)
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                .mask(edgeFade)
                .onChange(of: available, initial: true) { _, width in
                    if width > 0 { reader.scrollTo(selection, anchor: .center) }
                }
                .onChange(of: selection) { _, target in reader.scrollTo(target, anchor: .center) }
                .onChange(of: tabBounds.width) { _, _ in reader.scrollTo(selection, anchor: .center) }
            }
            if needsPicker {
                Button(action: showPicker) {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(OrnaStyle.purple)
                        .frame(width: 29, height: 29)
                        .background(OrnaStyle.lavender, in: Circle())
                        .frame(width: 44, height: 46, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("切换书架")
                .accessibilityIdentifier("shelf.switch")
            }
        }
        .background {
            GeometryReader { proxy in
                Color.clear.onChange(of: proxy.size.width, initial: true) { _, width in available = width }
            }
        }
        .background(OrnaStyle.background)
        .overlay(alignment: .bottom) {
            Rectangle().fill(OrnaStyle.line).frame(height: 1).allowsHitTesting(false)
        }
    }

    private var edgeFade: some View {
        let width = available - (needsPicker ? 48 : 0)
        return LinearGradient(stops: [
            .init(color: tabBounds.minX < -2 ? .clear : .black, location: 0),
            .init(color: .black, location: 0.065),
            .init(color: .black, location: 0.935),
            .init(color: tabBounds.maxX > width + 2 ? .clear : .black, location: 1)
        ], startPoint: .leading, endPoint: .trailing)
    }

    private func tab(_ shelf: ShelfStack) -> some View {
        let current = shelf.id == selection
        return Button { choose(shelf.id) } label: {
            HStack(spacing: 6) {
                Text(shelf.title)
                    .font(current ? (wide ? .title3.bold() : .headline.bold()) : (wide ? .body : .callout))
                    .foregroundStyle(current ? OrnaStyle.text : OrnaStyle.muted)
                if current {
                    Text(String(visibleCount))
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(OrnaStyle.purple)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(OrnaStyle.lavender, in: Capsule())
                }
            }
            .fixedSize()
            .padding(.vertical, 8)
            .frame(minHeight: wide ? 56 : 50)
            .overlay(alignment: .bottom) {
                if current {
                    Capsule().fill(OrnaStyle.accent).frame(width: 25, height: 3)
                }
            }
            .contentShape(Rectangle())
        }
        .accessibilityLabel(shelf.title)
        .accessibilityValue(current ? "\(visibleCount) 项" : "")
        .accessibilityAddTraits(current ? .isSelected : [])
        .accessibilityIdentifier(shelf.id == .all ? "shelf.all" : "tab." + shelf.accessibilityID)
    }
}

@MainActor
struct ShelfPicker: View {
    let model: MobileModel
    let shelves: [ShelfStack]
    let selection: ShelfCollection
    let choose: (ShelfCollection) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 7) {
            HStack {
                Text("切换书架").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("关闭") { dismiss() }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(OrnaStyle.purple)
                    .frame(minWidth: 44, minHeight: 44)
            }
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(shelves) { shelf in
                            choice(shelf).id(shelf.id)
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                .onAppear { reader.scrollTo(selection, anchor: .center) }
            }
        }
        .padding(.horizontal, 21)
        .padding(.top, 18)
        .foregroundStyle(OrnaStyle.text)
        .buttonStyle(.plain)
        .presentationDetents([.height(min(610, 88 + 72 * CGFloat(shelves.count))), .large])
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(26)
        .presentationBackground(OrnaStyle.background)
    }

    private func choice(_ shelf: ShelfStack) -> some View {
        let current = shelf.id == selection
        let shape = RoundedRectangle(cornerRadius: 15)
        return Button { choose(shelf.id) } label: {
            HStack(spacing: 15) {
                if shelf.id == .all {
                    Image(systemName: "books.vertical")
                        .font(.title3)
                        .foregroundStyle(OrnaStyle.purple)
                        .frame(width: 41, height: 41)
                        .background(current ? OrnaStyle.card : OrnaStyle.lavender, in: RoundedRectangle(cornerRadius: 12))
                        .frame(width: 48)
                } else {
                    ShelfCoverStack(model: model, stack: shelf, large: false)
                }
                Text(shelf.title)
                    .font(.callout.weight(current ? .semibold : .regular))
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Text(String(shelf.books.count))
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(current ? OrnaStyle.purple : OrnaStyle.muted)
                Image(systemName: "checkmark").font(.subheadline.bold()).opacity(current ? 1 : 0)
            }
            .foregroundStyle(current ? OrnaStyle.purple : OrnaStyle.text)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(minHeight: 72)
            .background(current ? OrnaStyle.lavender : Color.clear, in: shape)
            .overlay(alignment: .bottom) {
                if !current { Divider().padding(.leading, 76) }
            }
            .contentShape(shape)
        }
        .accessibilityLabel(shelf.title)
        .accessibilityValue("\(shelf.books.count) 项")
        .accessibilityAddTraits(current ? .isSelected : [])
        .accessibilityIdentifier("choice." + shelf.accessibilityID)
    }
}
