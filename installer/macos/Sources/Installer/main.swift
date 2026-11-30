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
    private let primary = NSButton(title: "", target: nil, action: nil)
    private let secondary = NSButton(title: "Cancel", target: nil, action: nil)
    private let progress = NSProgressIndicator()
    private var intent: InstallIntent = .blocked
    private var busy = false
    private var complete = false
    private var showSetup = false
    private var needsReload = false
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
        let location = NSBox(frame: NSRect(x: 32, y: 145, width: 336, height: 44))
        location.boxType = .custom
        location.cornerRadius = 9
        location.fillColor = .controlBackgroundColor
        location.borderColor = .separatorColor
        location.contentViewMargins = .zero
        content.addSubview(location)
        let folderIcon = NSImageView(frame: NSRect(x: 12, y: 10, width: 24, height: 24))
        folderIcon.image = NSImage(systemSymbolName: "folder", accessibilityDescription: nil)
        folderIcon.contentTintColor = .systemPurple
        location.contentView?.addSubview(folderIcon)
        let locationLabel = NSTextField(labelWithString: target.path.hasPrefix("/Applications/") ? "Applications" : "Your Applications")
        locationLabel.frame = NSRect(x: 44, y: 12, width: 274, height: 20)
        location.contentView?.addSubview(locationLabel)
        status.frame = NSRect(x: 32, y: 96, width: 336, height: 43)
        status.alignment = .center
        status.font = .systemFont(ofSize: 12)
        status.textColor = .secondaryLabelColor
        content.addSubview(status)
        progress.frame = NSRect(x: 32, y: 86, width: 336, height: 10)
        progress.style = .bar
        progress.isIndeterminate = true
        progress.isHidden = true
        content.addSubview(progress)
        primary.frame = NSRect(x: 32, y: 48, width: 336, height: 34)
        primary.bezelStyle = .rounded
        primary.bezelColor = NSColor(srgbRed: 0.44, green: 0.31, blue: 0.79, alpha: 1)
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
    }
    private func refresh() {
        do {
            secondary.title = "Cancel"
            intent = try installer.intent(incoming: nativeVersion, key: distributionKey, application: target, extensionFolder: folder)
            version.stringValue = "Downloads the latest Orna extension"
            primary.isEnabled = true
            status.stringValue = ""
            status.textColor = .secondaryLabelColor
            switch intent {
            case .install: heading.stringValue = "Install Orna"; primary.title = "Install"
            case .update:
                heading.stringValue = "Update Orna"; primary.title = "Update"
                version.stringValue = "\(try installer.applicationVersion(at: target)) → \(nativeVersion) (installer)"
            case .open:
                heading.stringValue = "Already installed"; primary.title = "Open Orna"; secondary.title = "Done"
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
    private func openManager() {
        guard !busy else { return }
        busy = true
        primary.isEnabled = false
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        if installer.needsBrowserSetup(at: folder) { config.arguments = ["--setup"] }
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
    private func presentSetup() {
        if setup == nil {
            setup = SetupWindow(version: (try? installer.manifest(at: folder).version) ?? "", folder: folder) { [weak self] in
                self?.openManager()
            }
        }
        setup?.window.makeKeyAndOrderFront(nil)
    }
    private func finishInstallation(_ installed: String, configure: Bool) {
        complete = true
        showSetup = configure
        needsReload = !configure
        installedUpdate = needsReload
        heading.stringValue = configure ? "Set up your browser" : "Installation complete"
        version.stringValue = "Orna \(installed)"
        status.stringValue = configure ? "Enable Developer mode and drag Orna into your browser." : "Reload Orna to finish the update."
        status.textColor = .secondaryLabelColor
        primary.title = configure ? "Set up browser" : "Reload Browser Extension"
        primary.isEnabled = true
        secondary.title = "Open Orna"
        if configure { presentSetup() }
    }
    #if ORNA_PREVIEW
    func verifyFirstInstallUI(payload: URL) throws -> Bool {
        guard intent == .install else { throw InstallFailure(message: "Expected a first installation.") }
        let configure = installer.shouldPresentBrowserSetup(intent: intent, folder: folder)
        let installed = try installer.install(payload: payload, destination: folder, companion: source, applicationDestination: target)
        finishInstallation(installed, configure: configure)
        return primary.title == "Set up browser" && primary.isEnabled &&
            setup?.window.isVisible == true && setup?.verifyUI() == true
    }
    #endif
    @objc private func performAction() {
        guard !busy else { return }
        if complete && showSetup { presentSetup(); return }
        if complete && needsReload { BrowserReload.open(); return }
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
        status.stringValue = ""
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
        if complete { openManager() }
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
