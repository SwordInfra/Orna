import SwiftUI

@MainActor
struct ShelfTile: View {
    let model: MobileModel
    let book: Book
    let grid: Bool
    let wide: Bool
    let opening: Bool

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let jacket = BookJacket(model: model, book: book)
        let coverWidth: CGFloat = wide ? 64 : 56
        let gap: CGFloat = wide ? 18 : 15
        if grid {
            VStack(alignment: .leading, spacing: wide ? 14 : 10) {
                jacket.overlay {
                    if opening {
                        ProgressView()
                            .padding(12)
                            .background(.regularMaterial, in: Circle())
                    }
                }
                details
            }
        } else {
            HStack(spacing: gap) {
                jacket.frame(width: coverWidth)
                details
                trailingIcon.frame(width: wide ? 36 : 34, height: wide ? 36 : 34)
            }
            .padding(.vertical, wide ? 14 : 12)
            .overlay(alignment: .bottom) {
                Rectangle().fill(OrnaStyle.line).frame(height: 1)
                    .padding(.leading, coverWidth + gap)
            }
        }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(book.title)
                .font(grid && !wide ? .subheadline.weight(.semibold) : .headline)
                .foregroundStyle(OrnaStyle.text)
                .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                .truncationMode(.tail)
            if book.isWeb {
                Text(book.pageDescription).lineLimit(1)
            } else if !grid {
                HStack(spacing: 7) {
                    if let author = book.shelfAuthor {
                        Text(author).lineLimit(1)
                        Text("·")
                    }
                    Text(book.shelfSource).layoutPriority(1)
                }
            } else if let author = book.shelfAuthor {
                Text(author).lineLimit(1)
            }
            if !book.isWeb {
                Text(book.readingStatus.label)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(OrnaStyle.purple)
            }
            if let reason = book.unavailableReason {
                HStack(spacing: 4) {
                    if grid && wide { Image(systemName: "lock") }
                    Text(reason)
                    if !grid || wide, let page = book.page, page > 0 {
                        Text("·  第 \(page) 页").lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                }
            } else if book.isWeb {
                Text(book.readAction)
            } else {
                HStack(spacing: 6) {
                    if grid && wide, let progress = book.readFraction {
                        Capsule().fill(OrnaStyle.field)
                            .overlay(alignment: .leading) {
                                Capsule().fill(OrnaStyle.accent).frame(width: 32 * CGFloat(progress))
                            }
                            .frame(width: 32, height: 3)
                    }
                    Text(book.pageDescription).monospacedDigit()
                }
            }
        }
        .font(wide ? .footnote : .caption)
        .foregroundStyle(OrnaStyle.muted)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var trailingIcon: some View {
        if opening {
            ProgressView()
        } else if book.webURL != nil {
            Image(systemName: "arrow.up.right.square").foregroundStyle(OrnaStyle.purple)
        } else if book.unavailableReason != nil {
            Image(systemName: "lock").foregroundStyle(OrnaStyle.subtle)
        } else if let fraction = book.readFraction, let label = book.percentageText {
            ZStack {
                Circle().stroke(OrnaStyle.line, lineWidth: 2)
                Circle().trim(from: 0, to: CGFloat(fraction))
                    .stroke(OrnaStyle.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                Text(label)
                    .font(.system(size: wide ? 10 : 9, weight: .semibold))
                    .foregroundStyle(OrnaStyle.muted)
            }
            .padding(2)
        } else {
            Image(systemName: "book").foregroundStyle(OrnaStyle.purple)
        }
    }
}
