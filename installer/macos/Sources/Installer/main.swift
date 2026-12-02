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

// Web setup prepares the same fixed directory and independent host. It
// deliberately never launches Orna.app or changes browser preferences.
func prepareWebSetup(application: URL, folder: URL, home: URL = FileManager.default.homeDirectoryForCurrentUser,
                     install: (URL, URL, InstallIntent) async throws -> String = deploy) async throws -> String {
    let nativeVersion = try installer.applicationVersion(at: source)
    let key = try installer.applicationKey(at: source)
    let intent = try installer.intent(incoming: nativeVersion, key: key, application: application, extensionFolder: folder)
    if [.install, .update, .repair].contains(intent) {
        guard NSRunningApplication.runningApplications(withBundleIdentifier: ExtensionInstaller.applicationID).isEmpty else {
            throw InstallFailure(message: "Quit Orna, then try again.")
        }
        _ = try await install(application, folder, intent)
    } else if intent != .open && intent != .newer {
        throw InstallFailure(message: "Download the latest setup tool to continue.")
    }
    let installed = try installer.manifest(at: folder)
    guard installed.key == key else { throw InstallFailure(message: "Invalid installed extension.") }
    try NativeActivation.register(application: application, home: home)
    return installed.version
}

#if ORNA_PREVIEW
if args.count == 3 && args[0] == "--web-setup-smoke" {
    let home = URL(fileURLWithPath: args[1])
    let folder = ExtensionInstaller.destination(in: home)
    let application = home.appendingPathComponent("Applications/Orna.app")
    let payload = URL(fileURLWithPath: args[2])
    Task.detached {
        do {
            let version = try await prepareWebSetup(application: application, folder: folder, home: home, install: { app, ext, _ in
                try installer.install(payload: payload, destination: ext, companion: source, applicationDestination: app)
            })
            let again = try await prepareWebSetup(application: application, folder: folder, home: home, install: { _, _, _ in
                throw InstallFailure(message: "Setup must not reinstall an existing release.")
            })
            guard version == again else { throw InstallFailure(message: "Unexpected setup version.") }
            print("PASS: web setup, independent host registration and idempotent preparation " + version)
            exit(0)
        } catch { fputs("\(error.localizedDescription)\n", stderr); exit(1) }
    }
    dispatchMain()
}
#endif

final class WebSetupWindow: NSObject, NSWindowDelegate {
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 235),
                                  styleMask: [.titled, .closable], backing: .buffered, defer: false)
    private let heading = NSTextField(labelWithString: "Prepare Orna")
    private let status = NSTextField(wrappingLabelWithString: "Install the browser files and update helper, then return to your browser.")
    private let primary = OrnaActionButton(title: "Prepare", style: .primary)
    private let progress = NSProgressIndicator()
    private var busy = false
    private var finished = false
    private let folder = ExtensionInstaller.destination()
    override init() {
        super.init()
        window.title = "Orna Setup"
        window.delegate = self
        window.isReleasedWhenClosed = false
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 235))
        window.contentView = content
        heading.frame = NSRect(x: 24, y: 168, width: 352, height: 30)
        heading.font = .systemFont(ofSize: 23, weight: .semibold)
        heading.alignment = .center
        content.addSubview(heading)
        status.frame = NSRect(x: 28, y: 105, width: 344, height: 52)
        status.alignment = .center
        status.font = .systemFont(ofSize: 13)
        content.addSubview(status)
        progress.frame = NSRect(x: 32, y: 89, width: 336, height: 10)
        progress.style = .bar
        progress.isIndeterminate = true
        progress.isHidden = true
        content.addSubview(progress)
        primary.frame = NSRect(x: 32, y: 39, width: 336, height: OrnaActionButton.primaryHeight)
        primary.target = self
        primary.action = #selector(performAction)
        primary.keyEquivalent = "\r"
        content.addSubview(primary)
        content.addSubview(StudioWordmark(frame: NSRect(x: 32, y: 5, width: 336, height: 28)))
        window.center()
    }
    func present() { window.makeKeyAndOrderFront(nil) }
    @objc private func performAction() {
        guard !busy else { return }
        if finished {
            NSWorkspace.shared.activateFileViewerSelecting([folder])
            NSApplication.shared.terminate(nil)
            return
        }
        busy = true
        primary.isEnabled = false
        primary.title = "Preparing…"
        status.stringValue = "Downloading and verifying Orna…"
        status.textColor = .secondaryLabelColor
        progress.isHidden = false
        progress.startAnimation(nil)
        Task { @MainActor in
            do {
                let target = try ExtensionInstaller.applicationDestination()
                let folder = self.folder
                _ = try await Task.detached(priority: .userInitiated) {
                    try await prepareWebSetup(application: target, folder: folder)
                }.value
                finished = true
                heading.stringValue = "Orna is prepared"
                status.stringValue = "Return to the Install page to finish browser setup."
                primary.title = "Show extension folder"
            } catch {
                heading.stringValue = "Preparation failed"
                status.stringValue = error.localizedDescription
                status.textColor = .systemRed
                primary.title = "Retry"
            }
            busy = false
            progress.stopAnimation(nil)
            progress.isHidden = true
            primary.isEnabled = true
        }
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { !busy }
    func windowWillClose(_ notification: Notification) { NSApplication.shared.terminate(nil) }
}

