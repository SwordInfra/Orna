#if SHARE_EXTENSION || (DEBUG && targetEnvironment(simulator))
import SwiftUI
import UIKit

struct ShareShelfView: View {
    let email: String
    let fileBytes: Int?
    let url: URL
    let shelves: [ShareShelf]
    let existing: Bool
    let originalID: String?
    @Binding var title: String
    @Binding var selection: ShareSelection
    let saving: Bool
    let transferring: Bool
    let error: String?
    let cancel: () -> Void
    let submit: () -> Void

    private enum Page { case main, all, create }
    @State private var page = Page.main
    @State private var returnPage = Page.main
    @State private var query = ""
    @State private var newName = ""
    @State private var editing = false
    @State private var draft = ""
    @State private var showAddress = false
    @FocusState private var naming: Bool
    @Environment(\.colorScheme) private var scheme

    // A draft shelf exists only in this selection until the share request succeeds.
    private var choices: [ShareShelf] {
        guard let name = selection.name else { return shelves }
        return shelves + [ShareShelf(id: selection.id, name: name, count: 0)]
    }

    private var alreadySaved: Bool { existing && selection.id == originalID }
    private var cleanName: String { newName.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var duplicate: Bool {
        shelves.contains { $0.name.trimmingCharacters(in: .whitespacesAndNewlines)
            .caseInsensitiveCompare(cleanName) == .orderedSame }
    }
    private var invalid: Bool { cleanName.isEmpty || cleanName.utf16.count > 40 || cleanName.rangeOfCharacter(from: .controlCharacters) != nil || duplicate }

    var body: some View {
        GeometryReader { geo in
            let compact = geo.size.width <= 360
            VStack(spacing: 0) {
                Capsule().fill(Palette.ring.opacity(0.73)).frame(width: 35, height: 5)
                    .padding(.top, 9).accessibilityHidden(true)
                switch page {
                case .main:
                    mainPage(compact: compact)
                case .all:
                    subheader("全部书架")
                    allShelves
                case .create:
                    subheader("新建书架")
                    createShelf
                }
            }
            .padding(.horizontal, compact ? 15 : 21)
            .frame(maxWidth: 540)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
        .font(.system(size: 15))
        .foregroundStyle(Palette.ink)
        .tint(Palette.purple)
        .buttonStyle(.plain)
        .background(Palette.paper.ignoresSafeArea())
    }

    private func mainPage(compact: Bool) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 9) {
                if let icon = Art.icon {
                    Image(uiImage: icon).resizable().frame(width: 27, height: 27)
                        .clipShape(RoundedRectangle(cornerRadius: 7)).accessibilityHidden(true)
                }
                Text("Orna").font(.system(size: 20, weight: .bold)).tracking(-0.75).fixedSize()
                Rectangle().fill(Palette.line).frame(width: 1, height: 15).padding(.horizontal, 3)
                Text(email).font(.system(size: 12)).lineLimit(1).foregroundStyle(Palette.muted)
                    .frame(maxWidth: compact ? 128 : 175, alignment: .leading)
                Spacer(minLength: 0)
                Button(action: cancel) {
                    Image(systemName: transferring ? "stop.fill" : "xmark")
                        .font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.dim)
                        .frame(width: 30, height: 30).background(Palette.soft, in: Circle())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .padding(.trailing, -6)
                .disabled(saving && !transferring)
                .accessibilityLabel(transferring ? "停止" : "取消分享")
                .accessibilityIdentifier("share.cancel")
            }
            .frame(height: compact ? 57 : 64)

            ScrollView {
                VStack(spacing: 0) {
                    hero(compact: compact)
                    if showAddress && fileBytes == nil {
                        Text(url.absoluteString)
                            .textSelection(.enabled).font(.system(size: 13)).lineSpacing(4)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 14).padding(.vertical, 12)
                            .background(Palette.soft, in: RoundedRectangle(cornerRadius: 12))
                            .padding(.top, 11).accessibilityIdentifier("share.address")
                    }
                    HStack {
                        Text("分类书架").font(.system(size: 16, weight: .semibold))
                        Spacer()
                        newButton
                    }
                    .padding(.top, 8).frame(height: compact ? 51 : 57)
                    shortlist(compact: compact)
                    Button {
                        commitTitle()
                        query = ""
                        page = .all
                    } label: {
                        HStack(spacing: 4) {
                            Text("查看全部 \(choices.count) 个书架")
                            Image(systemName: "chevron.right").font(.system(size: 10))
                        }
                        .font(.system(size: 13)).foregroundStyle(Palette.dim)
                        .frame(maxWidth: .infinity, minHeight: compact ? 44 : 49).contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("share.all")
                }
                .disabled(saving)
            }
            .scrollDismissesKeyboard(.interactively)
            .scrollIndicators(.hidden)
            .scrollBounceBehavior(.basedOnSize)
            if let error {
                Text(error).foregroundStyle(Palette.error).font(.system(size: 13))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 4).accessibilityIdentifier("share.error")
            }
            action.padding(.top, 10).padding(.bottom, 22)
        }
    }

    private var action: some View {
        let label = alreadySaved ? "已添加到书架" : existing ? "移动到所选分类" : "添加到书架"
        let symbol = alreadySaved ? "checkmark" : existing ? "folder" : "bookmark"
        return Button {
            commitTitle()
            submit()
        } label: {
            HStack(spacing: 8) {
                if saving {
                    ProgressView().tint(Palette.onPurple)
                    Text(existing ? "正在移动…" : "正在添加…")
                } else {
                    Image(systemName: symbol)
                        .overlay {
                            if !existing {
                                Image(systemName: "plus").font(.system(size: 8, weight: .bold)).offset(y: -1)
                            }
                        }
                    Text(label)
                }
            }
            .font(.system(size: 16.5, weight: .semibold))
            .foregroundStyle(alreadySaved ? Palette.purple : Palette.onPurple)
            .frame(maxWidth: .infinity, minHeight: 51)
            .background {
                RoundedRectangle(cornerRadius: 15)
                    .fill(alreadySaved ? AnyShapeStyle(Palette.tint) : AnyShapeStyle(Palette.gradient))
                    .shadow(color: Color.purple.opacity(alreadySaved ? 0 : 0.15), radius: 4, y: 3)
            }
            .opacity(saving ? 0.55 : 1)
        }
        .accessibilityIdentifier("share.submit")
        .disabled(saving || alreadySaved)
    }

    private func hero(compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 5) {
                if let bytes = fileBytes {
                    Image(systemName: "doc.text")
                    Text("本地 PDF  ·  " + ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
                } else {
                    Image(systemName: "link")
                    Text("链接")
                }
            }
            .font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Palette.purple)
            .frame(minHeight: 21).padding(.bottom, 4)
            titleView(compact: compact).frame(minHeight: 46)
            Group {
                if fileBytes != nil {
                    HStack(spacing: 5) {
                        Image(systemName: existing ? "checkmark.icloud" : "icloud.and.arrow.up")
                        Text(existing ? "已在书架中" : "将上传至 Orna Cloud")
                    }
                } else {
                    Button {
                        commitTitle()
                        showAddress.toggle()
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "globe")
                            Text(url.host ?? "链接").lineLimit(1)
                            Image(systemName: showAddress ? "chevron.down" : "chevron.right")
                                .font(.system(size: 10))
                        }
                        .frame(minHeight: 25)
                        .contentShape(Rectangle().inset(by: -5))
                    }
                    .accessibilityValue(showAddress ? "已展开" : "已折叠")
                    .accessibilityIdentifier("share.source")
                }
            }
            .font(.system(size: 12.5)).foregroundStyle(Palette.dim).frame(minHeight: 25)
        }
        .padding(.horizontal, compact ? 15 : 18).padding(.vertical, compact ? 11 : 14)
        .frame(maxWidth: .infinity, minHeight: compact ? 120 : 139, alignment: .leading)
        .background {
            if let landscape = Art.landscape {
                Image(uiImage: landscape).resizable().scaledToFill().accessibilityHidden(true)
            }
            Palette.fade(dark: scheme == .dark)
        }
        .clipShape(RoundedRectangle(cornerRadius: 18))
    }

    @ViewBuilder private func titleView(compact: Bool) -> some View {
        if editing {
            HStack(spacing: 6) {
                TitleField(text: $draft, commit: commitTitle)
                    .frame(maxWidth: .infinity).frame(height: 37)
                    .padding(.horizontal, 9)
                    .background(Palette.paper, in: RoundedRectangle(cornerRadius: 9))
                    .overlay(RoundedRectangle(cornerRadius: 9).stroke(Palette.purple, lineWidth: 1.5))
                Button(action: commitTitle) {
                    Image(systemName: "checkmark").font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Palette.onPurple).frame(width: 31, height: 31)
                        .background(Palette.purple, in: Circle()).contentShape(Rectangle().inset(by: -6))
                }
                .accessibilityLabel("确定标题").accessibilityIdentifier("share.commitTitle")
            }
        } else {
            let long = title.count > 10
            let text = Text(title)
                .font(long ? .system(size: 18, weight: .semibold) : .custom("SongtiSC-Bold", size: compact ? 23 : 26))
                .tracking(long ? 0.1 : 1.1).lineLimit(2).multilineTextAlignment(.leading)
                .frame(maxWidth: compact ? 215 : 245, alignment: .leading)
            if existing {
                text.accessibilityIdentifier("share.currentTitle")
            } else {
                Button {
                    draft = title
                    editing = true
                } label: {
                    HStack(spacing: 9) {
                        text
                        Image(systemName: "pencil").font(.system(size: 15)).foregroundStyle(Palette.purple)
                            .frame(width: 25, height: 25)
                            .background(Palette.paper.opacity(0.78), in: RoundedRectangle(cornerRadius: 8))
                    }
                    .fixedSize(horizontal: true, vertical: false)
                    .frame(minHeight: 46).contentShape(Rectangle())
                }
                .accessibilityLabel("修改标题").accessibilityValue(title)
                .accessibilityIdentifier("share.editTitle")
            }
        }
    }

    private func commitTitle() {
        guard editing else { return }
        let value = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !value.isEmpty { title = String(value.prefix(180)) }
        editing = false
    }

    private func subheader(_ caption: String) -> some View {
        HStack {
            Button {
                naming = false
                page = page == .create ? returnPage : .main
            } label: {
                Image(systemName: "chevron.left").font(.system(size: 17, weight: .medium))
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .padding(.leading, -12).accessibilityLabel("返回").accessibilityIdentifier("share.back")
            Spacer()
            if page == .create {
                Button("确定", action: confirmNew)
                    .font(.system(size: 14, weight: .medium)).frame(minHeight: 44)
                    .disabled(invalid).opacity(invalid ? 0.45 : 1)
                    .accessibilityIdentifier("share.confirmNew")
            } else {
                newButton
            }
        }
        .foregroundStyle(Palette.purple)
        .frame(height: 60)
        .overlay(Text(caption).font(.system(size: 17, weight: .semibold)))
    }

    private var newButton: some View {
        Button {
            commitTitle()
            returnPage = page
            newName = page == .all ? query.trimmingCharacters(in: .whitespacesAndNewlines) : ""
            page = .create
        } label: {
            HStack(spacing: 3) {
                Image(systemName: "plus").font(.system(size: 12))
                Text("新建")
            }
            .font(.system(size: 14, weight: .medium)).foregroundStyle(Palette.purple)
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityIdentifier("share.new")
    }

    private var createShelf: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    TextField("输入书架名称", text: $newName)
                        .font(.system(size: 17)).focused($naming)
                        .submitLabel(.done).onSubmit(confirmNew)
                        .onChange(of: newName) { _, value in
                            if value.utf16.count > 40 {
                                var clipped = String(value.prefix(40))
                                while clipped.utf16.count > 40 { clipped.removeLast() }
                                newName = clipped
                            }
                        }
                        .accessibilityIdentifier("share.shelfName")
                    Text("\(newName.utf16.count) / 40").font(.system(size: 12)).foregroundStyle(Palette.muted)
                }
                .padding(.horizontal, 14).frame(height: 54)
                .background(Palette.soft, in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14)
                    .strokeBorder(naming ? Palette.purple : .clear, lineWidth: 1.4))
                .padding(.top, 17)
                Text(duplicate ? "这个书架名称已存在" : "")
                    .foregroundStyle(Palette.error).frame(minHeight: 20)
                    .padding(.top, 9).padding(.bottom, 8).padding(.leading, 4)
                Text("确认\(existing ? "移动" : "添加")「\(title)」时，将同时创建书架。")
                    .lineSpacing(6).foregroundStyle(Palette.muted).padding(.horizontal, 3)
            }
            .font(.system(size: 13))
        }
        .onAppear { naming = true }
    }

    private func confirmNew() {
        guard !invalid else { return }
        selection = ShareSelection(id: UUID().uuidString.lowercased(), name: cleanName)
        naming = false
        query = ""
        page = .main
    }

    private var allShelves: some View {
        let options = choices
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = options.indices.filter { term.isEmpty || options[$0].name.localizedCaseInsensitiveContains(term) }
        return VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(Palette.muted)
                TextField("搜索书架", text: $query).submitLabel(.search)
                    .accessibilityIdentifier("share.search")
                    .onChange(of: query) { _, value in
                        if value.count > 40 { query = String(value.prefix(40)) }
                    }
            }
            .padding(.horizontal, 11).frame(height: 41)
            .background(Palette.soft, in: RoundedRectangle(cornerRadius: 12))
            .padding(.top, 4).padding(.bottom, 11)
            ScrollViewReader { proxy in
                ScrollView {
                    if matches.isEmpty {
                        VStack(spacing: 12) {
                            Text("没有找到书架").foregroundStyle(Palette.muted)
                            Button {
                                returnPage = .all
                                newName = term
                                page = .create
                            } label: {
                                Label("新建书架", systemImage: "plus")
                                    .foregroundStyle(Palette.purple).frame(minHeight: 44)
                            }
                            .accessibilityIdentifier("share.emptyNew")
                        }
                        .font(.system(size: 14)).padding(.top, 40)
                    } else {
                        LazyVStack(spacing: 0) {
                            rows(options, indices: matches, height: 57)
                        }
                        .padding(.bottom, 16)
                    }
                }
                .scrollDismissesKeyboard(.interactively)
                .onAppear {
                    if let selected = matches.first(where: { options[$0].id == selection.id }) {
                        proxy.scrollTo(selected, anchor: .center)
                    }
                }
            }
        }
    }

    private func shortlist(compact: Bool) -> some View {
        let options = choices
        var indices = Array(options.indices.prefix(3))
        if let selected = options.firstIndex(where: { $0.id == selection.id }), selected >= 3 {
            indices = [selected, 0, 1]
        }
        return rows(options, indices: indices, height: compact ? 54 : 59)
    }

    private func rows(_ options: [ShareShelf], indices: [Int], height: CGFloat) -> some View {
        ForEach(indices.indices, id: \.self) { position in
            let index = indices[position]
            let shelf = options[index]
            let selected = shelf.id == selection.id
            let pending = selected && selection.name != nil
            let separator = position > 0 && !selected && options[indices[position - 1]].id != selection.id
            Button {
                commitTitle()
                if !pending { selection = ShareSelection(id: shelf.id, name: nil) }
                query = ""
                page = .main
            } label: {
                HStack(spacing: 12) {
                    StackArt(index: pending ? nil : index)
                    Text(shelf.name).font(.system(size: 15, weight: selected ? .semibold : .medium))
                        .foregroundStyle(selected ? Palette.purple : Palette.ink).lineLimit(1)
                    Text(pending ? "新建" : "\(shelf.count) 本").font(.system(size: 12))
                        .foregroundStyle(Palette.muted).fixedSize().padding(.leading, -5)
                    Spacer(minLength: 0)
                    ZStack {
                        if selected {
                            Circle().fill(Palette.purple)
                            Image(systemName: "checkmark").font(.system(size: 11, weight: .bold))
                                .foregroundStyle(Palette.onPurple)
                        } else {
                            Circle().strokeBorder(Palette.ring, lineWidth: 1)
                        }
                    }
                    .frame(width: 20, height: 20)
                }
                .padding(.horizontal, 11).frame(height: height)
                .background(selected ? Palette.tint : .clear, in: RoundedRectangle(cornerRadius: 14))
                .overlay(alignment: .top) {
                    if separator {
                        Rectangle().fill(Palette.line).frame(height: 1).padding(.leading, 65).padding(.trailing, 10)
                    }
                }
                .contentShape(Rectangle())
            }
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityIdentifier("share.shelf." + (pending ? "pending" : shelf.id ?? "none"))
            .id(index)
        }
    }
}

