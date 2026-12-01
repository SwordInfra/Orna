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
        ("Drag this folder into the browser Extensions page" as NSString).draw(at: NSPoint(x: 70, y: 18), withAttributes: detail)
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

final class SetupWindow: NSObject, NSWindowDelegate {
    let window: NSPanel
    let folder: URL
    private let onDone: () -> Void
    private let drag: ExtensionDragView
    init(version: String, folder: URL, onDone: @escaping () -> Void = {}) {
        self.onDone = onDone
        self.drag = ExtensionDragView(folder: folder)
        self.folder = folder
        window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 480, height: 354),
                         styleMask: [.titled, .closable, .utilityWindow], backing: .buffered, defer: false)
        super.init()
        window.title = "Set up Orna"
        window.delegate = self
        window.isFloatingPanel = true
        window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 480, height: 354))
        window.contentView = content
        func label(_ title: String, x: CGFloat = 24, y: CGFloat, width: CGFloat = 432, height: CGFloat = 20, size: CGFloat = 13, bold: Bool = false) {
            let text = NSTextField(wrappingLabelWithString: title)
            text.font = NSFont.systemFont(ofSize: size, weight: bold ? .semibold : .regular)
            text.frame = NSRect(x: x, y: y, width: width, height: height)
            content.addSubview(text)
        }
        func button(_ title: String, x: CGFloat, y: CGFloat, width: CGFloat, action: Selector) -> NSButton {
            let button = OrnaActionButton(title: title, style: title == "Done" ? .primary : .secondary, target: self, action: action)
            button.frame = NSRect(x: x, y: y, width: width, height: title == "Done" ? OrnaActionButton.primaryHeight : OrnaActionButton.secondaryHeight)
            content.addSubview(button)
            return button
        }
        label("Orna \(version) installed", y: 316, size: 19, bold: true)
        label("Connect Orna to your browser.", y: 280, height: 24)
        label("1. Open your browser’s Extensions page", y: 247, bold: true)
        let chrome = button("Open Chrome", x: 24, y: 208, width: 144, action: #selector(openChrome))
        let edge = button("Open Edge", x: 176, y: 208, width: 144, action: #selector(openEdge))
        chrome.isEnabled = applicationURL(.chrome) != nil
        edge.isEnabled = applicationURL(.edge) != nil
        if !chrome.isEnabled && !edge.isEnabled {
            label("Install Chrome or Edge first.", x: 24, y: 189, height: 18, size: 11)
        }
        label("2. Enable Developer mode, then drag the folder below", y: 165, bold: true)
        drag.frame = NSRect(x: 24, y: 85, width: 432, height: 72)
        content.addSubview(drag)
        label("Or click Load unpacked, press ⌘⇧G and paste the folder path.\nKeep your existing Orna registration to preserve your data.", y: 44, height: 36, size: 11)
        _ = button("Show in Finder", x: 24, y: 10, width: 142, action: #selector(revealFolder))
        _ = button("Copy folder path", x: 174, y: 10, width: 142, action: #selector(copyFolderPath))
        _ = button("Done", x: 362, y: 8, width: 94, action: #selector(done))
        window.center()
    }
    func applicationURL(_ browser: InstallerBrowser) -> URL? {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID)
    }
    func open(_ browser: InstallerBrowser) {
        copyFolderPath()
        guard let application = applicationURL(browser) else { return }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        NSWorkspace.shared.open([browser.extensionsURL], withApplicationAt: application, configuration: config) { _, error in
            DispatchQueue.main.async {
                if let error = error {
                    let alert = NSAlert(error: error)
                    alert.informativeText = "Open \(browser.name) and navigate to \(browser.extensionsURL.absoluteString) manually."
                    alert.runModal()
                }
                // Keep the drag source visible when the browser comes forward.
                self.window.orderFrontRegardless()
            }
        }
    }
    @objc func openChrome() { open(.chrome) }
    @objc func openEdge() { open(.edge) }
    @objc func revealFolder() { NSWorkspace.shared.activateFileViewerSelecting([folder]) }
    @objc func copyFolderPath() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(folder.path, forType: .string)
    }
    func verifyUI() -> Bool {
        guard let content = window.contentView else { return false }
        captureNativeUISnapshots(content, name: "browser-setup")
        let buttons = content.subviews.compactMap { $0 as? NSButton }
        return drag.folder.path == folder.path && drag.superview === content &&
            content.bounds.contains(drag.frame) && !drag.isHidden &&
            ["Open Chrome", "Open Edge", "Show in Finder", "Copy folder path", "Done"].allSatisfy { title in
                buttons.contains { $0.title == title && content.bounds.contains($0.frame) && $0.action != nil && ($0 as? OrnaActionButton) != nil && $0.frame.height >= OrnaActionButton.secondaryHeight }
            } && buttons.contains { $0.title == "Done" && ($0 as? OrnaActionButton)?.verifyRenderedHeight() == true }
    }
    @objc func done() {
        do { try ExtensionInstaller().completeBrowserSetup(at: folder) }
        catch { NSAlert(error: error).runModal(); return }
        window.close()
        onDone()
    }
    func windowWillClose(_ notification: Notification) {}
}

