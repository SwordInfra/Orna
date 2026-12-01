import AppKit
import Foundation

let installer = ExtensionInstaller()
let source = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/Orna.app")
let args = Array(CommandLine.arguments.dropFirst())

func deploy(application: URL, extensionFolder: URL, intent: InstallIntent) async throws -> String {
    let key = try installer.applicationKey(at: source)
    if intent == .update, let existing = try? installer.manifest(at: extensionFolder), existing.key == key {
        try installer.installApplication(companion: source, destination: application, extensionFolder: extensionFolder)
        return existing.version
    }
    guard let bundle = Bundle(url: source) else { throw InstallFailure(message: "Invalid Orna application.") }
    let client = try UpdateClient(bundle: bundle)
    let release = try await client.check(kind: .extensionPackage)
    return try await client.installExtension(release, extensionFolder: extensionFolder, expectedKey: key,
                                             companion: source, applicationDestination: application)
}

if args.count == 3 && args[0] == "--status-only" {
    do {
        let intent = try installer.intent(incoming: installer.applicationVersion(at: source), key: installer.applicationKey(at: source), application: URL(fileURLWithPath: args[1]), extensionFolder: URL(fileURLWithPath: args[2]))
        print(intent.rawValue)
        exit(0)
    } catch { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
}

#if ORNA_PREVIEW
// The preview binary exercises the real production download/install path in CI.
// Production builds expose no fixture or smoke installation switches.
if args.count == 3 && args[0] == "--online-smoke" {
    let target = URL(fileURLWithPath: args[1])
    let folder = URL(fileURLWithPath: args[2])
    Task.detached {
        do {
            let version = try await deploy(application: target, extensionFolder: folder, intent: .install)
            print("PASS: online installation of extension " + version)
            exit(0)
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            exit(1)
        }
    }
    dispatchMain()
}
#endif

final class InstallerWindow: NSObject, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 374),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let target: URL
    let folder: URL
    let nativeVersion: String
    let distributionKey: String
    private let heading = NSTextField(labelWithString: "")
    private let version = NSTextField(labelWithString: "")
    private let status = NSTextField(wrappingLabelWithString: "")
    private let primary = OrnaActionButton(title: "", style: .primary)
    private let secondary = NSButton(title: "Cancel", target: nil, action: nil)
    private let progress = NSProgressIndicator()
    private let information = NSBox()
    private let extensionVersion = NSTextField(labelWithString: "Latest available")
    private var informationItems: [NSView] = []
    private var browserItems: [NSView] = []
    private let purple = NSColor(srgbRed: 117/255.0, green: 65/255.0, blue: 187/255.0, alpha: 1)
    private var releaseVersion: String?
    private var intent: InstallIntent = .blocked
    private var busy = false
    private var complete = false
    private var showSetup = false
    private var installedUpdate = false
    private var setup: SetupWindow?
    init(target: URL, nativeVersion: String, distributionKey: String, folder: URL = ExtensionInstaller.destination()) {
        self.folder = folder
        self.target = target
        self.nativeVersion = nativeVersion
        self.distributionKey = distributionKey
        super.init()
        window.title = "Orna Installer"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 374))
        window.contentView = content
        let icon = NSImageView(frame: NSRect(x: 164, y: 270, width: 72, height: 72))
        icon.image = NSApplication.shared.applicationIconImage
        icon.imageScaling = .scaleProportionallyUpOrDown
        content.addSubview(icon)
        heading.frame = NSRect(x: 20, y: 228, width: 360, height: 34)
        heading.font = .systemFont(ofSize: 25, weight: .semibold)
        heading.alignment = .center
        content.addSubview(heading)
        version.frame = NSRect(x: 20, y: 203, width: 360, height: 20)
        version.font = .systemFont(ofSize: 13)
        version.textColor = .secondaryLabelColor
        version.alignment = .center
        content.addSubview(version)
        func card(_ box: NSBox, frame: NSRect) {
            box.frame = frame; box.boxType = .custom; box.cornerRadius = 9
            box.fillColor = .controlBackgroundColor; box.borderColor = .separatorColor
            content.addSubview(box)
        }
        func label(_ title: String, frame: NSRect, right: Bool = false, medium: Bool = false) -> NSTextField {
            let field = NSTextField(labelWithString: title)
            field.font = .systemFont(ofSize: 12, weight: medium ? .medium : .regular)
            field.textColor = medium ? .labelColor : .secondaryLabelColor
            field.alignment = right ? .right : .left
            field.frame = frame; content.addSubview(field); return field
        }
        card(information, frame: NSRect(x: 32, y: 129, width: 336, height: 70))
        informationItems.append(information)
        informationItems.append(label("Extension", frame: NSRect(x: 46, y: 171, width: 135, height: 18)))
        extensionVersion.frame = NSRect(x: 175, y: 171, width: 179, height: 18)
        extensionVersion.alignment = .right
        extensionVersion.font = .systemFont(ofSize: 12, weight: .medium)
        content.addSubview(extensionVersion); informationItems.append(extensionVersion)
        let separator = NSBox(frame: NSRect(x: 46, y: 164, width: 308, height: 1))
        separator.boxType = .separator
        content.addSubview(separator); informationItems.append(separator)
        informationItems.append(label("Install to", frame: NSRect(x: 46, y: 141, width: 120, height: 18)))
        informationItems.append(label(target.path.hasPrefix("/Applications/") ? "Applications" : "Your Applications", frame: NSRect(x: 166, y: 141, width: 188, height: 18), right: true, medium: true))
        for (index, browser) in InstallerBrowser.allCases.enumerated() {
            let y = CGFloat(162 - index * 39)
            let box = NSBox()
            card(box, frame: NSRect(x: 32, y: y, width: 336, height: 35)); browserItems.append(box)
            let application = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID)
            let icon = NSImageView(frame: NSRect(x: 44, y: y+7, width: 22, height: 22))
            icon.image = application.map { NSWorkspace.shared.icon(forFile: $0.path) } ?? NSImage(systemSymbolName: "globe", accessibilityDescription: nil)
            content.addSubview(icon); browserItems.append(icon)
            browserItems.append(label(browser == .chrome ? "Google Chrome" : "Microsoft Edge", frame: NSRect(x: 77, y: y+9, width: 195, height: 18), medium: true))
            let button = NSButton(title: "Set up", target: self, action: browser == .chrome ? #selector(setupChrome) : #selector(setupEdge))
            button.bezelStyle = .inline; button.contentTintColor = purple
            button.frame = NSRect(x: 281, y: y+2, width: 73, height: 32)
            button.font = .systemFont(ofSize: 13, weight: .medium)
            button.isEnabled = application != nil
            content.addSubview(button); browserItems.append(button)
        }
        browserItems.forEach { $0.isHidden = true }
        status.frame = NSRect(x: 32, y: 88, width: 336, height: 38)
        status.alignment = .center
        status.font = .systemFont(ofSize: 12)
        status.textColor = .secondaryLabelColor
        content.addSubview(status)
        progress.frame = NSRect(x: 32, y: 86, width: 336, height: 10)
        progress.style = .bar
        progress.isIndeterminate = true
        progress.isHidden = true
        content.addSubview(progress)
        primary.frame = NSRect(x: 32, y: 46, width: 336, height: OrnaActionButton.primaryHeight)
        primary.target = self
        primary.action = #selector(performAction)
        primary.keyEquivalent = "\r"
        content.addSubview(primary)
        secondary.frame = NSRect(x: 150, y: 10, width: 100, height: 28)
        secondary.bezelStyle = .inline
        secondary.target = self
        secondary.action = #selector(close)
        secondary.keyEquivalent = "\u{1b}"
        content.addSubview(secondary)
        refresh()
        window.center()
        // The DMG intentionally contains no extension; get the signed release
        // version for display without downloading or installing the payload.
        Task { @MainActor [weak self] in
            guard let self = self, let bundle = Bundle(url: source),
                  let client = try? UpdateClient(bundle: bundle),
                  let release = try? await client.check(kind: .extensionPackage) else { return }
            self.releaseVersion = release.version
            if !self.busy && !self.complete { self.refresh() }
        }
    }
    private func refresh() {
        do {
            secondary.title = "Cancel"
            intent = try installer.intent(incoming: nativeVersion, key: distributionKey, application: target, extensionFolder: folder)
            version.stringValue = "A simple yet powerful browser-native reader."
            extensionVersion.stringValue = releaseVersion ?? "Latest available"
            informationItems.forEach { $0.isHidden = false }
            browserItems.forEach { $0.isHidden = true }
            primary.isEnabled = true
            status.stringValue = ""
            status.textColor = .secondaryLabelColor
            switch intent {
            case .install: heading.stringValue = "Install Orna"; primary.title = "Install"
            case .update:
                heading.stringValue = "Update Orna"; primary.title = "Update"
                version.stringValue = "\(try installer.applicationVersion(at: target)) → \(nativeVersion) (installer)"
            case .open:
                heading.stringValue = "Orna is installed"; primary.title = "Open Orna"; secondary.title = "Done"
                extensionVersion.stringValue = (try? installer.manifest(at: folder).version) ?? "Installed"
            case .newer:
                heading.stringValue = "Newer version installed"; primary.title = "Open Orna"; secondary.title = "Done"
                version.stringValue = "Installed \(try installer.applicationVersion(at: target))"
            case .repair:
                heading.stringValue = "Repair Orna"; primary.title = "Repair"
            case .blocked:
                heading.stringValue = "Newer version installed"; primary.title = "Install"; primary.isEnabled = false
                status.stringValue = "Download the latest installer to continue."
            }
        } catch {
            intent = .blocked
            heading.stringValue = "Installation unavailable"; primary.title = "Install"; primary.isEnabled = false
            status.stringValue = error.localizedDescription; status.textColor = .systemRed
        }
    }
    private func openManager(skipSetup: Bool = false) {
        guard !busy else { return }
        busy = true
        primary.isEnabled = false
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        if skipSetup { config.arguments = ["--skip-setup"] }
        else if installer.needsBrowserSetup(at: folder) { config.arguments = ["--setup"] }
        else if installedUpdate { config.arguments = ["--updated"] }
        NSWorkspace.shared.openApplication(at: target, configuration: config) { _, error in
            DispatchQueue.main.async {
                if let error = error {
                    self.busy = false; self.primary.isEnabled = true
                    self.status.stringValue = error.localizedDescription; self.status.textColor = .systemRed
                } else { NSApplication.shared.terminate(nil) }
            }
        }
    }
    private func presentSetup(browser: InstallerBrowser? = nil) {
        if setup == nil {
            setup = SetupWindow(version: (try? installer.manifest(at: folder).version) ?? "", folder: folder) { [weak self] in
                self?.openManager()
            }
        }
        setup?.window.makeKeyAndOrderFront(nil)
        if let browser = browser { setup?.open(browser) }
    }
    @objc private func setupChrome() { presentSetup(browser: .chrome) }
    @objc private func setupEdge() { presentSetup(browser: .edge) }
    private func finishInstallation(_ installed: String, configure: Bool) {
        complete = true
        showSetup = configure
        installedUpdate = !configure
        heading.stringValue = configure ? "Connect your browser" : "Orna is installed"
        version.stringValue = configure ? "Add Orna to your preferred browser." : "Everything is ready."
        status.stringValue = ""
        status.textColor = .secondaryLabelColor
        extensionVersion.stringValue = installed
        informationItems.forEach { $0.isHidden = configure }
        browserItems.forEach { $0.isHidden = !configure }
        primary.title = configure ? "Continue" : "Open Orna"
        primary.isEnabled = true
        secondary.title = configure ? "Set up later" : "Done"
    }
    #if ORNA_PREVIEW
    func verifyFirstInstallUI(payload: URL) throws -> Bool {
        guard intent == .install else { throw InstallFailure(message: "Expected first-install intent, found \(intent).") }
        if let content = window.contentView { captureNativeUISnapshots(content, name: "installer") }
        guard primary.verifyRenderedHeight() else { throw InstallFailure(message: "Installer primary button failed rendered-height verification.") }
        let configure = installer.shouldPresentBrowserSetup(intent: intent, folder: folder)
        let installed = try installer.install(payload: payload, destination: folder, companion: source, applicationDestination: target)
        finishInstallation(installed, configure: configure)
        guard primary.title == "Continue", primary.isEnabled, primary.verifyRenderedHeight(), secondary.title == "Set up later",
              browserItems.allSatisfy({ !$0.isHidden }), informationItems.allSatisfy({ $0.isHidden }) else { return false }
        if let content = window.contentView { captureNativeUISnapshots(content, name: "installer-browser-selection") }
        presentSetup()
        return setup?.window.isVisible == true && setup?.verifyUI() == true
    }
    #endif
    @objc private func performAction() {
        guard !busy else { return }
        if complete && showSetup { presentSetup(); return }
        if !complete { refresh() }
        if complete || intent == .open || intent == .newer {
            openManager()
            return
        }
        guard primary.isEnabled, [.install, .update, .repair].contains(intent) else { return }
        if !NSRunningApplication.runningApplications(withBundleIdentifier: ExtensionInstaller.applicationID).isEmpty {
            status.stringValue = "Quit Orna, then try again."
            status.textColor = .systemRed
            return
        }
        showSetup = installer.shouldPresentBrowserSetup(intent: intent, folder: folder)
        let target = self.target, folder = self.folder
        busy = true
        heading.stringValue = intent == .update ? "Updating Orna…" : "Installing Orna…"
        version.stringValue = "Downloading and verifying Orna"
        status.stringValue = "Installing browser extension"
        informationItems.forEach { $0.isHidden = true }
        browserItems.forEach { $0.isHidden = true }
        primary.title = "Installing…"
        secondary.title = "Please keep this window open"
        secondary.frame = NSRect(x: 75, y: 10, width: 250, height: 28)
        progress.isHidden = false
        progress.startAnimation(nil)
        primary.isEnabled = false
        secondary.isEnabled = false
        let operation = intent
        Task { @MainActor in
            let result: Result<String, Error>
            do { result = .success(try await Task.detached(priority: .userInitiated) {
                try await deploy(application: target, extensionFolder: folder, intent: operation)
            }.value) } catch { result = .failure(error) }
            do {
                self.busy = false
                self.progress.stopAnimation(nil); self.progress.isHidden = true
                self.secondary.isEnabled = true
                self.secondary.frame = NSRect(x: 125, y: 10, width: 150, height: 28)
                switch result {
                case .success(let installed):
                    self.finishInstallation(installed, configure: self.showSetup)
                case .failure(let error):
                    self.refresh()
                    self.status.stringValue = error.localizedDescription
                    self.status.textColor = .systemRed
                }
            }
        }
    }
    @objc private func close() {
        guard !busy else { return }
        if complete && showSetup { openManager(skipSetup: true) }
        else { NSApplication.shared.terminate(nil) }
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { !busy }
    func windowWillClose(_ notification: Notification) { NSApplication.shared.terminate(nil) }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
do {
    let nativeVersion = try installer.applicationVersion(at: source)
    let distributionKey = try installer.applicationKey(at: source)
    #if ORNA_PREVIEW
    if args.count == 4 && args[0] == "--setup-smoke" {
        let target = URL(fileURLWithPath: args[1])
        let folder = URL(fileURLWithPath: args[2])
        let controller = InstallerWindow(target: target, nativeVersion: nativeVersion, distributionKey: distributionKey, folder: folder)
        controller.window.makeKeyAndOrderFront(nil)
        guard try controller.verifyFirstInstallUI(payload: URL(fileURLWithPath: args[3])) else { throw InstallFailure(message: "Missing first-install browser setup window or drag source.") }
        print("PASS: first-install completion displays browser setup and drag source")
        exit(0)
    }
    #endif
    let target = try ExtensionInstaller.applicationDestination()
    let controller = InstallerWindow(target: target, nativeVersion: nativeVersion, distributionKey: distributionKey)
    controller.window.makeKeyAndOrderFront(nil)
    withExtendedLifetime(controller) { app.run() }
} catch {
    if args.first == "--setup-smoke" { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
    NSAlert(error: error).runModal(); exit(1)
}