// Select the entire original title on presentation, so typing immediately replaces it.
private struct TitleField: UIViewRepresentable {
    @Binding var text: String
    let commit: () -> Void

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.font = .systemFont(ofSize: 16)
        field.text = text
        field.returnKeyType = .done
        field.delegate = context.coordinator
        field.accessibilityLabel = "标题"
        field.accessibilityIdentifier = "share.title"
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        DispatchQueue.main.async {
            field.becomeFirstResponder()
            field.selectAll(nil)
        }
        return field
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func updateUIView(_ field: UITextField, context: Context) { context.coordinator.parent = self }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: TitleField
        init(_ parent: TitleField) { self.parent = parent }

        @objc func changed(_ field: UITextField) {
            guard field.markedTextRange == nil else { return }
            let value = field.text ?? ""
            parent.text = String(value.prefix(180))
            if value.count > 180 { field.text = parent.text }
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            textField.resignFirstResponder()
            return true
        }

        func textFieldDidEndEditing(_ textField: UITextField) { parent.commit() }
    }
}

private enum Art {
    static func image(_ filename: String) -> UIImage? {
        let bundle = Bundle.main
        if let root = bundle.resourceURL,
           let image = UIImage(contentsOfFile: root.appendingPathComponent(filename).path) {
            return image
        }
        #if DEBUG && targetEnvironment(simulator)
        if let plugins = bundle.builtInPlugInsURL {
            let root = plugins.appendingPathComponent("OrnaShare.appex")
            return UIImage(contentsOfFile: root.appendingPathComponent(filename).path)
        }
        #endif
        return nil
    }

