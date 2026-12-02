import Foundation

// The signed, headless OrnaNativeHost handles Chromium native messaging.
// It never initializes a GUI or touches PDF content or reading data.
enum NativeActivation {
    static let name = "dev.swordlab.orna"
    static let origin = "chrome-extension://ilpahamkhcndfjpjjoolljlidffdfgof/"
    static let fm = FileManager.default
    static let home = fm.homeDirectoryForCurrentUser
    static var statusRoot: URL { ExtensionInstaller.destination().deletingLastPathComponent().appendingPathComponent("Activation", isDirectory: true) }
    struct Report: Codable {
        let version: String
        let browser: String
        let profile: String
        let seen: TimeInterval
    }
    static func hostManifest(_ browser: InstallerBrowser, home: URL = NativeActivation.home) -> URL {
        let path = browser == .chrome ? "Library/Application Support/Google/Chrome/NativeMessagingHosts" : "Library/Application Support/Microsoft Edge/NativeMessagingHosts"
        return home.appendingPathComponent(path).appendingPathComponent(name + ".json")
    }
    static func hostRoot(home: URL = NativeActivation.home) -> URL {
        ExtensionInstaller.destination(in: home).deletingLastPathComponent().appendingPathComponent("NativeHost", isDirectory: true)
    }
    static func hostExecutable(home: URL = NativeActivation.home) -> URL {
        hostRoot(home: home).appendingPathComponent("Contents/Helpers/OrnaNativeHost")
    }
    static func register(application: URL, browsers: [InstallerBrowser] = InstallerBrowser.allCases, home: URL = NativeActivation.home) throws {
        _ = try ExtensionInstaller().installNativeHost(source: application, destination: hostRoot(home: home))
        let path = hostExecutable(home: home).path
        guard fm.isExecutableFile(atPath: path) else { throw InstallFailure(message: "Orna native host is missing.") }
        let data = try JSONSerialization.data(withJSONObject: [
            "name": name, "description": "Orna update activation", "path": path,
            "type": "stdio", "allowed_origins": [origin]
        ], options: [.sortedKeys])
        var failures: [String] = []
        for browser in browsers {
            let url = hostManifest(browser, home: home)
            do {
                try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: url, options: .atomic)
            } catch { failures.append(browser.name + ": " + error.localizedDescription) }
        }
        if !failures.isEmpty { throw InstallFailure(message: failures.joined(separator: "; ")) }
    }
    static func unregister(application: URL, home: URL = NativeActivation.home, root: URL = statusRoot) {
        let paths = [hostExecutable(home: home).path, application.appendingPathComponent("Contents/Helpers/OrnaNativeHost").path,
                     application.appendingPathComponent("Contents/MacOS/Orna").path]
        for browser in InstallerBrowser.allCases {
            let url = hostManifest(browser, home: home)
            if let data = try? Data(contentsOf: url),
               let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
               let path = json["path"] as? String, paths.contains(path), json["name"] as? String == name {
                try? fm.removeItem(at: url)
            }
        }
        try? fm.removeItem(at: hostRoot(home: home))
        try? fm.removeItem(at: root)
    }
    struct Retry: Codable {
        let version: String
        let generation: String
    }
    static func requestRetry(version: String, root: URL = statusRoot) throws {
        try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(Retry(version: version, generation: UUID().uuidString)).write(to: root.appendingPathComponent("retry.json"), options: .atomic)
    }
    static func validVersion(_ version: String) -> Bool {
        version.range(of: #"^[0-9]{1,5}(\.[0-9]{1,5}){2,3}$"#, options: .regularExpression) != nil &&
        version.split(separator: ".").allSatisfy { (Int($0) ?? 65536) <= 65535 }
    }
    static func receive(_ data: Data, root: URL = statusRoot, folder: URL = ExtensionInstaller.destination()) throws -> Data {
        guard let request = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let version = request["version"] as? String, validVersion(version),
              let browser = request["browser"] as? String, ["chrome", "edge"].contains(browser),
              let raw = request["profile"] as? String, let profile = UUID(uuidString: raw) else {
            throw InstallFailure(message: "Invalid activation message.")
        }
        let current = try ExtensionInstaller().manifest(at: folder)
        try fm.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let report = Report(version: version, browser: browser, profile: profile.uuidString, seen: Date().timeIntervalSince1970)
        let file = root.appendingPathComponent(browser + "-" + profile.uuidString + ".json")
        try JSONEncoder().encode(report).write(to: file, options: .atomic)
        let retry = (try? Data(contentsOf: root.appendingPathComponent("retry.json"))).flatMap { try? JSONDecoder().decode(Retry.self, from: $0) }
        return try JSONSerialization.data(withJSONObject: ["version": current.version, "generation": retry.flatMap { $0.version == current.version ? $0.generation : nil } ?? ""])
    }
    static func reports(_ browser: InstallerBrowser, root: URL = statusRoot) -> [Report] {
        let name = browser == .chrome ? "chrome" : "edge"
        return ((try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []).compactMap { file in
            guard file.lastPathComponent.hasPrefix(name + "-"), file.pathExtension == "json",
                  let data = try? Data(contentsOf: file), let report = try? JSONDecoder().decode(Report.self, from: data),
                  report.browser == name, validVersion(report.version) else { return nil }
            return report
        }
    }
    static func readExactly(_ count: Int) -> Data? {
        var data = Data()
        while data.count < count {
            let next = FileHandle.standardInput.readData(ofLength: count - data.count)
            if next.isEmpty { return nil }
            data.append(next)
        }
        return data
    }
    static func run() -> Int32 {
        guard let header = readExactly(4) else { return 1 }
        let size = Int(header[0]) | Int(header[1]) << 8 | Int(header[2]) << 16 | Int(header[3]) << 24
        guard size > 0, size <= 4096, let body = readExactly(size), let reply = try? receive(body) else { return 1 }
        var length = UInt32(reply.count).littleEndian
        FileHandle.standardOutput.write(Data(bytes: &length, count: 4))
        FileHandle.standardOutput.write(reply)
        return 0
    }
}