final class InstallerWindow: NSObject, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 400, height: 408),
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
    private var releaseVersion: String?
    private var intent: InstallIntent = .blocked
    private var busy = false
    private var complete = false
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
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 408))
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
        for view in content.subviews { view.frame.origin.y += 34 }
        content.addSubview(StudioWordmark(frame: NSRect(x: 32, y: 4, width: 336, height: 28)))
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
            if (intent == .open || intent == .newer) && needsBrowserSetup() {
                primary.title = "Set up browsers"; secondary.title = "Cancel"
                status.stringValue = "Browser setup is not complete."
            }
        } catch {
            intent = .blocked
            heading.stringValue = "Installation unavailable"; primary.title = "Install"; primary.isEnabled = false
            status.stringValue = error.localizedDescription; status.textColor = .systemRed
        }
    }
    private func openManager() {
        guard !busy, setup?.window.isVisible != true else { return }
        busy = true
        primary.isEnabled = false
        let config = NSWorkspace.OpenConfiguration()
        config.activates = true
        if installedUpdate { config.arguments = ["--updated"] }
        NSWorkspace.shared.openApplication(at: target, configuration: config) { _, error in
            DispatchQueue.main.async {
                if let error = error {
                    self.busy = false; self.primary.isEnabled = true
                    self.status.stringValue = error.localizedDescription; self.status.textColor = .systemRed
                    self.window.makeKeyAndOrderFront(nil)
                } else { NSApplication.shared.terminate(nil) }
            }
        }
    }
    private func needsBrowserSetup() -> Bool {
        let browsers = InstallerBrowser.allCases.filter { NSWorkspace.shared.urlForApplication(withBundleIdentifier: $0.bundleID) != nil }
        let running = NSWorkspace.shared.runningApplications
        return browsers.isEmpty || !browsers.allSatisfy { browser in
            BrowserSetupState.inspect(browser, folder: folder, running: running.contains { $0.bundleIdentifier == browser.bundleID }).verified
        }
    }
    private func presentSetup(version: String) {
        guard needsBrowserSetup() else { return }
        setup = SetupWindow(version: version, folder: folder,
                            onDone: { [weak self] in self?.openManager() },
                            onLater: { [weak self] in self?.openManager() },
                            onDismiss: { NSApplication.shared.terminate(nil) })
        window.orderOut(nil)
        setup?.present()
    }
    private func finishInstallation(_ installed: String, configure: Bool) {
        complete = true
        installedUpdate = !configure
        heading.stringValue = "Orna is installed"
        version.stringValue = "Orna files are installed on your Mac."
        status.stringValue = ""
        status.textColor = .secondaryLabelColor
        extensionVersion.stringValue = installed
        informationItems.forEach { $0.isHidden = false }
        let pending = needsBrowserSetup()
        primary.title = pending ? "Set up browsers" : "Open Orna"
        primary.isEnabled = true
        secondary.title = pending ? "Cancel" : "Done"
        if pending {
            heading.stringValue = "Set up your browsers"
            version.stringValue = "Orna files are installed. Complete browser setup."
            status.stringValue = "Browser setup is not complete."
        }
    }
    #if ORNA_PREVIEW
    func verifyFirstInstallUI(payload: URL) throws -> Bool {
        guard intent == .install else { throw InstallFailure(message: "Expected first-install intent, found \(intent).") }
        if let content = window.contentView { captureNativeUISnapshots(content, name: "installer") }
        guard primary.verifyRenderedHeight() else { throw InstallFailure(message: "Installer primary button failed rendered-height verification.") }
        let installed = try installer.install(payload: payload, destination: folder, companion: source, applicationDestination: target)
        finishInstallation(installed, configure: true)
        // Existing managed files without a registered browser must not bypass setup.
        let reopened = InstallerWindow(target: target, nativeVersion: nativeVersion, distributionKey: distributionKey, folder: folder)
        guard reopened.intent == .open, reopened.primary.title == "Set up browsers" else { return false }
        var states: [InstallerBrowser: BrowserSetupState.Status] = [:]
        let initial = BrowserSetupState.Status(developer: .disabled, registration: .missing, profile: "Default", running: true, version: nil, verified: false)
        var deferred = false
        var finished = false
        var dismissed = false
        var opened: [InstallerBrowser] = []
        let fixture = SetupWindow(version: installed, folder: folder, available: [.chrome, .edge],
                                  inspect: { states[$0] ?? initial },
                                  openBrowser: { opened.append($0) },
                                  onDone: { finished = true },
                                  onLater: { deferred = true },
                                  onDismiss: { dismissed = true })
        fixture.present()
        guard primary.title == (needsBrowserSetup() ? "Set up browsers" : "Open Orna"), primary.verifyRenderedHeight(), fixture.verifyUI(),
              fixture.verifyTransitions(version: installed, setStatus: { states[$0] = $1 }),
              deferred, !finished, !dismissed, opened == [.chrome, .edge, .edge] else { return false }
        // Closing the panel is not the same as clicking Set up later.
        let pending = SetupWindow(version: installed, folder: folder, available: [.chrome],
                                  inspect: { _ in initial }, openBrowser: { _ in },
                                  onDone: { finished = true }, onLater: { finished = true },
                                  onDismiss: { dismissed = true })
        pending.present()
        pending.window.close()
        guard dismissed, !finished else { return false }
        // Reaching ready state must leave the wizard on screen until an explicit action.
        let ready = BrowserSetupState.Status(developer: .enabled, registration: .installed, profile: "Default", running: true, version: installed, verified: true)
        let completed = SetupWindow(version: installed, folder: folder, available: [.chrome],
                                    inspect: { _ in ready }, openBrowser: { _ in },
                                    onDone: { finished = true })
        completed.present()
        guard completed.window.isVisible, !finished, completed.verifyUI() else { return false }
        return completed.verifyExplicitFinish() && finished
    }
    #endif
    @objc private func performAction() {
        guard !busy else { return }
        if !complete { refresh() }
        if complete || intent == .open || intent == .newer {
            do { try NativeActivation.register(application: target) }
            catch { status.stringValue = error.localizedDescription; status.textColor = .systemRed; return }
            if needsBrowserSetup() {
                presentSetup(version: (try? installer.manifest(at: folder).version) ?? "")
            } else { openManager() }
            return
        }
        guard primary.isEnabled, [.install, .update, .repair].contains(intent) else { return }
        if !NSRunningApplication.runningApplications(withBundleIdentifier: ExtensionInstaller.applicationID).isEmpty {
            status.stringValue = "Quit Orna, then try again."
            status.textColor = .systemRed
            return
        }
        let configure = intent == .install || intent == .repair
        let target = self.target, folder = self.folder
        busy = true
        heading.stringValue = intent == .update ? "Updating Orna…" : "Installing Orna…"
        version.stringValue = "Downloading and verifying Orna"
        status.stringValue = "Installing browser extension"
        informationItems.forEach { $0.isHidden = true }
        primary.title = "Installing…"
        secondary.title = "Please keep this window open"
        secondary.frame = NSRect(x: 75, y: 44, width: 250, height: 28)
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
                self.secondary.frame = NSRect(x: 125, y: 44, width: 150, height: 28)
                switch result {
                case .success(let installed):
                    do { try NativeActivation.register(application: self.target) }
                    catch {
                        self.refresh()
                        self.status.stringValue = error.localizedDescription
                        self.status.textColor = .systemRed
                        return
                    }
                    self.finishInstallation(installed, configure: configure)
                    if self.needsBrowserSetup() { self.presentSetup(version: installed) }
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
        NSApplication.shared.terminate(nil)
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool { !busy }
    func windowWillClose(_ notification: Notification) { NSApplication.shared.terminate(nil) }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
if Bundle.main.bundleIdentifier == "dev.swordlab.orna.websetup" {
    let controller = WebSetupWindow()
    controller.present()
    withExtendedLifetime(controller) { app.run() }
    exit(0)
}
do {
    let nativeVersion = try installer.applicationVersion(at: source)
    let distributionKey = try installer.applicationKey(at: source)
    #if ORNA_PREVIEW
    if args.count == 4 && args[0] == "--setup-smoke" {
        let target = URL(fileURLWithPath: args[1])
        let folder = URL(fileURLWithPath: args[2])
        let controller = InstallerWindow(target: target, nativeVersion: nativeVersion, distributionKey: distributionKey, folder: folder)
        controller.window.makeKeyAndOrderFront(nil)
        guard try controller.verifyFirstInstallUI(payload: URL(fileURLWithPath: args[3])) else { throw InstallFailure(message: "Multi-browser setup UI regression.") }
        print("PASS: independent multi-browser setup gates, installation stages and deferred setup")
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