    static let icon = image("icon-128.png")
    static let landscape = image("activity-landscape.webp")
    static let covers: [UIImage] = {
        guard let source = image("activity-covers.webp")?.cgImage else { return [] }
        let w = source.width / 3, h = source.height / 2
        return (0..<6).compactMap { i in
            let rect = CGRect(x: i % 3 * w, y: i / 3 * h, width: w, height: h)
            guard let cover = source.cropping(to: rect) else { return nil }
            return UIImage(cgImage: cover)
        }
    }()
}

private struct StackArt: View {
    let index: Int?
    private static let order = [2, 1, 5, 4, 0, 3]

    var body: some View {
        ZStack {
            if let index, Art.covers.count == 6 {
                let base = Self.order[index % 6]
                ForEach(0..<3, id: \.self) { i in
                    let cover = (base + [3, 1, 0][i]) % 6
                    Image(uiImage: Art.covers[cover]).resizable()
                        .frame(width: 23, height: 34)
                        .overlay(alignment: .leading) {
                            LinearGradient(colors: [.black.opacity(0.07), .clear, .black.opacity(0.07), .clear],
                                           startPoint: .leading, endPoint: .trailing).frame(width: 4)
                        }
                        .clipShape(RoundedRectangle(cornerRadius: 2.5))
                        .overlay(RoundedRectangle(cornerRadius: 2.5).stroke(.white.opacity(0.37), lineWidth: 0.5))
                        .shadow(color: .black.opacity(0.24), radius: 1.5, y: 1)
                        .rotationEffect(.degrees([11.0, 0, -10][i]), anchor: UnitPoint(x: 0.5, y: 0.88))
                        .offset(x: CGFloat(1 - i) * 6.5, y: i == 1 ? -0.8 : 0)
                }
            } else {
                Image(systemName: "folder").font(.system(size: 24, weight: .light))
                    .foregroundStyle(Palette.purple)
            }
        }
        .frame(width: 43, height: 41)
        .accessibilityHidden(true)
    }
}

