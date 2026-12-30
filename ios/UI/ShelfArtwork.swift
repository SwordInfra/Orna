import SwiftUI
import UIKit

extension Book {
    var shelfSource: String { isWeb ? "网页" : local ? "本地 PDF" : "在线 PDF" }
    var shelfAuthor: String? {
        guard let name = author?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return nil }
        return name
    }
    var shelfCredit: String { shelfAuthor.map { "\($0) · \(shelfSource)" } ?? shelfSource }

    var pageDescription: String {
        if isWeb { return webURL?.host ?? "网页链接不可用" }
        guard let page, page > 0 else { return "尚未阅读" }
        if let pageCount, pageCount >= page { return "第 \(page) / \(pageCount) 页" }
        return "第 \(page) 页"
    }

    var readAction: String { isWeb ? "在系统浏览器中打开" : (page ?? 0) > 0 ? "继续阅读" : "开始阅读" }
}

/// Keep the same paper proportions whether the server supplied an image or only a title.
private struct DocumentJacket: View {
    let book: Book

    var body: some View {
        GeometryReader { proxy in
            let width = proxy.size.width
            VStack(alignment: .leading, spacing: width * 0.055) {
                Text(book.isWeb ? "ORNA     /     WEB" : "ORNA     /     PDF")
                    .font(.system(size: width * 0.053, weight: .bold))
                    .tracking(width * 0.004)
                    .foregroundStyle(Color(red: 0.44, green: 0.26, blue: 0.75))
                Rectangle().fill(.black.opacity(0.15)).frame(height: width * 0.008)
                Text(book.title)
                    .font(.system(size: width * 0.15, weight: .bold))
                    .foregroundStyle(Color(red: 0.14, green: 0.13, blue: 0.18))
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)
                Text(book.shelfCredit)
                    .font(.system(size: width * 0.055))
                    .foregroundStyle(.gray)
                    .lineLimit(1)
                    .padding(.bottom, width * 0.055)
                ForEach(0..<3, id: \.self) { block in
                    VStack(alignment: .leading, spacing: width * 0.026) {
                        ForEach(0..<4, id: \.self) { _ in
                            Rectangle().fill(.gray.opacity(0.4)).frame(height: width * 0.013)
                        }
                    }
                    .frame(width: width * (block == 1 ? 0.6 : 0.8))
                }
            }
            .padding(.horizontal, width * 0.1)
            .padding(.top, width * 0.13)
        }
        .aspectRatio(2.0 / 3.0, contentMode: .fit)
        .background(.white)
        .clipped()
    }
}

@MainActor
private struct ShelfArtwork<Content: View>: View {
    @ObservedObject var model: MobileModel
    let book: Book
    @ViewBuilder var content: (UIImage?) -> Content
    @State private var cover: UIImage?
    @State private var loadedID: String?

    private var artworkID: String {
        guard model.startupPreview == nil else { return "pending" }
        guard !book.sources.isEmpty else { return "unavailable" }
        let local = model.previewVersions[book.id]?.uuidString ?? ""
        let remote = book.row.coverVersion ?? (book.hasCover ? "cover" : "")
        return "\(book.id)/\(book.createdAt)/\(remote)/\(book.row.fileVersion ?? "")/\(local)"
    }

    var body: some View {
        content(loadedID == artworkID ? cover : nil)
            .accessibilityHidden(true)
            .task(id: artworkID) {
                let requested = artworkID
                cover = nil
                guard model.startupPreview == nil, !book.sources.isEmpty, book.hasCover || model.previewVersions[book.id] != nil else { return }
                let image = await model.cover(book)
                guard !Task.isCancelled else { return }
                loadedID = requested
                cover = image
            }
    }
}

@MainActor
struct BookJacket: View {
    let model: MobileModel
    let book: Book

