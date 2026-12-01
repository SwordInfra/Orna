import Foundation

/// Read-only adapter for standard Chrome and Edge profiles. Never modify browser
/// preferences or infer successful registration from the managed files alone.
enum BrowserSetupState {
    static let extensionID = URL(string: NativeActivation.origin)!.host!
    enum Developer: Equatable { case enabled, disabled, unknown }
    enum Registration: Equatable { case installed, missing, unknown }
    struct Status: Equatable {
        let developer: Developer
        let registration: Registration
        let profile: String
        let running: Bool
        let version: String?
        let verified: Bool
        var stage: Int {
            if verified { return 3 }
            if registration == .installed { return 2 }
            return developer == .enabled ? 1 : 0
        }
        var actionTitle: String {
            if verified { return "Manage" }
            return registration == .installed ? "Activate" : "Set up"
        }
        var summary: String {
            if verified { return (version ?? "") + (running ? " · Active" : " · Last verified") }
            if registration == .installed { return running ? "Awaiting verification" : "Activate on next launch" }
            if registration == .unknown { return "Setup status unknown" }
            return "Setup required"
        }
    }
    static func root(_ browser: InstallerBrowser, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        home.appendingPathComponent(browser == .chrome ? "Library/Application Support/Google/Chrome" : "Library/Application Support/Microsoft Edge")
    }
    static func json(_ url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url), let object = try? JSONSerialization.jsonObject(with: data) else { return nil }
        return object as? [String: Any]
    }
    static func profileName(_ name: String) -> Bool {
        name == "Default" || name.range(of: #"^Profile [0-9]+$"#, options: .regularExpression) != nil
    }
    private static func nested(_ object: [String: Any]?, _ path: [String]) -> Any? {
        var value: Any? = object
        for part in path { value = (value as? [String: Any])?[part] }
        return value
    }
    static func inspect(_ browser: InstallerBrowser, folder: URL, running: Bool,
                        home: URL = FileManager.default.homeDirectoryForCurrentUser,
                        reportsRoot: URL = NativeActivation.statusRoot,
                        now: TimeInterval = Date().timeIntervalSince1970) -> Status {
        let root = root(browser, home: home)
        let state = json(root.appendingPathComponent("Local State"))
        let last = (nested(state, ["profile", "last_used"]) as? String).flatMap { profileName($0) ? $0 : nil } ?? "Default"
        let directoryNames = ((try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []).filter(profileName).sorted()
        let names = [last] + directoryNames.filter { $0 != last }
        var observations: [(String, Developer, Registration, Bool)] = []
        for name in names {
            let profile = root.appendingPathComponent(name, isDirectory: true)
            let prefs = json(profile.appendingPathComponent("Preferences"))
            let secure = json(profile.appendingPathComponent("Secure Preferences"))
            let mode = (nested(secure, ["extensions","ui","developer_mode"]) as? Bool) ?? (nested(prefs, ["extensions","ui","developer_mode"]) as? Bool)
            let developer: Developer = mode.map { $0 ? .enabled : .disabled } ?? (prefs != nil && secure != nil ? .disabled : .unknown)
            let entry = (nested(secure, ["extensions","settings",extensionID]) as? [String: Any]) ??
                        (nested(prefs, ["extensions","settings",extensionID]) as? [String: Any])
            let managed = folder.standardizedFileURL.path
            let path = entry?["path"] as? String
            let installed = path.map { $0.hasPrefix("/") && URL(fileURLWithPath: $0).standardizedFileURL.path == managed } ?? false
            let registration: Registration = installed ? .installed : (prefs != nil && secure != nil ? .missing : .unknown)
            // Chromium versions differ: legacy state/disable_reason and current
            // disable_reasons arrays. Disabled extensions must not inherit an ACK.
            let disabled = (entry?["disable_reasons"] as? [Int]).map { !$0.isEmpty } ??
                           ((entry?["disable_reasons"] as? Int ?? entry?["disable_reason"] as? Int ?? 0) != 0)
            let enabled = installed && !disabled && (entry?["state"] as? Int ?? 1) == 1
            observations.append((name, developer, registration, enabled))
        }
        // A browser is ready when at least one of its profiles has the managed
        // registration. For new installations guide the last-used profile.
        let observed = observations.first(where: { $0.3 }) ?? observations.first(where: { $0.2 == .installed }) ?? observations.first!
        let reports = NativeActivation.reports(browser, root: reportsRoot)
        let disk = try? ExtensionInstaller().manifest(at: folder).version
        let matching = reports.filter { report in
            report.version == disk && report.seen <= now + 5 && (!running || now - report.seen < 90)
        }.max { $0.seen < $1.seen }
        let verified = observed.3 && matching != nil
        return Status(developer: observed.1, registration: observed.2, profile: observed.0,
                      running: running, version: verified ? matching?.version : reports.max(by: { $0.seen < $1.seen })?.version,
                      verified: verified)
    }
    static func allSelectedReady(_ selected: Set<InstallerBrowser>, _ statuses: [InstallerBrowser: Status]) -> Bool {
        !selected.isEmpty && selected.allSatisfy { statuses[$0]?.verified == true }
    }
}
