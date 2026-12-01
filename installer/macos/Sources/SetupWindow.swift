import AppKit
import Foundation

/// The manual guide uses the existing purple palette in both appearances.
private enum DragGuideStyle {
    static let purple = NSColor(srgbRed: 117/255.0, green: 65/255.0, blue: 187/255.0, alpha: 1)
    static let ink = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(srgbRed: 203/255.0, green: 173/255.0, blue: 243/255.0, alpha: 1)
            : NSColor(srgbRed: 86/255.0, green: 49/255.0, blue: 143/255.0, alpha: 1)
    }
    static func dashed(_ path: NSBezierPath, color: NSColor = ink) {
        path.setLineDash([5, 4], count: 2, phase: 0)
        path.lineWidth = 1.5
        color.setStroke()
        path.stroke()
    }
    static func text(_ title: String, in rect: NSRect, size: CGFloat, weight: NSFont.Weight = .regular,
                     color: NSColor = .labelColor, center: Bool = true) {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = center ? .center : .left
        (title as NSString).draw(in: rect, withAttributes: [
            .font: NSFont.systemFont(ofSize: size, weight: weight),
            .foregroundColor: color, .paragraphStyle: paragraph
        ])
    }
}

/// The left-hand card is the actual dragging source, not just an illustration.
/// Keep its NSURL payload so Chrome and Edge load the managed on-disk folder.
final class ExtensionDragView: NSView, NSDraggingSource {
    let folder: URL
    private let onDragging: (Bool) -> Void
    private var dragging = false
    override var isFlipped: Bool { true }

    init(folder: URL, onDragging: @escaping (Bool) -> Void = { _ in }) {
        self.folder = folder
        self.onDragging = onDragging
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityLabel("Drag Orna extension folder into the browser Extensions page.")
        toolTip = "Drag this folder to the browser: " + folder.path
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .openHand)
    }
    override func draw(_ dirtyRect: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 10, yRadius: 10)
        NSColor.controlBackgroundColor.setFill()
        shape.fill()
        DragGuideStyle.dashed(shape)
        let folderBack = NSBezierPath()
        folderBack.move(to: NSPoint(x: 25, y: 28))
        folderBack.line(to: NSPoint(x: 46, y: 28))
        folderBack.line(to: NSPoint(x: 54, y: 36))
        folderBack.line(to: NSPoint(x: 86, y: 36))
        folderBack.line(to: NSPoint(x: 86, y: 71))
        folderBack.line(to: NSPoint(x: 25, y: 71))
        folderBack.close()
        NSColor(srgbRed: 169/255.0, green: 125/255.0, blue: 224/255.0, alpha: 1).setFill()
        folderBack.fill()
        DragGuideStyle.purple.setFill()
        NSBezierPath(roundedRect: NSRect(x: 25, y: 40, width: 61, height: 35), xRadius: 5, yRadius: 5).fill()
        NSColor(srgbRed: 226/255.0, green: 201/255.0, blue: 252/255.0, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: 44, y: 49, width: 23, height: 16), xRadius: 3, yRadius: 3).fill()
        DragGuideStyle.text("Orna", in: NSRect(x: 4, y: 82, width: bounds.width-8, height: 17), size: 13, weight: .semibold, color: DragGuideStyle.ink)
        DragGuideStyle.text("Drag this folder", in: NSRect(x: 3, y: 100, width: bounds.width-6, height: 15), size: 10, color: .secondaryLabelColor)
    }
    override func mouseDown(with event: NSEvent) { }
    override func mouseDragged(with event: NSEvent) {
        guard !dragging else { return }
        dragging = true
        onDragging(true)
        let item = NSDraggingItem(pasteboardWriter: folder as NSURL)
        let point = convert(event.locationInWindow, from: nil)
        item.setDraggingFrame(NSRect(x: point.x - 24, y: point.y - 24, width: 48, height: 48),
                              contents: NSWorkspace.shared.icon(forFile: folder.path))
        beginDraggingSession(with: [item], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        return .copy
    }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        dragging = false
        onDragging(false)
    }
}

