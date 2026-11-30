import AppKit
import Foundation

let destination = ExtensionInstaller.destination()
let installer = ExtensionInstaller()
let sourceApp = Bundle.main.bundleURL
let args = Array(CommandLine.arguments.dropFirst())
if args == ["--mode-only"] { print("manager"); exit(0) }

final class CompanionWindow: NSObject, NSWindowDelegate {
    let window: NSWindow
    let application: URL
    let version: String
    private let status = NSTextField(wrappingLabelWithString: "Check for the latest version.")
    private let reloadButton = NSButton(title: "Reload Browser Extension", target: nil, action: nil)
    private let updateHeading = NSTextField(labelWithString: "Software Update")
    private let action = NSButton(title: "Check for updates", target: nil, action: nil)
    private var release: UpdateRelease?
    private var busy = false
    private var setup: SetupWindow?
    private let uninstallButton = NSButton(title: "Uninstall…", target: nil, action: nil)

    init(application: URL, version: String) {
        self.application = application
        self.version = version
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 520),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        window.title = "Orna"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 440, height: 520))
        window.contentView = content
        func label(_ title: String, _ frame: NSRect, size: CGFloat = 13, bold: Bool = false, centered: Bool = false) {
            let text = NSTextField(labelWithString: title)
            text.font = NSFont.systemFont(ofSize: size, weight: bold ? .semibold : .regular)
            text.alignment = centered ? .center : .left
            text.textColor = bold ? .labelColor : .secondaryLabelColor
            text.frame = frame
            content.addSubview(text)
        }
        func button(_ title: String, _ frame: NSRect, _ selector: Selector) -> NSButton {
            let b = NSButton(title: title, target: self, action: selector)
            b.frame = frame
            b.bezelStyle = .rounded
            content.addSubview(b)
            return b
        }
        let icon = NSImageView(frame: NSRect(x: 184, y: 424, width: 72, height: 72))
        icon.image = NSApplication.shared.applicationIconImage
        icon.imageScaling = .scaleProportionallyUpOrDown
        content.addSubview(icon)
        label("Orna", NSRect(x: 24, y: 386, width: 392, height: 34), size: 25, bold: true, centered: true)
        label("Version \(version)", NSRect(x: 24, y: 361, width: 392, height: 20), centered: true)
        // Attach controls directly to the window content. Do not rely on
        // NSBox's implicit content-view sizing for essential actions.
        updateHeading.frame = NSRect(x: 24, y: 328, width: 392, height: 20)
        updateHeading.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        content.addSubview(updateHeading)
        status.frame = NSRect(x: 24, y: 287, width: 392, height: 36)
        status.font = NSFont.systemFont(ofSize: 12, weight: .medium)
        status.alignment = .left
        status.textColor = .secondaryLabelColor
        content.addSubview(status)
        action.target = self
        action.action = #selector(updateAction)
        action.bezelStyle = .rounded
        action.bezelColor = NSColor(srgbRed: 0.44, green: 0.31, blue: 0.79, alpha: 1)
        action.frame = NSRect(x: 24, y: 253, width: 392, height: 32)
        content.addSubview(action)
        reloadButton.target = self
        reloadButton.action = #selector(reloadBrowser)
        reloadButton.bezelStyle = .rounded
        reloadButton.frame = NSRect(x: 24, y: 213, width: 392, height: 30)
        content.addSubview(reloadButton)
        label("Browsers", NSRect(x: 24, y: 190, width: 200, height: 20), bold: true)
        for (index, browser) in InstallerBrowser.allCases.enumerated() {
            let y = CGFloat(151 - 40 * index)
            let installed = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID)
            if let installed = installed {
                let browserIcon = NSImageView(frame: NSRect(x: 24, y: y, width: 27, height: 27))
                browserIcon.image = NSWorkspace.shared.icon(forFile: installed.path)
                browserIcon.imageScaling = .scaleProportionallyDown
                content.addSubview(browserIcon)
            }
            label(browser.name == "Chrome" ? "Google Chrome" : "Microsoft Edge",
                  NSRect(x: 60, y: y + 4, width: 235, height: 20), size: 13, bold: true)
            let manage = button("Manage", NSRect(x: 316, y: y - 1, width: 100, height: 30),
                                browser == .chrome ? #selector(openChrome) : #selector(openEdge))
            manage.isEnabled = installed != nil
        }
        _ = button("Set up browser", NSRect(x: 24, y: 64, width: 155, height: 30), #selector(showSetup))
        uninstallButton.target = self
        uninstallButton.action = #selector(uninstall)
        uninstallButton.bezelStyle = .rounded
        uninstallButton.contentTintColor = .systemRed
        uninstallButton.frame = NSRect(x: 261, y: 64, width: 155, height: 30)
        content.addSubview(uninstallButton)
        label("SwordLab · swordlab.dev", NSRect(x: 24, y: 18, width: 392, height: 20), size: 11, centered: true)
        configureMenu()
        window.center()
    }
    private func configureMenu() {
        let menu = NSMenu()
        let root = NSMenuItem()
        menu.addItem(root)
        let items = NSMenu(title: "Orna")
        root.submenu = items
        for (title, selector) in [("Check for Updates…", #selector(checkForUpdates)), ("Reload Browser Extension…", #selector(reloadBrowser)), ("Uninstall Orna…", #selector(uninstall))] {
            let item = NSMenuItem(title: title, action: selector, keyEquivalent: "")
            item.target = self
            items.addItem(item)
        }
        items.addItem(.separator())
        items.addItem(withTitle: "Quit Orna", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        NSApplication.shared.mainMenu = menu
    }
    func verifyUI() -> Bool {
        guard let content = window.contentView else { return false }
        let controls = [action, reloadButton, uninstallButton]
        let required = ["Check for updates", "Reload Browser Extension", "Uninstall…"]
        let menuTitles = NSApplication.shared.mainMenu?.items.first?.submenu?.items.map(\.title) ?? []
        return zip(controls, required).allSatisfy { pair in
            let (button, title) = pair
            return button.title == title && button.superview === content && !button.isHidden && button.isEnabled &&
            content.bounds.contains(button.frame) && button.target === self && button.action != nil
        } && ["Check for Updates…", "Reload Browser Extension…", "Uninstall Orna…"].allSatisfy(menuTitles.contains)
    }
    @objc func checkForUpdates() {
        guard !busy else { return }
        release = nil
        action.title = "Check for updates"
        updateAction()
    }
    @objc func reloadBrowser() {
        guard !busy else { return }
        BrowserReload.open()
    }
    private func setStatus(_ message: String, error: Bool = false, success: Bool = false) {
        status.stringValue = message
        status.textColor = error ? .systemRed : success ? .systemGreen : .secondaryLabelColor
    }
    func showUpdated() {
        setStatus("Orna is updated. If your browser still shows an old version, reload it below.", success: true)
    }
    @objc func updateAction() {
        guard !busy else { return }
        busy = true
        action.isEnabled = false
        uninstallButton.isEnabled = false
        reloadButton.isEnabled = false
        let selected = release
        setStatus(selected == nil ? "Checking for updates…" : "Downloading and installing…")
        let installedApp = application
        let installedVersion = version
        Task { @MainActor [weak self] in
            guard let self = self else { return }
            defer {
                self.busy = false
                self.action.isEnabled = true
                self.uninstallButton.isEnabled = true
                self.reloadButton.isEnabled = true
            }
            do {
                let client = try UpdateClient()
                if let selected = selected {
                    let updated = try await Task.detached(priority: .userInitiated) {
                        try await client.install(selected, installedApp: installedApp, extensionFolder: destination)
                    }.value
                    self.release = nil
                    self.action.title = "Check for updates"
                    self.setStatus("Updated to \(updated). Reload Orna in your browser.", success: true)
                    restartOrna(at: installedApp, setup: false, updated: true)
                } else {
                    let available = try await client.check()
                    if installer.compare(available.version, installedVersion) > 0 {
                        self.release = available
                        self.action.title = "Update now"
                        self.setStatus("Version \(available.version) is available.", success: true)
                    } else {
                        self.setStatus("Orna is up to date.", success: true)
                    }
                }
            } catch {
                self.setStatus(error.localizedDescription, error: true)
            }
        }
    }
    private func openBrowser(_ browser: InstallerBrowser) {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID) else { return }
        NSWorkspace.shared.open([browser.extensionsURL], withApplicationAt: url, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            if error != nil { DispatchQueue.main.async { self.setStatus("Could not open \(browser.name).", error: true) } }
        }
    }
    @objc func openChrome() { openBrowser(.chrome) }
    @objc func openEdge() { openBrowser(.edge) }
    @objc func uninstall() {
        guard !busy else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Uninstall Orna?"
        alert.informativeText = "Keep your browser data, or export a backup before removing the extension."
        alert.addButton(withTitle: "Uninstall")
        alert.addButton(withTitle: "Cancel")
        let checkbox = NSButton(checkboxWithTitle: "Also remove browser extension files", target: nil, action: nil)
        checkbox.state = .off
        checkbox.frame = NSRect(x: 0, y: 0, width: 300, height: 24)
        alert.accessoryView = checkbox
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        do {
            try installer.uninstall(application: application, extensionFolder: destination, removeExtension: checkbox.state == .on)
            let done = NSAlert()
            done.messageText = "Orna uninstalled"
            if checkbox.state == .on { done.informativeText = "Remove the inactive extension in your browser if needed." }
            done.runModal()
            NSApplication.shared.terminate(nil)
        } catch {
            setStatus(error.localizedDescription, error: true)
            if !FileManager.default.fileExists(atPath: application.path) {
                NSAlert(error: error).runModal()
                NSApplication.shared.terminate(nil)
            }
        }
    }
    @objc func showSetup() {
        guard !busy else { return }
        do {
            if !FileManager.default.fileExists(atPath: destination.path) {
                _ = try installer.install(payload: application.appendingPathComponent("Contents/Resources/Extension"), destination: destination)
            }
        } catch { setStatus(error.localizedDescription, error: true); return }
        if setup == nil { setup = SetupWindow(version: version, folder: destination) }
        setup?.window.makeKeyAndOrderFront(nil)
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { !busy }
    func windowWillClose(_ notification: Notification) { NSApplication.shared.terminate(nil) }
}

// Wait for the running bundle to exit before launching the newly installed app.
func restartOrna(at url: URL, setup: Bool, updated: Bool = false) {
    let child = Process()
    child.executableURL = URL(fileURLWithPath: "/bin/sh")
    child.arguments = ["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open -n \"$2\" --args \"$3\"", "orna-restart",
                       String(ProcessInfo.processInfo.processIdentifier), url.path, setup ? "--setup" : updated ? "--updated" : "--show"]
    do {
        try child.run()
        NSApplication.shared.terminate(nil)
    } catch {
        let alert = NSAlert()
        alert.messageText = "Open Orna in Applications"
        alert.runModal()
        NSApplication.shared.terminate(nil)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
if let iconURL = Bundle.main.resourceURL?.appendingPathComponent("Extension/src/assets/icon-128.png"), let icon = NSImage(contentsOf: iconURL) {
    app.applicationIconImage = icon
}
do {
    let smoke = args.first == "--ui-smoke"
    let candidates = smoke && args.count == 2 ? [URL(fileURLWithPath: args[1])] : ExtensionInstaller.managerCandidates()
    let launch = try installer.managerLaunch(source: sourceApp, candidates: candidates)
    let target: URL
    let version: String
    switch launch {
    case .manage(let installed, let installedVersion):
        target = installed; version = installedVersion
    case .openInstalled(let installed):
        if smoke { throw InstallFailure(message: "Unexpected stale app during UI smoke.") }
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: installed, configuration: config) { _, error in
            DispatchQueue.main.async {
                if let error = error { NSAlert(error: error).runModal() }
                app.terminate(nil)
            }
        }
        app.run()
        exit(0)
    case .installRequired:
        if smoke { throw InstallFailure(message: "Manager installation not found.") }
        let alert = NSAlert()
        alert.messageText = "Install Orna first"
        alert.informativeText = "Open Orna Installer to install the application."
        alert.runModal()
        exit(0)
    }
    try installer.makeVisible(target)
    let manager = CompanionWindow(application: target, version: version)
    if smoke {
        guard manager.verifyUI() else { throw InstallFailure(message: "Missing or clipped manager controls") }
        print("PASS: resolved installed app and visible manager controls and menu")
        exit(0)
    }
    manager.window.makeKeyAndOrderFront(nil)
    if args.contains("--setup") || installer.needsBrowserSetup(at: destination) { manager.showSetup() }
    if args.contains("--updated") { manager.showUpdated() }
    else { manager.checkForUpdates() }
    withExtendedLifetime(manager) { app.run() }
} catch {
    if args.first == "--ui-smoke" { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
    NSAlert(error: error).runModal()
    exit(1)
}