    var body: some View {
        Color.clear
            .aspectRatio(2.0 / 3.0, contentMode: .fit)
            .overlay {
                ShelfArtwork(model: model, book: book) { image in
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill()
                    } else {
                        DocumentJacket(book: book)
                    }
                }
            }
            .overlay(alignment: .leading) {
                LinearGradient(
                    colors: [.black.opacity(0.18), .white.opacity(0.19), .black.opacity(0.07), .clear],
                    startPoint: .leading, endPoint: .trailing
                )
                .frame(width: 6)
            }
            .clipShape(RoundedRectangle(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(.black.opacity(0.07)))
            .shadow(color: .black.opacity(0.14), radius: 4, y: 4)
    }
}

struct ResumeCard: View {
    let book: Book
    let width: CGFloat
    let compact: Bool
    let opening: Bool

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var typeSize
    private var wide: Bool { width > 700 }
    private var dark: Bool { colorScheme == .dark }
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: wide ? 23 : 18) }

    var body: some View {
        VStack(alignment: .leading, spacing: compact ? 8 : 12) {
            if !compact {
                Label(book.shelfAuthor ?? book.shelfSource, systemImage: "book")
                    .font(.caption.weight(.medium))
                    .lineLimit(1)
            }
            Text(book.title)
                .font(.custom("SongtiSC-Bold", size: compact ? 20 : wide ? 34 : 25, relativeTo: .title2))
                .foregroundStyle(dark ? Color.white : Color(red: 0.18, green: 0.13, blue: 0.28))
                .lineLimit(2)
                .minimumScaleFactor(0.82)
                .multilineTextAlignment(.leading)
            progress
            HStack(spacing: 8) {
                if opening { ProgressView().tint(.white) }
                else { Image(systemName: "book") }
                Text(book.readAction)
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 16)
            .frame(minHeight: 40)
            .background(Color(red: 0.45, green: 0.28, blue: 0.75), in: RoundedRectangle(cornerRadius: 11))
            .padding(.top, compact ? 0 : 4)
        }
        .foregroundStyle(dark ? Color.white.opacity(0.92) : Color(red: 0.32, green: 0.24, blue: 0.41))
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.trailing, typeSize.isAccessibilitySize ? 0 : width * (wide ? 0.38 : 0.22))
        .padding(.horizontal, wide ? 32 : 18)
        .padding(.vertical, compact ? 14 : wide ? 28 : 20)
        .frame(minHeight: compact ? 0 : wide ? 260 : 206, alignment: .leading)
        .background { landscape.allowsHitTesting(false).accessibilityHidden(true) }
        .clipShape(shape)
        .contentShape(.interaction, shape)
        .shadow(color: .black.opacity(0.06), radius: 5, y: 3)
    }

    private var progress: some View {
        VStack(alignment: .leading, spacing: 7) {
            if let chapter = book.chapter, !chapter.isEmpty, !compact {
                Text(chapter).lineLimit(1)
            }
            HStack(spacing: 6) {
                Text(book.pageDescription)
                if let percent = book.percentageText {
                    Spacer(minLength: 0)
                    Text(percent).bold().foregroundStyle(OrnaStyle.purple)
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            if let fraction = book.readFraction {
                ProgressView(value: min(1, fraction)).tint(OrnaStyle.purple)
            }
        }
        .font(.footnote.monospacedDigit())
        .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : wide ? 240 : 178, alignment: .leading)
    }

    // Use the same illustration as the Web reading home. Only the button's
    // visible rounded rectangle participates in hit testing, never the artwork.
    private var landscape: some View {
        let mist = dark ? Color(red: 0.18, green: 0.14, blue: 0.25) : OrnaStyle.lavender
        return Color.clear
            .overlay {
                Image("Landscape").resizable().scaledToFill().saturation(0.8)
            }
            .overlay {
                LinearGradient(stops: [
                    .init(color: mist.opacity(0.99), location: 0),
                    .init(color: mist.opacity(0.91), location: wide ? 0.26 : 0.42),
                    .init(color: mist.opacity(0.70), location: wide ? 0.51 : 0.69),
                    .init(color: mist.opacity(typeSize.isAccessibilitySize ? 0.72 : dark ? 0.16 : 0), location: wide ? 0.72 : 0.94)
                ], startPoint: .leading, endPoint: .trailing)
            }
    }
}