/// A schematic of the real browser page. It deliberately is not a drop target:
/// dragging into the actual Chrome/Edge window is the installation operation.
final class ExtensionDropIllustration: NSView {
    let browser: InstallerBrowser
    override var isFlipped: Bool { true }
    init(browser: InstallerBrowser) {
        self.browser = browser
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityLabel("Illustration: drop the folder in " + browser.name + " Extensions, not in this installer.")
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
    override func draw(_ dirtyRect: NSRect) {
        let browserRect = NSRect(x: 39, y: 5, width: bounds.width-40, height: bounds.height-10)
        let shape = NSBezierPath(roundedRect: browserRect, xRadius: 8, yRadius: 8)
        NSColor.controlBackgroundColor.setFill(); shape.fill()
        NSColor.separatorColor.setStroke(); shape.stroke()
        let separator = NSBezierPath()
        separator.move(to: NSPoint(x: 39, y: 28))
        separator.line(to: NSPoint(x: bounds.width-1, y: 28))
        separator.stroke()
        for (i, color) in [NSColor.systemRed, .systemYellow, .systemGreen].enumerated() {
            color.withAlphaComponent(0.65).setFill()
            NSBezierPath(ovalIn: NSRect(x: 48 + CGFloat(i)*9, y: 14, width: 5, height: 5)).fill()
        }
        DragGuideStyle.text(browser.extensionsURL.absoluteString, in: NSRect(x: 77, y: 10, width: bounds.width-80, height: 15), size: 9, color: .secondaryLabelColor)
        DragGuideStyle.text("Extensions", in: NSRect(x: 50, y: 35, width: bounds.width-57, height: 18), size: 12, weight: .semibold, center: false)
        let target = NSRect(x: 50, y: 58, width: bounds.width-62, height: bounds.height-77)
        let drop = NSBezierPath(roundedRect: target, xRadius: 6, yRadius: 6)
        DragGuideStyle.purple.withAlphaComponent(0.08).setFill(); drop.fill()
        DragGuideStyle.dashed(drop)
        let upload = NSBezierPath()
        upload.move(to: NSPoint(x: target.midX, y: target.minY+12))
        upload.line(to: NSPoint(x: target.midX, y: target.minY+25))
        upload.move(to: NSPoint(x: target.midX-6, y: target.minY+18))
        upload.line(to: NSPoint(x: target.midX, y: target.minY+12))
        upload.line(to: NSPoint(x: target.midX+6, y: target.minY+18))
        DragGuideStyle.ink.setStroke(); upload.lineWidth = 1.6; upload.stroke()
        DragGuideStyle.text("Drop here", in: NSRect(x: target.minX, y: target.minY+29, width: target.width, height: 16), size: 11, weight: .semibold, color: DragGuideStyle.ink)
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: 3, y: 68))
        arrow.curve(to: NSPoint(x: 60, y: 85), controlPoint1: NSPoint(x: 25, y: 68), controlPoint2: NSPoint(x: 32, y: 85))
        DragGuideStyle.dashed(arrow)
        let tip = NSBezierPath()
        tip.move(to: NSPoint(x: 50, y: 78)); tip.line(to: NSPoint(x: 60, y: 85)); tip.line(to: NSPoint(x: 50, y: 92))
        DragGuideStyle.ink.setStroke(); tip.lineWidth = 2; tip.lineCapStyle = .round; tip.stroke()
    }
}

private final class SetupContent: NSView {
    override var isFlipped: Bool { true }
}

