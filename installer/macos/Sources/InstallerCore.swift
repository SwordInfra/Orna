import Foundation
#if canImport(Darwin)
import Darwin
#else
import Glibc
#endif

struct InstallFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
struct ExtensionManifest: Decodable {
    let version: String
    let key: String?
    let manifest_version: Int
}
enum InstallerBrowser: CaseIterable, Hashable {
    case chrome, edge
    var bundleID: String {
        switch self {
        case .chrome: return "com.google.Chrome"
        case .edge: return "com.microsoft.edgemac"
        }
    }
    var extensionsURL: URL {
        switch self {
        case .chrome: return URL(string: "chrome://extensions/")!
        case .edge: return URL(string: "edge://extensions/")!
        }
    }
    var name: String {
        switch self {
        case .chrome: return "Chrome"
        case .edge: return "Edge"
        }
    }
}
enum InstallIntent: String { case install, update, open, newer, repair, blocked }

enum ManagerLaunch: Equatable {
    case manage(URL, String)
    case openInstalled(URL)
    case installRequired
}

struct ExtensionInstaller {
    let fm = FileManager.default
    static func destination(in home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        home.appendingPathComponent("Library/Application Support/SwordLab/Orna/Extension", isDirectory: true)
    }
    func manifest(at root: URL) throws -> ExtensionManifest {
        let m = try JSONDecoder().decode(ExtensionManifest.self, from: Data(contentsOf: root.appendingPathComponent("manifest.json")))
        guard m.manifest_version == 3, m.version.range(of: #"^[0-9]+(\.[0-9]+){0,3}$"#, options: .regularExpression) != nil,
              let key = m.key, let decoded = Data(base64Encoded: key), !decoded.isEmpty else {
            throw InstallFailure(message: "Invalid extension manifest or missing stable public key.")
        }
        return m
    }
    func compare(_ a: String, _ b: String) -> Int {
        let x = a.split(separator: ".").map { Int($0) ?? 0 }, y = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(x.count, y.count) {
            let l = i < x.count ? x[i] : 0, r = i < y.count ? y[i] : 0
            if l != r { return l < r ? -1 : 1 }
        }
        return 0
    }
    static let applicationID = "dev.swordlab.orna"
    func applicationVersion(at app: URL) throws -> String {
        let info = try PropertyListSerialization.propertyList(from: Data(contentsOf: app.appendingPathComponent("Contents/Info.plist")), format: nil) as? [String: Any]
        guard info?["CFBundleIdentifier"] as? String == Self.applicationID,
              let version = info?["CFBundleShortVersionString"] as? String,
              version.range(of: #"^[0-9]+(\.[0-9]+){0,3}$"#, options: .regularExpression) != nil else {
            throw InstallFailure(message: "Invalid Orna application.")
        }
        return version
    }
    func applicationKey(at app: URL) throws -> String {
        let key = try String(contentsOf: app.appendingPathComponent("Contents/Resources/ExtensionPublicKey.txt"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        guard let decoded = Data(base64Encoded: key), !decoded.isEmpty else { throw InstallFailure(message: "Invalid Orna distribution key.") }
        return key
    }
    static func applicationDestination(in home: URL = FileManager.default.homeDirectoryForCurrentUser) throws -> URL {
        let fm = FileManager.default
        let shared = URL(fileURLWithPath: "/Applications", isDirectory: true)
        let personal = home.appendingPathComponent("Applications", isDirectory: true)
        for parent in [shared, personal] {
            let target = parent.appendingPathComponent("Orna.app")
            if fm.fileExists(atPath: target.path) { return target }
        }
        if fm.isWritableFile(atPath: shared.path) { return shared.appendingPathComponent("Orna.app") }
        try fm.createDirectory(at: personal, withIntermediateDirectories: true)
        return personal.appendingPathComponent("Orna.app")
    }
    static func managerCandidates(in home: URL = FileManager.default.homeDirectoryForCurrentUser) -> [URL] {
        [URL(fileURLWithPath: "/Applications/Orna.app"), home.appendingPathComponent("Applications/Orna.app")]
    }

    // Gatekeeper can run a valid installed app from an AppTranslocation
    // directory. Never update or uninstall the transient running bundle.
    func managerLaunch(source: URL, candidates: [URL]) throws -> ManagerLaunch {
        let version = try applicationVersion(at: source)
        let key = try applicationKey(at: source)
        let valid = candidates.compactMap { candidate -> (URL, String)? in
            guard (try? rejectLink(candidate)) != nil,
                  let v = try? applicationVersion(at: candidate),
                  let candidateKey = try? applicationKey(at: candidate), candidateKey == key else { return nil }
            return (candidate, v)
        }
        let path = source.resolvingSymlinksInPath().standardizedFileURL.path
        if let direct = valid.first(where: { $0.0.resolvingSymlinksInPath().standardizedFileURL.path == path }) {
            return .manage(direct.0, direct.1)
        }
        // Prefer the highest installed version if both locations exist.
        guard let installed = valid.max(by: { compare($0.1, $1.1) < 0 }) else { return .installRequired }
        return installed.1 == version ? .manage(installed.0, installed.1) : .openInstalled(installed.0)
    }
    // Installed application bundles must be visible in Applications.
    func makeVisible(_ app: URL) throws {
        #if canImport(Darwin)
        var attributes = stat()
        if lstat(app.path, &attributes) == 0 && (attributes.st_flags & UInt32(UF_HIDDEN)) != 0 {
            guard chflags(app.path, attributes.st_flags & ~UInt32(UF_HIDDEN)) == 0 else {
                throw InstallFailure(message: "Could not make Orna visible in Applications.")
            }
        }
        #endif
    }
    func rejectLink(_ url: URL) throws {
        if (try? fm.destinationOfSymbolicLink(atPath: url.path)) != nil {
            throw InstallFailure(message: "Installation path is a symbolic link.")
        }
    }
    func intent(incoming: String, key: String, application: URL, extensionFolder: URL) throws -> InstallIntent {
        try rejectLink(application)
        try rejectLink(extensionFolder)
        let installed = fm.fileExists(atPath: application.path)
        let extensionManifest: ExtensionManifest? = fm.fileExists(atPath: extensionFolder.path) ? try manifest(at: extensionFolder) : nil
        if let ext = extensionManifest, ext.key != key {
            throw InstallFailure(message: "The installed extension belongs to a different distribution.")
        }
        if !installed { return .install }
        let current = try applicationVersion(at: application)
        guard try applicationKey(at: application) == key else {
            throw InstallFailure(message: "The installed application is not a matching Orna release.")
        }
        if compare(current, incoming) > 0 { return .newer }
        if compare(current, incoming) < 0 { return .update }
        if extensionManifest == nil { return .repair }
        return .open
    }

    // Only the owned app bundle and optional extension runtime are removed.
    // Browser profiles, local storage and cloud data are never traversed.
    func uninstall(application: URL, extensionFolder: URL, removeExtension: Bool,
                   beforeApplicationRemoval: () throws -> Void = {}) throws {
        let parent = extensionFolder.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let lock = open(parent.appendingPathComponent(".install.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw InstallFailure(message: "Cannot open installation lock.") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure(message: "Another Orna operation is running.") }
        try rejectLink(application)
        if removeExtension { try rejectLink(extensionFolder) }
        _ = try applicationVersion(at: application)
        let key = try applicationKey(at: application)
        let removeRuntime = removeExtension && fm.fileExists(atPath: extensionFolder.path)
        if removeRuntime {
            let ext = try manifest(at: extensionFolder)
            guard ext.key == key else { throw InstallFailure(message: "The extension belongs to a different distribution.") }
        }
        let extBackup = parent.appendingPathComponent(".orna-uninstall-" + UUID().uuidString)
        let appBackup = application.deletingLastPathComponent().appendingPathComponent(".orna-uninstall-" + UUID().uuidString + ".app")
        if removeRuntime { try fm.moveItem(at: extensionFolder, to: extBackup) }
        do {
            try beforeApplicationRemoval()
            try fm.moveItem(at: application, to: appBackup)
        } catch {
            if removeRuntime { try fm.moveItem(at: extBackup, to: extensionFolder) }
            throw error
        }
        // The uninstall has committed. Clean up only the two private staged copies.
        // If cleanup fails, report their paths instead of silently losing track.
        var leftovers: [String] = []
        if removeRuntime {
            do { try fm.removeItem(at: extBackup) } catch { leftovers.append(extBackup.path) }
            try? fm.removeItem(at: parent.appendingPathComponent("browser-setup-complete"))
        }
        do { try fm.removeItem(at: appBackup) } catch { leftovers.append(appBackup.path) }
        if !leftovers.isEmpty {
            throw InstallFailure(message: "Orna was removed, but cleanup is incomplete: " + leftovers.joined(separator: ", "))
        }
    }

    // After a swap, the stage holds the previous installation for rollback.
    private func exchange(_ stage: URL, _ destination: URL) throws {
        #if canImport(Darwin)
        guard renamex_np(stage.path, destination.path, UInt32(RENAME_SWAP)) == 0 else {
            throw InstallFailure(message: "Could not replace Orna. Previous installation was not modified.")
        }
        #else
        let backup = stage.deletingLastPathComponent().appendingPathComponent(".orna-swap-\(UUID().uuidString)")
        try fm.moveItem(at: destination, to: backup)
        do { try fm.moveItem(at: stage, to: destination) }
        catch { try fm.moveItem(at: backup, to: destination); throw error }
        do { try fm.moveItem(at: backup, to: stage) }
        catch { try fm.moveItem(at: destination, to: stage); try fm.moveItem(at: backup, to: destination); throw error }
        #endif
    }
    // Deploy only the headless binary, version metadata and verification keys.
    // The manager bundle is never needed at runtime. Use the same installation
    // lock as extension replacement and manager updates.
    func installNativeHost(source: URL, destination: URL, requireExisting: Bool = false) throws -> String {
        let parent = destination.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let lock = open(parent.appendingPathComponent(".install.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw InstallFailure(message: "Cannot open installation lock.") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure(message: "Another Orna operation is running.") }
        try rejectLink(destination)
        let version = try applicationVersion(at: source)
        let key = try applicationKey(at: source)
        let exists = fm.fileExists(atPath: destination.path)
        if requireExisting && !exists { throw InstallFailure(message: "Native Host is no longer installed.") }
        if exists {
            guard try applicationKey(at: destination) == key else { throw InstallFailure(message: "Native Host identity mismatch.") }
            let current = try applicationVersion(at: destination)
            if compare(current, version) > 0 { return current }
            if compare(current, version) == 0 && fm.isExecutableFile(atPath: destination.appendingPathComponent("Contents/Helpers/OrnaNativeHost").path) { return current }
        }
        let stage = parent.appendingPathComponent(".orna-host-stage-" + UUID().uuidString)
        defer { try? fm.removeItem(at: stage) }
        try fm.createDirectory(at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        for relative in ["Contents/Info.plist", "Contents/Helpers/OrnaNativeHost", "Contents/Resources/ExtensionPublicKey.txt", "Contents/Resources/UpdatePublicKey.txt"] {
            let input = source.appendingPathComponent(relative)
            try rejectLink(input)
            guard try input.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { throw InstallFailure(message: "Invalid Native Host resource.") }
            let output = stage.appendingPathComponent(relative)
            try fm.createDirectory(at: output.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.copyItem(at: input, to: output)
        }
        guard fm.isExecutableFile(atPath: stage.appendingPathComponent("Contents/Helpers/OrnaNativeHost").path),
              try applicationVersion(at: stage) == version, try applicationKey(at: stage) == key else {
            throw InstallFailure(message: "Invalid staged Native Host.")
        }
        if exists { try exchange(stage, destination) }
        else { try fm.moveItem(at: stage, to: destination) }
        return version
    }

    // Native-only replacement shares the installation lock with extension updates.
    func installApplication(companion: URL, destination: URL, extensionFolder: URL) throws {
        let parent = extensionFolder.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let lock = open(parent.appendingPathComponent(".install.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw InstallFailure(message: "Cannot open installation lock.") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure(message: "Another Orna operation is running.") }
        try rejectLink(companion)
        try rejectLink(destination)
        let version = try applicationVersion(at: companion)
        let key = try applicationKey(at: companion)
        let exists = fm.fileExists(atPath: destination.path)
        if exists {
            guard try applicationKey(at: destination) == key,
                  compare(version, try applicationVersion(at: destination)) >= 0 else {
                throw InstallFailure(message: "Invalid or older Orna application.")
            }
        }
        let appParent = destination.deletingLastPathComponent()
        try fm.createDirectory(at: appParent, withIntermediateDirectories: true)
        let stage = appParent.appendingPathComponent(".orna-stage-" + UUID().uuidString + ".app")
        defer { try? fm.removeItem(at: stage) }
        try fm.copyItem(at: companion, to: stage)
        try makeVisible(stage)
        guard try applicationVersion(at: stage) == version, try applicationKey(at: stage) == key else {
            throw InstallFailure(message: "Invalid staged application.")
        }
        if exists { try exchange(stage, destination) }
        else { try fm.moveItem(at: stage, to: destination) }
    }
    func install(payload: URL, destination: URL, companion: URL? = nil, applicationDestination: URL? = nil, requireExisting: Bool = false, beforeApplicationCommit: () throws -> Void = {}) throws -> String {
        let incoming = try manifest(at: payload)
        let parent = destination.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let lock = open(parent.appendingPathComponent(".install.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw InstallFailure(message: "Cannot open installation lock.") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure(message: "Another Orna installation is running.") }
        try rejectLink(destination)
        let existed = fm.fileExists(atPath: destination.path)
        if requireExisting && !existed { throw InstallFailure(message: "Orna is no longer installed.") }
        if existed {
            let old = try manifest(at: destination)
            guard old.key == incoming.key else { throw InstallFailure(message: "The extension ID would change. Existing installation was not modified.") }
            guard compare(incoming.version, old.version) >= 0 else { throw InstallFailure(message: "A newer version is already installed.") }
        }
        let stage = parent.appendingPathComponent(".orna-stage-\(UUID().uuidString)")
        var keepExtensionBackup = false
        defer { if !keepExtensionBackup { try? fm.removeItem(at: stage) } }
        try fm.copyItem(at: payload, to: stage)
        _ = try manifest(at: stage)
        var appStage: URL?
        var appExisted = false
        defer { if let appStage = appStage { try? fm.removeItem(at: appStage) } }
        if let companion = companion, let target = applicationDestination {
            try rejectLink(target)
            let nativeVersion = try applicationVersion(at: companion)
            guard try applicationKey(at: companion) == incoming.key else { throw InstallFailure(message: "Application and extension distributions do not match.") }
            appExisted = fm.fileExists(atPath: target.path)
            if appExisted {
                let old = try applicationVersion(at: target)
                guard compare(nativeVersion, old) >= 0 else { throw InstallFailure(message: "A newer Orna application is already installed.") }
                guard try applicationKey(at: target) == incoming.key else { throw InstallFailure(message: "The extension ID would change.") }
            }
            let appParent = target.deletingLastPathComponent()
            try fm.createDirectory(at: appParent, withIntermediateDirectories: true)
            let staged = appParent.appendingPathComponent(".orna-stage-\(UUID().uuidString).app")
            appStage = staged
            try fm.copyItem(at: companion, to: staged)
            try makeVisible(staged)
            guard try applicationVersion(at: staged) == nativeVersion, try applicationKey(at: staged) == incoming.key else {
                throw InstallFailure(message: "Invalid staged Orna application.")
            }
        } else if companion != nil || applicationDestination != nil {
            throw InstallFailure(message: "Missing companion installation target.")
        }
        if existed { try exchange(stage, destination) }
        else { try fm.moveItem(at: stage, to: destination) }
        do {
            if let staged = appStage, let target = applicationDestination {
                try beforeApplicationCommit()
                if appExisted { try exchange(staged, target) }
                else { try fm.moveItem(at: staged, to: target) }
            }
        } catch {
            do {
                if existed { try exchange(stage, destination) }
                else { try fm.removeItem(at: destination) }
            } catch {
                keepExtensionBackup = true
                throw InstallFailure(message: "Could not roll back Orna. The previous files were retained at \(stage.path).")
            }
            throw error
        }
        return incoming.version
    }
}