private enum Palette {
    private static func color(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let rgb = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                           blue: CGFloat(rgb & 255) / 255, alpha: 1)
        })
    }
    static let paper = color(0xffffff, 0x211e29)
    static let ink = color(0x211e2d, 0xf8f6fc)
    static let dim = color(0x635e72, 0xd2cbdc)
    static let muted = color(0x878295, 0xa7a0b7)
    static let soft = color(0xf5f4f8, 0x312e3b)
    static let line = color(0x2f1f49, 0xffffff).opacity(0.085)
    static let purple = color(0x7043c0, 0xc4abfa)
    static let onPurple = color(0xffffff, 0x25143f)
    static let tint = color(0xf3effc, 0x3a2f51)
    static let ring = color(0xd3cfdd, 0x585365)
    static let error = color(0xc03f64, 0xff93af)
    static let gradient = LinearGradient(stops: [
        .init(color: color(0x8055cf, 0xd4bfff), location: 0),
        .init(color: color(0x6f44be, 0xc5aafa), location: 0.58),
        .init(color: color(0x6940b6, 0xba9af7), location: 1)
    ], startPoint: .topLeading, endPoint: .bottomTrailing)

    static func fade(dark: Bool) -> LinearGradient {
        LinearGradient(stops: [
            .init(color: color(0xf6f0ff, 0x30243f).opacity(0.98), location: 0),
            .init(color: color(0xf4edff, 0x372a47).opacity(dark ? 0.92 : 0.91), location: dark ? 0.28 : 0.27),
            .init(color: color(0xf4efff, 0x302442).opacity(dark ? 0.57 : 0.53), location: dark ? 0.56 : 0.53),
            .init(color: color(0xf5efff, 0x160e2b).opacity(dark ? 0.165 : 0), location: dark ? 0.89 : 0.85)
        ], startPoint: .leading, endPoint: .trailing)
    }
}
#endif