/// One wizard, with independently observed state for each browser.
/// The only way to finish successfully is actual registration + version ACK.
final class SetupWindow: NSObject, NSWindowDelegate {
    let window: NSPanel
    let folder: URL
    private let onDone: () -> Void
    private let onLater: () -> Void
    private let onDismiss: () -> Void
    private let available: [InstallerBrowser]
    private let inspect: (InstallerBrowser) -> BrowserSetupState.Status
    private var selected: Set<InstallerBrowser>
    private var expanded: InstallerBrowser?
    private var statuses: [InstallerBrowser: BrowserSetupState.Status] = [:]
    private var timer: Timer?
    private var primary: OrnaActionButton?
    private var drag: ExtensionDragView?
    private var setupContent: SetupContent?
    private var scrollView: NSScrollView?
    private var fallbackExpanded = false
    private var activeDragKey: String?
    private var autoOpenedDragKey: String?
    private var isDraggingFolder = false
    private let openBrowser: ((InstallerBrowser) -> Void)?
    private var closing = false
    private let purple = NSColor(srgbRed: 117/255.0, green: 65/255.0, blue: 187/255.0, alpha: 1)

    init(version: String, folder: URL, preferred: InstallerBrowser? = nil,
         available: [InstallerBrowser]? = nil,
         inspect: ((InstallerBrowser) -> BrowserSetupState.Status)? = nil,
         openBrowser: ((InstallerBrowser) -> Void)? = nil,
         onDone: @escaping () -> Void = {}, onLater: (() -> Void)? = nil,
         onDismiss: @escaping () -> Void = {}) {
        self.folder = folder
        self.openBrowser = openBrowser
        self.onDone = onDone
        self.onLater = onLater ?? onDone
        self.onDismiss = onDismiss
        let browsers = available ?? InstallerBrowser.allCases.filter { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0.bundleID) != nil }
        self.available = browsers
        self.selected = preferred.map { browsers.contains($0) ? Set([$0]) : Set(browsers) } ?? Set(browsers)
        self.expanded = preferred ?? browsers.first
        self.inspect = inspect ?? { browser in
            BrowserSetupState.inspect(browser, folder: folder, running: NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == browser.bundleID })
        }
        window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 440, height: 500),
                         styleMask: [.titled, .closable, .utilityWindow], backing: .buffered, defer: false)
        super.init()
        window.title = "Orna Installer"
        window.delegate = self
        window.isFloatingPanel = true
        window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        refresh(force: true)
        window.center()
        timer = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in self?.refresh() }
    }
    deinit { timer?.invalidate() }

    private var allSelectedReady: Bool { BrowserSetupState.allSelectedReady(selected, statuses) }
    func present() {
        window.makeKeyAndOrderFront(nil)
        autoOpenDragStep()
    }

    private func refresh(force: Bool = false) {
        // Do not replace the active drag source while AppKit owns its session.
        guard !isDraggingFolder else { return }
        let next = Dictionary(uniqueKeysWithValues: available.map { ($0, inspect($0)) })
        guard force || next != statuses else { return }
        let previous = statuses
        statuses = next
        if let active = expanded, statuses[active]?.verified == true, previous[active]?.verified != true,
           let pending = available.first(where: { selected.contains($0) && statuses[$0]?.verified != true }) {
            expanded = pending
        }
        let key = dragStepKey
        if key != activeDragKey {
            activeDragKey = key
            autoOpenedDragKey = nil
            fallbackExpanded = false
        }
        render()
        autoOpenDragStep()
    }

    private var dragStepKey: String? {
        guard let browser = expanded, selected.contains(browser),
              let status = statuses[browser], status.stage == 1 else { return nil }
        return browser.bundleID + ":" + status.profile
    }

    private func autoOpenDragStep() {
        guard window.isVisible, !closing, let browser = expanded, let key = dragStepKey,
              autoOpenedDragKey != key else { return }
        autoOpenedDragKey = key
        // Leave a broad, unobscured portion of the browser visible on the right.
        if let screen = window.screen ?? NSScreen.main {
            var frame = window.frame
            frame.origin.x = screen.visibleFrame.minX + 16
            window.setFrame(frame, display: true)
        }
        open(browser)
    }

    private func render() {
        let content = SetupContent(frame: NSRect(x: 0, y: 0, width: 440, height: 500))
        let previousScrollY = scrollView?.contentView.bounds.minY ?? 0
        setupContent = content
        func label(_ text: String, x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat = 20,
                   size: CGFloat = 12, bold: Bool = false, color: NSColor = .labelColor, center: Bool = false) {
            let field = NSTextField(wrappingLabelWithString: text)
            field.font = .systemFont(ofSize: size, weight: bold ? .semibold : .regular)
            field.textColor = color
            field.alignment = center ? .center : .left
            field.frame = NSRect(x: x, y: y, width: w, height: h)
            content.addSubview(field)
        }
        func card(_ frame: NSRect, active: Bool = false) {
            let box = NSBox(frame: frame)
            box.boxType = .custom; box.cornerRadius = 9
            box.fillColor = .controlBackgroundColor
            box.borderColor = active ? purple.withAlphaComponent(0.65) : .separatorColor
            content.addSubview(box)
        }
        func button(_ title: String, x: CGFloat, y: CGFloat, w: CGFloat, action: Selector,
                    style: OrnaActionButton.Style = .secondary, tag: Int = 0) -> OrnaActionButton {
            let button = OrnaActionButton(title: title, style: style, target: self, action: action)
            button.tag = tag
            button.frame = NSRect(x: x, y: y, width: w, height: style == .primary ? OrnaActionButton.primaryHeight : OrnaActionButton.secondaryHeight)
            content.addSubview(button)
            return button
        }
        let icon = NSImageView(frame: NSRect(x: 196, y: 16, width: 48, height: 48))
        icon.image = NSApplication.shared.applicationIconImage
        icon.imageScaling = .scaleProportionallyUpOrDown
        content.addSubview(icon)
        label(allSelectedReady ? "You’re all set!" : "Set up your browsers", x: 24, y: 75, w: 392, h: 30, size: 22, bold: true, center: true)
        label(allSelectedReady ? "Your selected browsers are ready to use." : "Select the browsers you want to use with Orna.", x: 24, y: 108, w: 392, size: 12, color: .secondaryLabelColor, center: true)
        var y: CGFloat = 142
        drag = nil
        for (index, browser) in available.enumerated() {
            guard let status = statuses[browser] else { continue }
            let open = expanded == browser && selected.contains(browser)
            let details: CGFloat = !open ? 0 : status.stage == 0 ? 178 : status.stage == 1 ? (fallbackExpanded ? 477 : 395) : status.stage == 2 ? 174 : 100
            let height: CGFloat = 58 + details
            card(NSRect(x: 24, y: y, width: 392, height: height), active: open)
            let check = NSButton(checkboxWithTitle: "", target: self, action: #selector(toggleSelection(_:)))
            check.tag = index; check.state = selected.contains(browser) ? .on : .off
            check.frame = NSRect(x: 36, y: y+15, width: 22, height: 26)
            check.setAccessibilityLabel("Install in " + browser.name)
            content.addSubview(check)
            let browserIcon = NSImageView(frame: NSRect(x: 64, y: y+15, width: 28, height: 28))
            browserIcon.image = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID).map { NSWorkspace.shared.icon(forFile: $0.path) } ?? NSImage(systemSymbolName: "globe", accessibilityDescription: nil)
            browserIcon.imageScaling = .scaleProportionallyDown
            content.addSubview(browserIcon)
            label(browser == .chrome ? "Google Chrome" : "Microsoft Edge", x: 102, y: y+9, w: 255, size: 13, bold: true)
            let summary = status.verified ? (status.running ? "Ready to use" : "Ready · Last verified") : selected.contains(browser) ? "\(status.stage) of 3 steps completed" : "Not selected"
            label(summary, x: 102, y: y+29, w: 255, size: 11, color: status.verified ? .systemGreen : purple)
            let expand = NSButton(title: "", target: self, action: #selector(toggleExpanded(_:)))
            expand.tag = index; expand.isBordered = false; expand.isEnabled = selected.contains(browser)
            expand.image = NSImage(systemSymbolName: open ? "chevron.up" : "chevron.down", accessibilityDescription: "Expand " + browser.name)
            expand.frame = NSRect(x: 373, y: y+12, width: 31, height: 32)
            content.addSubview(expand)
            if open {
                let separator = NSBox(frame: NSRect(x: 36, y: y+57, width: 368, height: 1))
                separator.boxType = .separator; content.addSubview(separator)
                var stepY = y+68
                label("Profile: " + status.profile, x: 38, y: stepY, w: 364, h: 17, size: 11, color: .secondaryLabelColor)
                stepY += 22
                let names = ["Developer mode", "Install Orna extension", "Verify installation"]
                for i in 0..<3 {
                    let done = i < status.stage
                    let active = i == status.stage
                    let mark = NSImageView(frame: NSRect(x: 38, y: stepY+1, width: 16, height: 16))
                    mark.image = NSImage(systemSymbolName: done ? "checkmark.circle.fill" : active ? "circle.inset.filled" : "circle", accessibilityDescription: nil)
                    mark.contentTintColor = done ? .systemGreen : active ? purple : .tertiaryLabelColor
                    content.addSubview(mark)
                    label(names[i], x: 62, y: stepY, w: 240, h: 19, size: 12, bold: active)
                    let stageText = done ? (i == 0 && status.developer != .enabled ? "Not needed" : ["Enabled","Installed","Verified"][i]) : active ? "In progress" : "Pending"
                    label(stageText, x: 316, y: stepY, w: 91, h: 19, size: 11, color: done ? .systemGreen : active ? purple : .secondaryLabelColor)
                    stepY += 22
                    if active {
                        switch i {
                        case 0:
                            let hint = status.developer == .unknown ? "Unable to verify Developer mode. Open Extensions and turn it on." : "Developer mode is off. Open Extensions and turn it on."
                            label(hint, x: 62, y: stepY, w: 342, h: 32, size: 11, color: .secondaryLabelColor)
                            _ = button("Open Extensions", x: 62, y: stepY+34, w: 342, action: #selector(openExtensions(_:)), style: .primary, tag: index)
                            stepY += 76
                        case 1:
                            let panelHeight: CGFloat = 247
                            let guide = NSBox(frame: NSRect(x: 38, y: stepY, width: 366, height: panelHeight))
                            guide.boxType = .custom; guide.cornerRadius = 9
                            guide.fillColor = purple.withAlphaComponent(0.07)
                            guide.borderColor = purple.withAlphaComponent(0.38)
                            content.addSubview(guide)
                            label("Drag & drop to install", x: 48, y: stepY+10, w: 346, h: 24, size: 16, bold: true, color: DragGuideStyle.ink, center: true)
                            let source = ExtensionDragView(folder: folder) { [weak self] dragging in
                                self?.isDraggingFolder = dragging
                                if !dragging { DispatchQueue.main.async { [weak self] in self?.refresh() } }
                            }
                            source.frame = NSRect(x: 52, y: stepY+41, width: 112, height: 123)
                            let illustration = ExtensionDropIllustration(browser: browser)
                            illustration.frame = NSRect(x: 169, y: stepY+40, width: 224, height: 125)
                            content.addSubview(source); content.addSubview(illustration); drag = source
                            label("Drag the folder into the actual " + browser.name + " window.", x: 47, y: stepY+169, w: 348, h: 18, size: 12, bold: true, center: true)
                            _ = button("Open " + browser.name + " Extensions", x: 50, y: stepY+190, w: 342, action: #selector(openExtensions(_:)), style: .primary, tag: index)
                            let waiting = NSProgressIndicator(frame: NSRect(x: 115, y: stepY+229, width: 12, height: 12))
                            waiting.style = .spinning; waiting.controlSize = .small
                            waiting.isIndeterminate = true
                            content.addSubview(waiting)
                            waiting.startAnimation(nil)
                            label("Waiting for you to drop the folder…", x: 132, y: stepY+228, w: 248, h: 17, size: 11, color: DragGuideStyle.ink)
                            let alternate = NSButton(title: "Can't drag? Install using Load unpacked", target: self, action: #selector(toggleFallback))
                            alternate.isBordered = false; alternate.alignment = .left
                            alternate.image = NSImage(systemSymbolName: fallbackExpanded ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
                            alternate.imagePosition = .imageLeft
                            alternate.contentTintColor = .secondaryLabelColor
                            alternate.font = .systemFont(ofSize: 11)
                            alternate.frame = NSRect(x: 38, y: stepY+251, width: 366, height: 24)
                            content.addSubview(alternate)
                            stepY += 281
                            if fallbackExpanded {
                                label("In Extensions, click Load unpacked, press ⌘⇧G, paste the folder path and select it.", x: 62, y: stepY, w: 342, h: 32, size: 11, color: .secondaryLabelColor)
                                _ = button("Copy folder path", x: 62, y: stepY+37, w: 164, action: #selector(copyFolderPath))
                                _ = button("Show in Finder", x: 236, y: stepY+37, w: 168, action: #selector(revealFolder))
                                stepY += 82
                            }
                        default:
                            label("Waiting for Orna to confirm its running version. Enable or reload Orna in Extensions if needed.", x: 62, y: stepY, w: 342, h: 32, size: 11, color: .secondaryLabelColor)
                            _ = button("Open Extensions", x: 62, y: stepY+34, w: 342, action: #selector(openExtensions(_:)), tag: index)
                            stepY += 72
                        }
                    }
                }
            }
            y += height + 12
        }
        if available.isEmpty {
            label("Install Chrome or Edge first. You can set up Orna later.", x: 24, y: y, w: 392, h: 42, color: .secondaryLabelColor, center: true)
            y += 52
        }
        let readyCount = selected.filter { statuses[$0]?.verified == true }.count
        label("Setup progress", x: 24, y: y, w: 230, size: 11, color: .secondaryLabelColor)
        label("\(readyCount) / \(selected.count) browsers", x: 286, y: y, w: 130, size: 11, bold: true)
        let progress = NSProgressIndicator(frame: NSRect(x: 24, y: y+23, width: 392, height: 8))
        progress.style = .bar; progress.isIndeterminate = false
        progress.maxValue = Double(max(1, selected.count)); progress.doubleValue = Double(readyCount)
        content.addSubview(progress)
        y += 42
        primary = button("Open Orna", x: 24, y: y, w: 392, action: #selector(done), style: .primary)
        primary?.isEnabled = allSelectedReady
        y += 44
        let later = NSButton(title: "Set up later", target: self, action: #selector(finishLater))
        later.bezelStyle = .inline; later.frame = NSRect(x: 120, y: y, width: 200, height: 28)
        content.addSubview(later)
        let height = y+40
        let screen = window.screen ?? NSScreen.main
        let availableHeight = screen.map { window.contentRect(forFrameRect: $0.visibleFrame).height - 24 } ?? height
        let viewportHeight = min(height, max(200, availableHeight))
        content.frame = NSRect(x: 0, y: 0, width: 440, height: height)
        if height > viewportHeight {
            let scroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 440, height: viewportHeight))
            scroll.hasVerticalScroller = true
            scroll.scrollerStyle = .overlay
            scroll.autohidesScrollers = true
            scroll.drawsBackground = false
            scroll.documentView = content
            window.contentView = scroll
            scrollView = scroll
        } else {
            window.contentView = content
            scrollView = nil
        }
        let target = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: 440, height: viewportHeight))
        var frame = window.frame
        frame.origin.y += frame.height - target.height
        frame.size = target.size
        if let screen = screen {
            frame.origin.y = max(screen.visibleFrame.minY, min(frame.origin.y, screen.visibleFrame.maxY - frame.height))
        }
        window.setFrame(frame, display: true)
        if let scroll = scrollView {
            content.frame = NSRect(x: 0, y: 0, width: 440, height: height)
            // Keep the drag source visible on short screens and preserve user scroll on refresh.
            let preferredY = drag.map { max(0, $0.frame.minY - 90) } ?? 0
            let scrollY = previousScrollY > 0 ? previousScrollY : preferredY
            let limit = max(0, height - scroll.contentView.bounds.height)
            scroll.contentView.scroll(to: NSPoint(x: 0, y: min(scrollY, limit)))
            scroll.reflectScrolledClipView(scroll.contentView)
        }
    }
    @objc private func toggleFallback() {
        guard dragStepKey != nil, !isDraggingFolder else { return }
        fallbackExpanded.toggle()
        render()
    }
    @objc private func toggleSelection(_ sender: NSButton) {
        guard available.indices.contains(sender.tag) else { return }
        let browser = available[sender.tag]
        if sender.state == .on { selected.insert(browser); expanded = browser }
        else { selected.remove(browser); if expanded == browser { expanded = available.first(where: { selected.contains($0) }) } }
        refresh(force: true)
    }
    @objc private func toggleExpanded(_ sender: NSButton) {
        guard available.indices.contains(sender.tag) else { return }
        let browser = available[sender.tag]
        if expanded == browser { expanded = nil }
        else if selected.contains(browser) { expanded = browser }
        refresh(force: true)
    }
    @objc private func openExtensions(_ sender: NSButton) {
        guard available.indices.contains(sender.tag) else { return }
        open(available[sender.tag])
    }
    func open(_ browser: InstallerBrowser) {
        if let openBrowser = openBrowser { openBrowser(browser); return }
        guard let application = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID) else { return }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        // Explicitly choose the same last-used/registered standard profile being inspected.
        if let profile = statuses[browser]?.profile {
            config.arguments = ["--profile-directory=" + profile]
        }
        NSWorkspace.shared.open([browser.extensionsURL], withApplicationAt: application, configuration: config) { [weak self] _, error in
            DispatchQueue.main.async {
                guard let self = self, !self.closing, self.window.isVisible else { return }
                if let error = error {
                    let alert = NSAlert(error: error)
                    alert.informativeText = "Open " + browser.name + " and navigate to " + browser.extensionsURL.absoluteString + " manually."
                    alert.runModal()
                }
                self.window.orderFrontRegardless()
            }
        }
    }
    @objc private func revealFolder() { NSWorkspace.shared.activateFileViewerSelecting([folder]) }
    @objc private func copyFolderPath() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(folder.path, forType: .string)
    }
    @objc private func done() {
        refresh()
        guard allSelectedReady else { return }
        finish(onDone)
    }
    @objc private func finishLater() { finish(onLater) }
    private func finish(_ completion: () -> Void) {
        closing = true
        timer?.invalidate(); timer = nil
        window.close()
        completion()
    }
    func windowWillClose(_ notification: Notification) {
        timer?.invalidate(); timer = nil
        if !closing { closing = true; onDismiss() }
    }
    #if ORNA_PREVIEW
    // Fixture-driven AppKit smoke: no real browser or home directory mutation.
    // Keep the actual layout and button action gates under test.
    func verifyTransitions(version: String, setStatus: (InstallerBrowser, BrowserSetupState.Status) -> Void) -> Bool {
        func state(_ developer: BrowserSetupState.Developer, _ registration: BrowserSetupState.Registration, _ verified: Bool = false) -> BrowserSetupState.Status {
            BrowserSetupState.Status(developer: developer, registration: registration, profile: "Default", running: true, version: verified ? version : nil, verified: verified)
        }
        guard available == [.chrome, .edge], !allSelectedReady, primary?.isEnabled == false else { return false }
        setStatus(.chrome, state(.enabled, .missing))
        refresh()
        guard verifyDragGuide(browser: .chrome), primary?.isEnabled == false,
              autoOpenedDragKey == dragStepKey, !fallbackExpanded else { return false }
        if let content = setupContent { captureNativeUISnapshots(content, name: "setup-install") }
        toggleFallback()
        guard fallbackExpanded, verifyDragGuide(browser: .chrome) else { return false }
        if let content = setupContent { captureNativeUISnapshots(content, name: "setup-install-fallback") }
        toggleFallback()
        refresh(force: true)
        guard !fallbackExpanded, verifyDragGuide(browser: .chrome), autoOpenedDragKey == dragStepKey else { return false }
        setStatus(.chrome, state(.enabled, .installed))
        refresh()
        guard drag == nil, primary?.isEnabled == false else { return false }
        if let content = setupContent { captureNativeUISnapshots(content, name: "setup-verify") }
        setStatus(.chrome, state(.enabled, .installed, true))
        refresh()
        guard expanded == .edge, primary?.isEnabled == false else { return false }
        setStatus(.edge, state(.enabled, .missing))
        refresh()
        guard verifyDragGuide(browser: .edge), autoOpenedDragKey == dragStepKey else { return false }
        if let content = setupContent { captureNativeUISnapshots(content, name: "setup-install-edge") }
        // Single selected browser works; unselected browsers are not faked as ready.
        selected = [.chrome]; refresh(force: true)
        guard primary?.isEnabled == true else { return false }
        selected = []; refresh(force: true)
        guard primary?.isEnabled == false else { return false }
        selected = [.chrome, .edge]; expanded = .edge
        setStatus(.edge, state(.enabled, .installed, true))
        refresh(force: true)
        guard window.isVisible, primary?.isEnabled == true, primary?.verifyRenderedHeight() == true, verifyUI() else { return false }
        if let content = setupContent { captureNativeUISnapshots(content, name: "setup-complete") }
        // Defer a remaining browser without marking it installed.
        setStatus(.edge, state(.enabled, .missing))
        refresh()
        guard !allSelectedReady, primary?.isEnabled == false else { return false }
        finishLater()
        return true
    }
    func verifyExplicitFinish() -> Bool {
        guard let button = primary, button.isEnabled, window.isVisible else { return false }
        button.performClick(nil)
        return !window.isVisible
    }

    private func verifyDragGuide(browser: InstallerBrowser) -> Bool {
        guard let content = setupContent, let source = drag, source.folder == folder,
              let diagram = content.subviews.compactMap({ $0 as? ExtensionDropIllustration }).first,
              diagram.browser == browser, source.frame.width >= 100, source.frame.height >= 110,
              source.frame.maxX < diagram.frame.minX, verifyUI() else { return false }
        let buttons = content.subviews.compactMap { $0 as? NSButton }
        let titles = Set(buttons.map(\.title))
        guard let openButton = buttons.first(where: { $0.title == "Open " + browser.name + " Extensions" }) as? OrnaActionButton,
              openButton.verifyRenderedHeight(),
              content.subviews.compactMap({ $0 as? NSProgressIndicator }).contains(where: { $0.style == .spinning }) else { return false }
        return
            titles.contains("Can't drag? Install using Load unpacked") &&
            titles.contains("Copy folder path") == fallbackExpanded &&
            titles.contains("Show in Finder") == fallbackExpanded
    }

    func verifyUI() -> Bool {
        guard let content = setupContent, let primary = primary else { return false }
        captureNativeUISnapshots(content, name: "browser-setup")
        let buttons = content.subviews.compactMap { $0 as? NSButton }
        return primary.isEnabled == allSelectedReady && content.bounds.contains(primary.frame) &&
            content.subviews.allSatisfy { content.bounds.contains($0.frame) } &&
            buttons.contains { $0.title == "Set up later" && content.bounds.contains($0.frame) } &&
            buttons.filter { $0.title == "Open Orna" }.count == 1 &&
            !buttons.contains { ["Done","Continue"].contains($0.title) } &&
            (drag == nil || content.bounds.contains(drag!.frame))
    }
    #endif
}
