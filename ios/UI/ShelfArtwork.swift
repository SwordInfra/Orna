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
        guard let page, page > 0 else {
            if let pageCount, pageCount > 0 { return "共 \(pageCount) 页" }
            return recentReadingAt == nil ? "尚未阅读" : "暂无页码"
        }
        if let pageCount, pageCount >= page { return "第 \(page) / \(pageCount) 页" }
        return "第 \(page) 页"
    }

    var readAction: String {
        if isWeb { return "在系统浏览器中打开" }
        return recentReadingAt != nil || (page ?? 0) > 0 ? "继续阅读" : "开始阅读"
    }

    var shelfDescription: String {
        [title, shelfCredit, isWeb ? nil : readingStatus.label, pageDescription]
            .compactMap { $0 }.joined(separator: "，")
    }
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
        .aspectRatio(0.708, contentMode: .fit)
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
            .aspectRatio(0.708, contentMode: .fit)
            .overlay {
                ShelfArtwork(model: model, book: book) { image in
                    if book.isWeb {
                        OrnaStyle.lavender.overlay {
                            Image(systemName: "link").font(.title3).foregroundStyle(OrnaStyle.purple)
                        }
                    } else if let image {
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
    let wide: Bool
    let compact: Bool
    let opening: Bool

    private let ink = Color(red: 0.16, green: 0.10, blue: 0.25)
    private let plum = Color(red: 0.42, green: 0.24, blue: 0.70)
    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: wide ? 23 : 18) }

    var body: some View {
        HStack(alignment: .bottom, spacing: 10) {
            VStack(alignment: .leading, spacing: wide ? 15 : 9) {
                if wide {
                    Text(book.shelfAuthor ?? book.shelfSource).font(.subheadline).lineLimit(1)
                } else {
                    Label("继续阅读", systemImage: "book").font(.caption.weight(.medium))
                }
                Text(book.title)
                    .font(.custom("SongtiSC-Bold", size: compact ? 22 : wide ? 38 : 31, relativeTo: .title2))
                    .lineLimit(2)
                    .minimumScaleFactor(0.82)
                metadata
                if wide {
                    HStack(spacing: 13) {
                        Text("继续阅读").font(.subheadline.bold())
                        arrow
                    }
                    .foregroundStyle(plum)
                    .padding(.horizontal, 19)
                    .frame(minHeight: 44)
                    .background(.white, in: Capsule())
                    .padding(.top, 12)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !wide {
                arrow.foregroundStyle(plum).frame(width: 45, height: 45).background(.white, in: Circle())
            }
        }
        .multilineTextAlignment(.leading)
        .foregroundStyle(.white)
        .padding(.horizontal, wide ? 32 : 20)
        .padding(.vertical, compact ? 14 : wide ? 28 : 19)
        .frame(minHeight: compact ? 140 : wide ? 290 : 202, alignment: .bottomLeading)
        .background { landscape.allowsHitTesting(false).accessibilityHidden(true) }
        .clipShape(shape)
        .contentShape(.interaction, shape)
        .shadow(color: .black.opacity(0.06), radius: 5, y: 3)
    }

    @ViewBuilder private var arrow: some View {
        if opening { ProgressView().tint(plum) }
        else { Image(systemName: "arrow.right").font(.headline) }
    }

    private var metadata: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 9) {
                if wide, let chapter = book.chapter, !chapter.isEmpty {
                    Text(chapter).lineLimit(1)
                    Text("·")
                }
                Text(book.pageDescription).layoutPriority(1)
                if !wide, let percent = book.percentageText {
                    Rectangle().fill(.white.opacity(0.6)).frame(width: 1, height: 11)
                    Text(percent).bold()
                }
            }
            if wide, let fraction = book.readFraction, let percent = book.percentageText {
                HStack(spacing: 10) {
                    ProgressView(value: fraction).tint(.white)
                    Text(percent).bold()
                }
                .frame(maxWidth: 240)
            }
        }
        .font(.footnote.monospacedDigit())
    }

    // The Web illustration lives entirely inside the visible button's hit region.
    private var landscape: some View {
        Color.clear
            .overlay { Image("Landscape").resizable().scaledToFill() }
            .overlay {
                LinearGradient(colors: [ink.opacity(0.84), ink.opacity(0.58), ink.opacity(0.06)],
                               startPoint: .bottomLeading, endPoint: wide ? .trailing : .top)
            }
    }
}
