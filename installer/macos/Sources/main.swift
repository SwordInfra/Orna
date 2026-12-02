import AppKit
import Foundation

let destination = ExtensionInstaller.destination()
let installer = ExtensionInstaller()
let sourceApp = Bundle.main.bundleURL
let args = Array(CommandLine.arguments.dropFirst())
// Legacy host manifests may still point to this executable during upgrades.
if args.first?.hasPrefix("chrome-extension://") == true { exit(args.first == NativeActivation.origin ? NativeActivation.run() : 1) }
if args == ["--mode-only"] { print("manager"); exit(0) }

// Native controls retain macOS keyboard navigation and light/dark appearance.
private final class ManagerContent: NSView {
    override var isFlipped: Bool { true }
}
private let brandPurple = NSColor(srgbRed: 117/255.0, green: 65/255.0, blue: 187/255.0, alpha: 1)
private final class StudioWordmark: NSControl {
    override var isFlipped: Bool { false }
    private let mark = Bundle.main.url(forResource: "swordlab", withExtension: "png").flatMap { NSImage(contentsOf: $0) }
    override func draw(_ dirtyRect: NSRect) {
        let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let font = NSFont.systemFont(ofSize: 18, weight: .heavy)
        let attrs: [NSAttributedString.Key: Any] = [.font: font, .kern: -0.8]
        let sword = "Sword" as NSString, lab = "Lab" as NSString
        let sw = sword.size(withAttributes: attrs).width
        let lw = lab.size(withAttributes: attrs).width
        let x = (bounds.width - sw - lw - 29) / 2
        mark?.draw(in: NSRect(x: x, y: 2, width: 24, height: 24))
        // Use the same diagonal wordmark gradient as the website; only Sword is colored.
        let start = dark ? NSColor(srgbRed: 217/255.0, green: 187/255.0, blue: 246/255.0, alpha: 1) : brandPurple
        let end = dark ? NSColor(srgbRed: 168/255.0, green: 118/255.0, blue: 220/255.0, alpha: 1) : NSColor(srgbRed: 71/255.0, green: 33/255.0, blue: 146/255.0, alpha: 1)
        let pattern = NSImage(size: NSSize(width: max(1, sw), height: 24), flipped: false) { rect in
            NSGradient(starting: start, ending: end)?.draw(in: rect, angle: -45)
            return true
        }
        var swordAttrs = attrs
        swordAttrs[.foregroundColor] = NSColor(patternImage: pattern)
        sword.draw(at: NSPoint(x: x+29, y: 4), withAttributes: swordAttrs)
        var labAttrs = attrs
        labAttrs[.foregroundColor] = dark ? NSColor(srgbRed: 248/255.0, green: 243/255.0, blue: 253/255.0, alpha: 1) : NSColor(srgbRed: 48/255.0, green: 36/255.0, blue: 63/255.0, alpha: 1)
        lab.draw(at: NSPoint(x: x+29+sw, y: 4), withAttributes: labAttrs)
    }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); needsDisplay = true }
    override func mouseDown(with event: NSEvent) { NSWorkspace.shared.open(URL(string: "https://swordlab.dev/")!) }
}
final class CompanionWindow: NSObject, NSWindowDelegate {
    let window: NSWindow
    let application: URL
    let version: String
    private let status = NSTextField(labelWithString: "Checking for updates…")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let versionLabel = NSTextField(labelWithString: "")
    private let action = OrnaActionButton(title: "Check for updates", style: .primary)
    private let progress = NSProgressIndicator()
    private let advanced = NSButton(title: "Advanced", target: nil, action: nil)
    private let chevron = NSImageView()
    private let advancedCard = NSBox()
    private let footer = StudioWordmark(frame: .zero)
    private var advancedItems: [NSView] = []
    private var expanded = false
    private var browserLabels: [NSTextField] = []
    private var browserButtons: [NSButton] = []
    private var browserSetupButtons: [OrnaActionButton] = []
    private var browserStatuses: [InstallerBrowser: BrowserSetupState.Status] = [:]
    private let visibleBrowsers: [InstallerBrowser]
    private var browserOffset: CGFloat { CGFloat(44 * (2 - max(1, visibleBrowsers.count))) }
    private var releases: [UpdateRelease] = []
    private var busy = false
    private var setup: SetupWindow?
    private var timer: Timer?
    private var activationTarget: String?
    private var activationStarted = Date()
    private var activationRetry = false
    private let uninstallButton = OrnaActionButton(title: "Uninstall…", style: .destructive)

