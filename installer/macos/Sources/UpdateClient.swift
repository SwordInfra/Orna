import Foundation
import Darwin
import CryptoKit

enum ReleaseKind: String, Decodable { case installer, extensionPackage = "extension" }

struct UpdateRelease: Decodable, Equatable {
    let kind: ReleaseKind
    let version: String
    let sha256: String
    let size: Int64
    static let origin = "https://assets.swordlab.dev"
    var downloadURL: URL {
        let path = kind == .installer ? "macos/releases/\(sha256)/Orna-Installer-\(version).dmg" : "extension/releases/\(sha256)/Orna-Extension-\(version).zip"
        return URL(string: Self.origin + "/orna/" + path)!
    }
}
private struct SignedUpdate: Decodable {
    let payload: String
    let signature: String
}

struct UpdateVerifier {
    let key: Curve25519.Signing.PublicKey
    init(publicKey: Data) throws { key = try Curve25519.Signing.PublicKey(rawRepresentation: publicKey) }
    func release(from data: Data, kind: ReleaseKind = .installer) throws -> UpdateRelease {
        guard data.count <= 16_384,
              let envelope = try? JSONDecoder().decode(SignedUpdate.self, from: data),
              let payload = Data(base64Encoded: envelope.payload),
              let signature = Data(base64Encoded: envelope.signature),
              key.isValidSignature(signature, for: payload),
              let release = try? JSONDecoder().decode(UpdateRelease.self, from: payload), release.kind == kind,
              release.version.range(of: #"^[0-9]{1,5}(\.[0-9]{1,5}){2}$"#, options: .regularExpression) != nil,
              release.version.split(separator: ".").allSatisfy({ (Int($0) ?? 65536) <= 65535 }),
              release.sha256.range(of: #"^[a-f0-9]{64}$"#, options: .regularExpression) != nil,
              release.size > 0, release.size <= 536_870_912 else {
            throw InstallFailure(message: "Could not verify the update.")
        }
        return release
    }
    func verify(file: URL, release: UpdateRelease) throws {
        let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
        guard (attributes[.size] as? NSNumber)?.int64Value == release.size else {
            throw InstallFailure(message: "The download is incomplete.")
        }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hash = SHA256()
        while let data = try handle.read(upToCount: 1024 * 1024), !data.isEmpty { hash.update(data: data) }
        guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == release.sha256 else {
            throw InstallFailure(message: "The update did not pass verification.")
        }
    }
}
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct UpdateClient {
    let verifier: UpdateVerifier
    let fm = FileManager.default
    init(publicKey: Data) throws { verifier = try UpdateVerifier(publicKey: publicKey) }
    init(bundle: Bundle = .main) throws {
        guard let url = bundle.url(forResource: "UpdatePublicKey", withExtension: "txt"),
              let data = Data(base64Encoded: try String(contentsOf: url, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw InstallFailure(message: "Missing update verification key.")
        }
        try self.init(publicKey: data)
    }
    private func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 300
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }
    private func request(_ url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        return request
    }
    func check(kind: ReleaseKind = .installer) async throws -> UpdateRelease {
        let session = session()
        defer { session.finishTasksAndInvalidate() }
        let url = URL(string: UpdateRelease.origin + (kind == .installer ? "/orna/macos/update.json" : "/orna/extension/update.json"))!
        let (data, response) = try await session.data(for: request(url))
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == url else {
            throw InstallFailure(message: "Updates are temporarily unavailable.")
        }
        return try verifier.release(from: data, kind: kind)
    }
    private func withDownload<T>(_ release: UpdateRelease, operation: (URL) throws -> T) async throws -> T {
        let session = session()
        defer { session.finishTasksAndInvalidate() }
        let (file, response) = try await session.download(for: request(release.downloadURL))
        defer { try? fm.removeItem(at: file) }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == release.downloadURL else {
            throw InstallFailure(message: "Could not download the update.")
        }
        try verifier.verify(file: file, release: release)
        return try operation(file)
    }
    func install(_ release: UpdateRelease, installedApp: URL, extensionFolder: URL) async throws -> String {
        try await withDownload(release) { file in
            try installVerified(file: file, release: release, installedApp: installedApp, extensionFolder: extensionFolder)
        }
    }
    func installExtension(_ release: UpdateRelease, extensionFolder: URL, expectedKey: String, companion: URL? = nil, applicationDestination: URL? = nil, requireExisting: Bool = false) async throws -> String {
        try await withDownload(release) { file in
            try installExtensionVerified(file: file, release: release, extensionFolder: extensionFolder, expectedKey: expectedKey, companion: companion, applicationDestination: applicationDestination, requireExisting: requireExisting)
        }
    }
    func installExtensionVerified(file: URL, release: UpdateRelease, extensionFolder: URL, expectedKey: String, companion: URL? = nil, applicationDestination: URL? = nil, requireExisting: Bool = false) throws -> String {
        guard release.kind == .extensionPackage else { throw InstallFailure(message: "Wrong update type.") }
        try verifier.verify(file: file, release: release)
        let root = fm.temporaryDirectory.appendingPathComponent("orna-extension-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: root) }
        try ExtensionArchive.extract(file: file, to: root)
        let installer = ExtensionInstaller()
        let manifest = try installer.manifest(at: root)
        guard manifest.key == expectedKey, manifest.version == release.version else {
            throw InstallFailure(message: "The downloaded extension does not match the signed release.")
        }
        return try installer.install(payload: root, destination: extensionFolder, companion: companion, applicationDestination: applicationDestination, requireExisting: requireExisting)
    }
    func installVerified(file: URL, release: UpdateRelease, installedApp: URL, extensionFolder: URL) throws -> String {
        let installer = ExtensionInstaller()
        let current = try installer.applicationVersion(at: installedApp)
        guard release.kind == .installer, installer.compare(release.version, current) > 0 else {
            throw InstallFailure(message: "Orna is already up to date.")
        }
        return try withVerifiedNativeCandidate(file: file, release: release, expectedKey: installer.applicationKey(at: installedApp)) { candidate in
            try installer.installApplication(companion: candidate, destination: installedApp, extensionFolder: extensionFolder)
            return release.version
        }
    }
    func installHost(_ release: UpdateRelease, host: URL) async throws -> String {
        try await withDownload(release) { file in
            try installHostVerified(file: file, release: release, host: host)
        }
    }
    func installHostVerified(file: URL, release: UpdateRelease, host: URL) throws -> String {
        let installer = ExtensionInstaller()
        let current = try installer.applicationVersion(at: host)
        guard release.kind == .installer, installer.compare(release.version, current) > 0 else {
            throw InstallFailure(message: "Native Host is already up to date.")
        }
        return try withVerifiedNativeCandidate(file: file, release: release, expectedKey: installer.applicationKey(at: host)) { candidate in
            try installer.installNativeHost(source: candidate, destination: host, requireExisting: true)
        }
    }
    private func withVerifiedNativeCandidate<T>(file: URL, release: UpdateRelease, expectedKey: String, operation: (URL) throws -> T) throws -> T {
        let installer = ExtensionInstaller()
        try verifier.verify(file: file, release: release)
        let mount = fm.temporaryDirectory.appendingPathComponent("orna-update-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: mount, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var attached = false
        defer {
            if attached { try? run("/usr/bin/hdiutil", ["detach", mount.path]) }
            // Never recursively delete the mount (especially if detach failed).
            _ = mount.path.withCString { path in rmdir(path) }
        }
        try run("/usr/bin/hdiutil", ["verify", file.path])
        try run("/usr/bin/hdiutil", ["attach", file.path, "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount.path])
        attached = true
        let candidate = mount.appendingPathComponent("Orna Installer.app/Contents/Helpers/Orna.app")
        guard (try? fm.destinationOfSymbolicLink(atPath: candidate.path)) == nil,
              try installer.applicationVersion(at: candidate) == release.version,
              try installer.applicationKey(at: candidate) == expectedKey else {
            throw InstallFailure(message: "The downloaded version does not match.")
        }
        try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", candidate.path])
        return try operation(candidate)
    }
    private func run(_ path: String, _ args: [String]) throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = args
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw InstallFailure(message: "Could not verify or open the update package.")
        }
    }
}
