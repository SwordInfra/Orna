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
                guard !book.sources.isEmpty, book.hasCover || model.previewVersions[book.id] != nil else { return }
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

@MainActor
struct ResumeCard: View {
    let model: MobileModel
    let book: Book
    let width: CGFloat
    let compact: Bool
    let opening: Bool

    private var wide: Bool { width > 700 }
    private var height: CGFloat {
        wide ? min(306, max(238, width * 0.23)) : min(266, max(194, width * 0.55))
    }

    var body: some View {
        if compact {
            HStack(spacing: 16) {
                BookJacket(model: model, book: book).frame(width: 62)
                VStack(alignment: .leading, spacing: 6) {
                    Text(book.readAction).font(.caption.bold()).foregroundStyle(OrnaStyle.purple)
                    Text(book.title).font(.headline).lineLimit(2).multilineTextAlignment(.leading)
                    Text(book.pageDescription).font(.caption.monospacedDigit()).foregroundStyle(OrnaStyle.muted)
                }
                Spacer(minLength: 0)
                if opening { ProgressView() }
                else { Image(systemName: "arrow.right").foregroundStyle(OrnaStyle.purple) }
            }
            .padding(16)
            .background(OrnaStyle.card, in: RoundedRectangle(cornerRadius: 20))
        } else {
            fullCard
        }
    }

    private var fullCard: some View {
        ShelfArtwork(model: model, book: book) { image in
            GeometryReader { proxy in
                let available = proxy.size.width
                ZStack {
                    background(cover: image, width: available)
                    HStack(alignment: .bottom, spacing: 12) {
                        VStack(alignment: .leading, spacing: wide ? 10 : 6) {
                            if wide {
                                Text(book.shelfAuthor.map { "\($0)　著" } ?? book.shelfSource)
                                    .font(.subheadline)
                                    .lineLimit(1)
                                    .foregroundStyle(.white.opacity(0.86))
                            } else {
                                HStack(spacing: 5) {
                                    Image(systemName: "book")
                                    Text(book.readAction)
                                }
                                .font(.caption)
                            }
                            title(hasImage: image != nil)
                            HStack(spacing: 10) {
                                Text(book.chapter ?? book.pageDescription)
                                    .lineLimit(1)
                                    .layoutPriority(-1)
                                if let percent = book.percentageText {
                                    Rectangle().fill(.white.opacity(0.5)).frame(width: 1, height: 12)
                                    Text(percent)
                                }
                            }
                            .monospacedDigit()
                            .font(wide ? .subheadline : .caption)
                            .foregroundStyle(.white.opacity(0.9))
                            if wide { arrow.padding(.top, 14) }
                        }
                        .frame(maxWidth: wide ? available * 0.55 : .infinity, alignment: .leading)
                        if !wide { arrow }
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, wide ? width * 0.042 : available * 0.06)
                    .padding(.bottom, wide ? 0 : 23)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: wide ? .leading : .bottomLeading)
                }
                .frame(width: available, height: height)
            }
        }
        .frame(height: height)
        .clipShape(RoundedRectangle(cornerRadius: wide ? 23 : 20))
        .shadow(color: .black.opacity(0.09), radius: 6, y: 5)
    }

    private func title(hasImage: Bool) -> some View {
        let size = wide ? min(48, max(34, width * 0.0345)) : min(35, max(26, width * 0.075))
        let typeSize = wide ? min(40, width * 0.03) : min(26, width * 0.0545)
        return Text(book.title)
            .font(hasImage ? .custom("SongtiSC-Bold", fixedSize: size) : .system(size: typeSize, weight: .bold))
            .tracking(hasImage ? 1 : 0)
            .lineLimit(2)
            .minimumScaleFactor(0.8)
            .multilineTextAlignment(.leading)
            .shadow(color: .black.opacity(0.24), radius: 5, y: 1)
    }

    private var arrow: some View {
        HStack(spacing: 12) {
            if wide { Text(book.readAction).font(.subheadline.bold()) }
            if opening {
                ProgressView().tint(.purple)
            } else {
                Image(systemName: "arrow.right")
                    .font(.system(size: wide ? 16 : 20))
            }
        }
        .padding(.horizontal, wide ? 20 : 0)
        .frame(minWidth: 44, minHeight: 44)
        .foregroundStyle(Color(red: 0.19, green: 0.13, blue: 0.28))
        .background(.white.opacity(0.96), in: Capsule())
    }

    private func background(cover: UIImage?, width: CGFloat) -> some View {
        let shade = Color(red: 0.14, green: 0.08, blue: 0.21)
        return LinearGradient(
            colors: [shade, Color(red: 0.35, green: 0.25, blue: 0.52), Color(red: 0.72, green: 0.6, blue: 0.87)],
            startPoint: .topLeading, endPoint: .bottomTrailing
        )
        .overlay(alignment: .trailing) {
            if let cover {
                Image(uiImage: cover)
                    .resizable()
                    .scaledToFill()
                    .frame(width: wide ? width * 0.68 : width, height: height)
                    .clipped()
                    .mask {
                        if wide {
                            LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.36)],
                                           startPoint: .leading, endPoint: .trailing)
                        } else {
                            Color.black
                        }
                    }
            } else {
                DocumentJacket(book: book)
                    .frame(width: width * (wide ? 0.2 : 0.36))
                    .rotationEffect(.degrees(9))
                    .shadow(color: .black.opacity(0.22), radius: 16, x: -6)
                    .offset(x: -width * (wide ? 0.13 : 0.06), y: height * 0.07)
            }
        }
        .overlay {
            if wide {
                LinearGradient(colors: [shade.opacity(0.78), shade.opacity(0.55), .clear],
                               startPoint: .leading, endPoint: .trailing)
            } else {
                LinearGradient(stops: [
                    .init(color: shade.opacity(0.95), location: 0),
                    .init(color: shade.opacity(0.69), location: 0.37),
                    .init(color: .clear, location: 0.85)
                ], startPoint: .bottom, endPoint: .top)
            }
        }
    }
}
