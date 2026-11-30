import AppKit
import Foundation

// Use the same per-user directory for every release. The browser must never load
// the copy embedded in the DMG or in the installer application.
let destination = ExtensionInstaller.destination()
func deploy() throws -> String {
    guard let payload = Bundle.main.resourceURL?.appendingPathComponent("Extension", isDirectory: true) else {
        throw InstallFailure(message: "Missing installation payload.")
    }
    return try ExtensionInstaller().install(payload: payload, destination: destination)
}

// Also exercise the real packaged binary in CI without a GUI session.
if CommandLine.arguments.dropFirst() == ["--install-only"] {
    do {
        let version = try deploy()
        print("Installed Orna \(version) at \(destination.path)")
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
        exit(1)
    }
}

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
    init(version: String, folder: URL) {
        self.folder = folder
        window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 480, height: 354),
                         styleMask: [.titled, .closable, .utilityWindow], backing: .buffered, defer: false)
        super.init()
        window.title = "Orna Installer"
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
            let button = NSButton(title: title, target: self, action: action)
            button.bezelStyle = .rounded
            button.frame = NSRect(x: x, y: y, width: width, height: 30)
            content.addSubview(button)
            return button
        }
        label("Orna \(version) installed", y: 316, size: 19, bold: true)
        label("Files are now in Application Support. Eject the DMG after closing this installer.", y: 273, height: 38)
        label("1. Open your browser’s Extensions page", y: 247, bold: true)
        let chrome = button("Open Chrome", x: 24, y: 210, width: 144, action: #selector(openChrome))
        let edge = button("Open Edge", x: 176, y: 210, width: 144, action: #selector(openEdge))
        chrome.isEnabled = applicationURL(.chrome) != nil
        edge.isEnabled = applicationURL(.edge) != nil
        if !chrome.isEnabled && !edge.isEnabled {
            label("Install Chrome or Edge first.", x: 24, y: 189, height: 18, size: 11)
        }
        label("2. Enable Developer mode, then drag the folder below", y: 165, bold: true)
        let drag = ExtensionDragView(folder: folder)
        drag.frame = NSRect(x: 24, y: 85, width: 432, height: 72)
        content.addSubview(drag)
        label("Or click Load unpacked, press ⌘⇧G and paste the folder path.\nUpdating? Click Reload on your existing Orna; do not remove it.", y: 44, height: 36, size: 11)
        _ = button("Show in Finder", x: 24, y: 12, width: 142, action: #selector(revealFolder))
        _ = button("Copy folder path", x: 174, y: 12, width: 142, action: #selector(copyFolderPath))
        _ = button("Done", x: 362, y: 12, width: 94, action: #selector(close))
        copyFolderPath()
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
    @objc func close() { window.close() }
    func windowWillClose(_ notification: Notification) { NSApplication.shared.terminate(nil) }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
if let iconURL = Bundle.main.resourceURL?.appendingPathComponent("Extension/src/assets/icon-128.png"), let icon = NSImage(contentsOf: iconURL) {
    app.applicationIconImage = icon
}
let confirm = NSAlert()
confirm.messageText = "Install or update Orna"
confirm.informativeText = "Orna will be copied to your permanent Application Support folder. No administrator access is required. Existing browser reading records are not removed.\n\n\(destination.path)"
confirm.addButton(withTitle: "Install")
confirm.addButton(withTitle: "Cancel")
guard confirm.runModal() == .alertFirstButtonReturn else { exit(0) }
do {
    let version = try deploy()
    let setup = SetupWindow(version: version, folder: destination)
    setup.window.makeKeyAndOrderFront(nil)
    withExtendedLifetime(setup) { app.run() }
} catch {
    NSAlert(error: error).runModal()
    exit(1)
}
