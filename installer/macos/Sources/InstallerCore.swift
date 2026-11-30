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
enum InstallerBrowser: CaseIterable {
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
    private func rejectLink(_ url: URL) throws {
        if (try? fm.destinationOfSymbolicLink(atPath: url.path)) != nil {
            throw InstallFailure(message: "Installation path is a symbolic link.")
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
    func install(payload: URL, destination: URL, companion: URL? = nil, applicationDestination: URL? = nil, beforeApplicationCommit: () throws -> Void = {}) throws -> String {
        let incoming = try manifest(at: payload)
        let parent = destination.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let lock = open(parent.appendingPathComponent(".install.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw InstallFailure(message: "Cannot open installation lock.") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure(message: "Another Orna installation is running.") }
        try rejectLink(destination)
        let existed = fm.fileExists(atPath: destination.path)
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
            guard try applicationVersion(at: companion) == incoming.version else { throw InstallFailure(message: "Application and extension versions do not match.") }
            appExisted = fm.fileExists(atPath: target.path)
            if appExisted {
                let old = try applicationVersion(at: target)
                guard compare(incoming.version, old) >= 0 else { throw InstallFailure(message: "A newer Orna application is already installed.") }
                let oldPayload = try manifest(at: target.appendingPathComponent("Contents/Resources/Extension"))
                guard oldPayload.key == incoming.key else { throw InstallFailure(message: "The extension ID would change.") }
            }
            let appParent = target.deletingLastPathComponent()
            try fm.createDirectory(at: appParent, withIntermediateDirectories: true)
            let staged = appParent.appendingPathComponent(".orna-stage-\(UUID().uuidString).app")
            appStage = staged
            try fm.copyItem(at: companion, to: staged)
            let embedded = try manifest(at: staged.appendingPathComponent("Contents/Resources/Extension"))
            guard try applicationVersion(at: staged) == incoming.version, embedded.version == incoming.version, embedded.key == incoming.key else {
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