    init(application: URL, version: String) {
        self.application = application
        self.version = version
        let browsers = InstallerBrowser.allCases.filter { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0.bundleID) != nil }
        self.visibleBrowsers = browsers
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 442 - CGFloat(44 * (2 - max(1, browsers.count)))),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        window.title = "Orna"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = ManagerContent(frame: NSRect(x: 0, y: 0, width: 440, height: 442 - browserOffset))
        window.contentView = content
        func label(_ title: String, _ frame: NSRect, size: CGFloat = 13, bold: Bool = false) -> NSTextField {
            let text = NSTextField(labelWithString: title)
            text.font = .systemFont(ofSize: size, weight: bold ? .semibold : .regular)
            text.textColor = bold ? .labelColor : .secondaryLabelColor
            text.frame = frame
            content.addSubview(text)
            return text
        }
        func card(_ box: NSBox, _ frame: NSRect) {
            box.frame = frame; box.boxType = .custom; box.cornerRadius = 9
            box.fillColor = .controlBackgroundColor; box.borderColor = .separatorColor
            content.addSubview(box)
        }
        func separator(_ y: CGFloat, _ x: CGFloat = 38, _ width: CGFloat = 364) -> NSBox {
            let box = NSBox(frame: NSRect(x: x, y: y, width: width, height: 1))
            box.boxType = .separator; content.addSubview(box); return box
        }
        let icon = NSImageView(frame: NSRect(x: 24, y: 20, width: 54, height: 54))
        icon.image = NSApplication.shared.applicationIconImage
        icon.imageScaling = .scaleProportionallyUpOrDown
        content.addSubview(icon)
        _ = label("Orna", NSRect(x: 91, y: 23, width: 325, height: 30), size: 25, bold: true)
        versionLabel.frame = NSRect(x: 91, y: 55, width: 325, height: 20)
        versionLabel.textColor = .secondaryLabelColor
        versionLabel.font = .systemFont(ofSize: 12)
        content.addSubview(versionLabel)
        refreshVersion()
        _ = label("Software Update", NSRect(x: 24, y: 96, width: 392, height: 20), bold: true)
        card(NSBox(), NSRect(x: 24, y: 120, width: 392, height: 104))
        status.frame = NSRect(x: 38, y: 132, width: 364, height: 20)
        status.font = .systemFont(ofSize: 13, weight: .semibold)
        content.addSubview(status)
        detail.frame = NSRect(x: 38, y: 153, width: 364, height: 27)
        detail.font = .systemFont(ofSize: 11)
        detail.textColor = .secondaryLabelColor
        content.addSubview(detail)
        action.target = self; action.action = #selector(updateAction)
        action.frame = NSRect(x: 37, y: 180, width: 366, height: OrnaActionButton.primaryHeight)
        content.addSubview(action)
        progress.frame = NSRect(x: 40, y: 193, width: 360, height: 10)
        progress.style = .bar; progress.isIndeterminate = true; progress.isHidden = true
        content.addSubview(progress)
        _ = label("Browsers", NSRect(x: 24, y: 235, width: 392, height: 20), bold: true)
        card(NSBox(), NSRect(x: 24, y: 259, width: 392, height: 90 - browserOffset))
        if visibleBrowsers.isEmpty { _ = label("Install Chrome or Edge to use Orna.", NSRect(x: 38, y: 273, width: 364, height: 20), size: 12) }
        for (index, browser) in visibleBrowsers.enumerated() {
            let y = CGFloat(267 + 44 * index)
            let installed = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID)
            let browserIcon = NSImageView(frame: NSRect(x: 38, y: y+5, width: 27, height: 27))
            browserIcon.image = installed.map { NSWorkspace.shared.icon(forFile: $0.path) } ?? NSImage(systemSymbolName: "globe", accessibilityDescription: nil)
            browserIcon.imageScaling = .scaleProportionallyDown
            content.addSubview(browserIcon)
            _ = label(browser.name == "Chrome" ? "Google Chrome" : "Microsoft Edge",
                      NSRect(x: 77, y: y, width: 228, height: 17), size: 13, bold: true)
            browserLabels.append(label("Checking status…", NSRect(x: 77, y: y+18, width: 235, height: 17), size: 11))
            let manage = NSButton(title: "Manage", target: self, action: browser == .chrome ? #selector(openChrome) : #selector(openEdge))
            manage.bezelStyle = .inline; manage.contentTintColor = brandPurple
            manage.frame = NSRect(x: 325, y: y, width: 77, height: 32)
            manage.font = .systemFont(ofSize: 13, weight: .medium)
            manage.isEnabled = installed != nil
            browserButtons.append(manage)
            content.addSubview(manage)
            let configure = OrnaActionButton(title: "Set up", style: .primary, target: self, action: browser == .chrome ? #selector(openChrome) : #selector(openEdge))
            configure.frame = manage.frame
            browserSetupButtons.append(configure); content.addSubview(configure)
        }
        if visibleBrowsers.count > 1 { _ = separator(304) }
        card(advancedCard, NSRect(x: 24, y: 365 - browserOffset, width: 392, height: 40))
        advanced.target = self; advanced.action = #selector(toggleAdvanced)
        advanced.isBordered = false; advanced.alignment = .left
        advanced.font = .systemFont(ofSize: 13, weight: .medium)
        advanced.image = NSImage(systemSymbolName: "gearshape", accessibilityDescription: nil)
        advanced.imagePosition = .imageLeft
        advanced.frame = NSRect(x: 37, y: 370 - browserOffset, width: 366, height: 30)
        content.addSubview(advanced)
        chevron.frame = NSRect(x: 386, y: 379 - browserOffset, width: 12, height: 12)
        chevron.contentTintColor = .secondaryLabelColor
        content.addSubview(chevron)
        advancedItems.append(separator(405 - browserOffset))
        advancedItems.append(label("Uninstall Orna", NSRect(x: 38, y: 418 - browserOffset, width: 210, height: 18), bold: true))
        advancedItems.append(label("Remove Orna from this Mac.", NSRect(x: 38, y: 438 - browserOffset, width: 245, height: 18), size: 11))
        uninstallButton.target = self; uninstallButton.action = #selector(uninstall)
        uninstallButton.frame = NSRect(x: 281, y: 422 - browserOffset, width: 121, height: OrnaActionButton.secondaryHeight)
        content.addSubview(uninstallButton); advancedItems.append(uninstallButton)
        footer.frame = NSRect(x: 24, y: 410 - browserOffset, width: 392, height: 28)
        footer.setAccessibilityLabel("SwordLab website")
        footer.toolTip = "swordlab.dev"
        content.addSubview(footer)
        setExpanded(false, resize: false)
        configureMenu()
        refreshBrowserStatus()
        window.center()
    }
    private func setExpanded(_ value: Bool, resize: Bool = true, animate: Bool = true) {
        expanded = value
        advancedItems.forEach { $0.isHidden = !value }
        advancedCard.frame.size.height = value ? 100 : 40
        footer.frame.origin.y = (value ? 470 : 410) - browserOffset
        chevron.image = NSImage(systemSymbolName: value ? "chevron.down" : "chevron.right", accessibilityDescription: nil)
        advanced.setAccessibilityLabel(value ? "Advanced, expanded" : "Advanced, collapsed")
        if resize {
            let target = window.frameRect(forContentRect: NSRect(x: 0, y: 0, width: 440, height: (value ? 502 : 442) - browserOffset))
            var frame = window.frame
            frame.origin.y += frame.height - target.height
            frame.size.height = target.height
            window.setFrame(frame, display: true, animate: animate && window.isVisible)
        }
    }
    @objc private func toggleAdvanced() { setExpanded(!expanded) }
    private func configureMenu() {
        let menu = NSMenu()
        let root = NSMenuItem()
        menu.addItem(root)
        let items = NSMenu(title: "Orna")
        root.submenu = items
        let item = NSMenuItem(title: "Check for Updates…", action: #selector(checkForUpdates), keyEquivalent: "")
        item.target = self; items.addItem(item)
        items.addItem(.separator())
        items.addItem(withTitle: "Quit Orna", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        NSApplication.shared.mainMenu = menu
    }
    func verifyUI() -> Bool {
        guard let content = window.contentView else { return false }
        let collapsed = uninstallButton.isHidden && !advanced.isHidden && content.bounds.contains(advanced.frame) &&
            action.title == "Check for updates" && content.bounds.contains(action.frame) && !action.isHidden &&
            action.verifyRenderedHeight() &&
            !(NSApplication.shared.mainMenu?.items.first?.submenu?.items.map(\.title).contains("Uninstall Orna…") ?? true)
        captureNativeUISnapshots(content, name: "manager")
        setExpanded(true, animate: false)
        captureNativeUISnapshots(content, name: "manager-advanced")
        let open = !uninstallButton.isHidden && content.bounds.contains(uninstallButton.frame) && content.bounds.contains(footer.frame) && uninstallButton.verifyDestructiveRendering()
        setExpanded(false, animate: false)
        return collapsed && open && uninstallButton.isHidden && content.bounds.contains(footer.frame)
    }
    func monitorActivation() {
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.refreshBrowserStatus() }
        refreshBrowserStatus()
    }
    private func refreshBrowserStatus() {
        let running = NSWorkspace.shared.runningApplications
        var waiting = false, confirmed = 0, pendingLaunch = false
        var registered = 0
        for (index, browser) in visibleBrowsers.enumerated() {
            let live = running.contains { $0.bundleIdentifier == browser.bundleID }
            let setup = BrowserSetupState.inspect(browser, folder: destination, running: live)
            browserStatuses[browser] = setup
            browserLabels[index].stringValue = setup.summary
            browserLabels[index].textColor = setup.verified && setup.running ? .systemGreen : .secondaryLabelColor
            let title = setup.actionTitle
            browserButtons[index].isHidden = title != "Manage"
            browserSetupButtons[index].isHidden = title == "Manage"
            browserSetupButtons[index].title = title
            if setup.registration == .installed {
                registered += 1
                let oldProfileRunning = live && NativeActivation.reports(browser).contains {
                    Date().timeIntervalSince1970 - $0.seen < 90 && $0.version != setup.version
                }
                if setup.verified && !oldProfileRunning { confirmed += 1 }
                else if live { waiting = true }
                else { pendingLaunch = true }
            }
        }
        guard let target = activationTarget else { return }
        if waiting && Date().timeIntervalSince(activationStarted) < 200 {
            setStatus("Activating update…", detail: "Waiting for browser version confirmation.")
            return
        }
        activationTarget = nil
        activationRetry = waiting
        action.title = waiting ? "Retry activation" : "Check for updates"
        progress.stopAnimation(nil); progress.isHidden = true; action.isHidden = false; action.isEnabled = true
        uninstallButton.isEnabled = true; busy = false
        if waiting {
            setStatus("Activation not confirmed", detail: "Open Activate if the browser still shows an old version.")
        } else if registered == 0 {
            setStatus("Update installed", detail: "Set up a browser to start using Orna.")
        } else if pendingLaunch || confirmed == 0 {
            setStatus("Update installed", detail: "Version " + target + " will activate on next launch.")
        } else {
            setStatus("Update complete", detail: "Orna " + target + " is active.", success: true)
        }
    }
    private func waitForActivation() {
        refreshVersion()
        guard let disk = try? installer.manifest(at: destination).version else { return }
        activationTarget = disk; activationStarted = Date(); activationRetry = false
        action.isHidden = true; progress.isHidden = false; progress.startAnimation(nil)
        busy = true; uninstallButton.isEnabled = false
        refreshBrowserStatus()
    }
    @objc func checkForUpdates() {
        guard !busy else { return }
        releases = []; activationRetry = false
        action.title = "Check for updates"
        updateAction()
    }
    private func setStatus(_ message: String, detail explanation: String = "", error: Bool = false, success: Bool = false) {
        status.stringValue = message
        detail.stringValue = explanation
        status.textColor = error ? .systemRed : success ? .systemGreen : .labelColor
    }
    private func refreshVersion() {
        versionLabel.stringValue = "Extension \((try? installer.manifest(at: destination).version) ?? "not installed") · App \(version)"
    }
    func showUpdated() {
        waitForActivation()
    }
    @objc func updateAction() {
        guard !busy else { return }
        if activationRetry {
            do {
                let disk = try installer.manifest(at: destination).version
                try NativeActivation.requestRetry(version: disk)
                waitForActivation()
            } catch { setStatus("Could not retry activation", detail: error.localizedDescription, error: true) }
            return
        }
        busy = true
        action.isEnabled = false
        uninstallButton.isEnabled = false
        let selected = releases
        action.isHidden = true; progress.isHidden = false; progress.startAnimation(nil)
        setStatus(selected.isEmpty ? "Checking for updates…" : "Downloading and installing…")
        let installedApp = application
        let installedVersion = version
        Task { @MainActor [weak self] in
            guard let self = self else { return }
            defer {
                if self.activationTarget == nil {
                    self.busy = false
                    self.action.isEnabled = true; self.action.isHidden = false
                    self.progress.stopAnimation(nil); self.progress.isHidden = true
                    self.uninstallButton.isEnabled = true
                }
            }
            do {
                let client = try UpdateClient()
                let key = try installer.applicationKey(at: installedApp)
                if !selected.isEmpty {
                    // Update the extension first; a native-only update never touches it.
                    for item in selected where item.kind == .extensionPackage {
                        _ = try await Task.detached(priority: .userInitiated) {
                            try await client.installExtension(item, extensionFolder: destination, expectedKey: key)
                        }.value
                    }
                    self.releases = []
                    self.action.title = "Check for updates"
                    if let native = selected.first(where: { $0.kind == .installer }) {
                        _ = try await Task.detached(priority: .userInitiated) {
                            try await client.install(native, installedApp: installedApp, extensionFolder: destination)
                        }.value
                        restartOrna(at: installedApp, setup: false, updated: true)
                    } else {
                        self.waitForActivation()
                    }
                } else {
                    let current = try? installer.manifest(at: destination)
                    let extensionRelease = try await client.check(kind: .extensionPackage)
                    let nativeRelease = try await client.check(kind: .installer)
                    var available: [UpdateRelease] = []
                    if current == nil || installer.compare(extensionRelease.version, current!.version) > 0 { available.append(extensionRelease) }
                    if installer.compare(nativeRelease.version, installedVersion) > 0 { available.append(nativeRelease) }
                    self.releases = available
                    self.action.title = available.isEmpty ? "Check for updates" : "Update now"
                    let descriptions = available.map { ($0.kind == .installer ? "App " : "Extension ") + $0.version }
                    if available.isEmpty {
                        self.setStatus("You're up to date", detail: "You have the latest version of Orna.", success: true)
                    } else {
                        self.setStatus(descriptions.joined(separator: " · ") + " available", detail: "Download and install the latest version.")
                    }
                }
            } catch {
                self.setStatus("Update failed", detail: error.localizedDescription, error: true)
            }
        }
    }
    private func openBrowser(_ browser: InstallerBrowser) {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID) else { return }
        NSWorkspace.shared.open([browser.extensionsURL], withApplicationAt: url, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            if error != nil { DispatchQueue.main.async { self.setStatus("Could not open \(browser.name).", error: true) } }
        }
    }
    @objc func openChrome() { manageBrowser(.chrome) }
    @objc func openEdge() { manageBrowser(.edge) }
    private func manageBrowser(_ browser: InstallerBrowser) {
        refreshBrowserStatus()
        if browserStatuses[browser]?.verified == true { openBrowser(browser) }
        else { showSetup(preferred: browser) }
    }
    @objc func uninstall() {
        guard !busy else { return }
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "Uninstall Orna?"
        alert.informativeText = "This will remove Orna from your Mac. Local reading history and cloud records will not be deleted."
        let cancel = alert.addButton(withTitle: "Cancel")
        cancel.keyEquivalent = "\r"
        let remove = alert.addButton(withTitle: "Uninstall")
        remove.hasDestructiveAction = true
        remove.keyEquivalent = ""
        let checkbox = NSButton(checkboxWithTitle: "Also remove browser extension files", target: nil, action: nil)
        checkbox.state = .off
        checkbox.frame = NSRect(x: 0, y: 28, width: 340, height: 24)
        let warning = NSTextField(wrappingLabelWithString: "Removing the extension separately in your browser may delete local reading records.")
        warning.font = .systemFont(ofSize: 11); warning.textColor = .secondaryLabelColor
        warning.frame = NSRect(x: 0, y: 0, width: 340, height: 27)
        let accessory = NSView(frame: NSRect(x: 0, y: 0, width: 340, height: 52))
        accessory.addSubview(checkbox); accessory.addSubview(warning)
        alert.accessoryView = accessory
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self = self, response == .alertSecondButtonReturn else { return }
            do {
                try installer.uninstall(application: self.application, extensionFolder: destination, removeExtension: checkbox.state == .on)
                if checkbox.state == .on { NativeActivation.unregister(application: self.application) }
                NSApplication.shared.terminate(nil)
            } catch {
                self.setStatus("Could not uninstall", detail: error.localizedDescription, error: true)
            }
        }
    }
    func showSetup(preferred: InstallerBrowser? = nil) {
        guard !busy || activationTarget != nil else { return }
        if !FileManager.default.fileExists(atPath: destination.path) {
            setStatus("Check for updates to download the extension."); return
        }
        guard let manifest = try? installer.manifest(at: destination) else { setStatus("Check for updates to download the extension."); return }
        if let existing = setup, existing.window.isVisible { existing.present(); return }
        do { try NativeActivation.register(application: application, browsers: visibleBrowsers) }
        catch { setStatus("Browser connection unavailable", detail: error.localizedDescription, error: true) }
        setup = SetupWindow(version: manifest.version, folder: destination, preferred: preferred,
                            onDone: { [weak self] in self?.refreshBrowserStatus() },
                            onLater: { [weak self] in self?.refreshBrowserStatus() },
                            onDismiss: { [weak self] in self?.refreshBrowserStatus() })
        setup?.present()
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { !busy || activationTarget != nil }
    func windowWillClose(_ notification: Notification) { timer?.invalidate(); NSApplication.shared.terminate(nil) }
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
        manager.window.makeKeyAndOrderFront(nil)
        guard manager.verifyUI() else { throw InstallFailure(message: "Missing or clipped manager controls") }
        print("PASS: resolved installed app and visible manager controls and menu")
        exit(0)
    }
    do { try NativeActivation.register(application: target, browsers: InstallerBrowser.allCases.filter { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0.bundleID) != nil }) } catch { NSLog("Orna native activation registration failed: \(error.localizedDescription)") }
    manager.monitorActivation()
    manager.window.makeKeyAndOrderFront(nil)
    if args.contains("--setup") { manager.showSetup() }
    if args.contains("--updated") { manager.showUpdated() }
    else { manager.checkForUpdates() }
    withExtendedLifetime(manager) { app.run() }
} catch {
    if args.first == "--ui-smoke" { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
    NSAlert(error: error).runModal()
    exit(1)
}
