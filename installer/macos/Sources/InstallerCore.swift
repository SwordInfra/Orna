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
    func install(payload: URL, destination: URL) throws -> String {
        let incoming = try manifest(at: payload)
        let parent = destination.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let lock = open(parent.appendingPathComponent(".install.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
        guard lock >= 0 else { throw InstallFailure(message: "Cannot open installation lock.") }
        defer { close(lock) }
        guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure(message: "Another Orna installation is running.") }
        if (try? destination.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true {
            throw InstallFailure(message: "Installation path is a symbolic link.")
        }
        let existed = fm.fileExists(atPath: destination.path)
        if existed {
            let old = try manifest(at: destination)
            guard old.key == incoming.key else { throw InstallFailure(message: "The extension ID would change. Existing installation was not modified.") }
            guard compare(incoming.version, old.version) >= 0 else { throw InstallFailure(message: "A newer version is already installed.") }
        }
        let stage = parent.appendingPathComponent(".orna-stage-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: stage) }
        try fm.copyItem(at: payload, to: stage)
        _ = try manifest(at: stage)
        if existed {
            #if canImport(Darwin)
            // Both directories are on the same volume. Atomically exchange them.
            guard renamex_np(stage.path, destination.path, UInt32(RENAME_SWAP)) == 0 else {
                throw InstallFailure(message: "Could not replace Orna. Previous installation was not modified.")
            }
            #else
            let backup = parent.appendingPathComponent(".orna-backup-\(UUID().uuidString)")
            try fm.moveItem(at: destination, to: backup)
            do { try fm.moveItem(at: stage, to: destination) }
            catch { try fm.moveItem(at: backup, to: destination); throw error }
            try? fm.removeItem(at: backup)
            #endif
        } else { try fm.moveItem(at: stage, to: destination) }
        return incoming.version
    }
}
