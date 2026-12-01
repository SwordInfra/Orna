import AppKit
import Foundation

final class ExtensionDragView: NSView, NSDraggingSource {
    let folder: URL
    init(folder: URL) {
        self.folder = folder
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityLabel("Orna extension folder. Drag into the browser Extensions page.")
        toolTip = folder.path
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
    override func draw(_ dirtyRect: NSRect) {
        let shape = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 10, yRadius: 10)
        NSColor.controlBackgroundColor.setFill()
        shape.fill()
        NSColor.separatorColor.setStroke()
        shape.stroke()
        let icon = NSWorkspace.shared.icon(forFile: folder.path)
        icon.draw(in: NSRect(x: 16, y: 15, width: 42, height: 42))
        let heading: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 14, weight: .semibold), .foregroundColor: NSColor.labelColor]
        let detail: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: NSColor.secondaryLabelColor]
        ("Orna extension" as NSString).draw(at: NSPoint(x: 70, y: 38), withAttributes: heading)
        ("Drag into the Extensions page" as NSString).draw(at: NSPoint(x: 70, y: 18), withAttributes: detail)
    }
    override func mouseDown(with event: NSEvent) { }
    override func mouseDragged(with event: NSEvent) {
        // NSURL supplies the actual permanent file URL, not a transient copy or
        // a text link. Chromium's developer-mode drop handler loads that folder.
        let item = NSDraggingItem(pasteboardWriter: folder as NSURL)
        let point = convert(event.locationInWindow, from: nil)
        item.setDraggingFrame(NSRect(x: point.x - 24, y: point.y - 24, width: 48, height: 48),
                              contents: NSWorkspace.shared.icon(forFile: folder.path))
        beginDraggingSession(with: [item], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        return .copy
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
    private let available: [InstallerBrowser]
    private let inspect: (InstallerBrowser) -> BrowserSetupState.Status
    private var selected: Set<InstallerBrowser>
    private var expanded: InstallerBrowser?
    private var statuses: [InstallerBrowser: BrowserSetupState.Status] = [:]
    private var timer: Timer?
    private var primary: OrnaActionButton?
    private var drag: ExtensionDragView?
    private var closing = false
    private let purple = NSColor(srgbRed: 117/255.0, green: 65/255.0, blue: 187/255.0, alpha: 1)

    init(version: String, folder: URL, preferred: InstallerBrowser? = nil,
         available: [InstallerBrowser]? = nil,
         inspect: ((InstallerBrowser) -> BrowserSetupState.Status)? = nil,
         onDone: @escaping () -> Void = {}, onLater: (() -> Void)? = nil) {
        self.folder = folder
        self.onDone = onDone
        self.onLater = onLater ?? onDone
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
    private func refresh(force: Bool = false) {
        let next = Dictionary(uniqueKeysWithValues: available.map { ($0, inspect($0)) })
        guard force || next != statuses else { return }
        let previous = statuses
        statuses = next
        if let active = expanded, statuses[active]?.verified == true, previous[active]?.verified != true,
           let pending = available.first(where: { selected.contains($0) && statuses[$0]?.verified != true }) {
            expanded = pending
        }
        render()
    }
    private func render() {
        let content = SetupContent(frame: NSRect(x: 0, y: 0, width: 440, height: 500))
        window.contentView = content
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
            let details: CGFloat = !open ? 0 : status.stage == 0 ? 178 : status.stage == 1 ? 262 : status.stage == 2 ? 174 : 100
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
                            label("Drag the folder to install.", x: 62, y: stepY+3, w: 218, h: 18, size: 11)
                            let open = NSButton(title: "Open Extensions", target: self, action: #selector(openExtensions(_:)))
                            open.tag = index; open.bezelStyle = .inline; open.contentTintColor = purple
                            open.frame = NSRect(x: 280, y: stepY-2, width: 124, height: 25)
                            content.addSubview(open)
                            let source = ExtensionDragView(folder: folder)
                            source.frame = NSRect(x: 62, y: stepY+20, width: 342, height: 66)
                            content.addSubview(source); drag = source
                            _ = button("Copy folder path", x: 62, y: stepY+94, w: 164, action: #selector(copyFolderPath))
                            _ = button("Show in Finder", x: 236, y: stepY+94, w: 168, action: #selector(revealFolder))
                            label("Or use Load unpacked. Waiting for installation…", x: 62, y: stepY+130, w: 342, h: 19, size: 11, color: .secondaryLabelColor)
                            stepY += 152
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
        let target = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: 440, height: height))
        var frame = window.frame
        frame.origin.y += frame.height - target.height
        frame.size = target.size
        if let screen = window.screen ?? NSScreen.main {
            frame.origin.y = max(screen.visibleFrame.minY, min(frame.origin.y, screen.visibleFrame.maxY - frame.height))
        }
        window.setFrame(frame, display: true)
        content.frame = NSRect(x: 0, y: 0, width: 440, height: height)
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
        guard let application = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID) else { return }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        // Explicitly choose the same last-used/registered standard profile being inspected.
        if let profile = statuses[browser]?.profile {
            config.arguments = ["--profile-directory=" + profile]
        }
        NSWorkspace.shared.open([browser.extensionsURL], withApplicationAt: application, configuration: config) { [weak self] _, error in
            DispatchQueue.main.async {
                if let error = error {
                    let alert = NSAlert(error: error)
                    alert.informativeText = "Open " + browser.name + " and navigate to " + browser.extensionsURL.absoluteString + " manually."
                    alert.runModal()
                }
                self?.window.orderFrontRegardless()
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
        if !closing { closing = true; onLater() }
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
        guard drag != nil, primary?.isEnabled == false else { return false }
        if let content = window.contentView { captureNativeUISnapshots(content, name: "setup-install") }
        setStatus(.chrome, state(.enabled, .installed))
        refresh()
        guard drag == nil, primary?.isEnabled == false else { return false }
        if let content = window.contentView { captureNativeUISnapshots(content, name: "setup-verify") }
        setStatus(.chrome, state(.enabled, .installed, true))
        refresh()
        guard expanded == .edge, primary?.isEnabled == false else { return false }
        // Single selected browser works; unselected browsers are not faked as ready.
        selected = [.chrome]; refresh(force: true)
        guard primary?.isEnabled == true else { return false }
        selected = []; refresh(force: true)
        guard primary?.isEnabled == false else { return false }
        selected = [.chrome, .edge]; expanded = .edge
        setStatus(.edge, state(.enabled, .installed, true))
        refresh(force: true)
        guard primary?.isEnabled == true, primary?.verifyRenderedHeight() == true, verifyUI() else { return false }
        if let content = window.contentView { captureNativeUISnapshots(content, name: "setup-complete") }
        // Defer a remaining browser without marking it installed.
        setStatus(.edge, state(.enabled, .missing))
        refresh()
        guard !allSelectedReady, primary?.isEnabled == false else { return false }
        finishLater()
        return true
    }
    func verifyUI() -> Bool {
        guard let content = window.contentView, let primary = primary else { return false }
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
