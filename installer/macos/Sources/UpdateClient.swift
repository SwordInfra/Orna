import Foundation
import Darwin
import CryptoKit

struct UpdateRelease: Decodable, Equatable {
    let version: String
    let sha256: String
    let size: Int64
    static let origin = "https://assets.swordlab.dev"
    var downloadURL: URL {
        URL(string: Self.origin + "/orna/macos/releases/\(sha256)/Orna-Installer-\(version).dmg")!
    }
}
private struct SignedUpdate: Decodable {
    let payload: String
    let signature: String
}

struct UpdateVerifier {
    let key: Curve25519.Signing.PublicKey
    init(publicKey: Data) throws { key = try Curve25519.Signing.PublicKey(rawRepresentation: publicKey) }
    func release(from data: Data) throws -> UpdateRelease {
        guard data.count <= 16_384,
              let envelope = try? JSONDecoder().decode(SignedUpdate.self, from: data),
              let payload = Data(base64Encoded: envelope.payload),
              let signature = Data(base64Encoded: envelope.signature),
              key.isValidSignature(signature, for: payload),
              let release = try? JSONDecoder().decode(UpdateRelease.self, from: payload),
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
    func check() async throws -> UpdateRelease {
        let session = session()
        defer { session.finishTasksAndInvalidate() }
        let url = URL(string: UpdateRelease.origin + "/orna/macos/update.json")!
        let (data, response) = try await session.data(for: request(url))
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == url else {
            throw InstallFailure(message: "Updates are temporarily unavailable.")
        }
        return try verifier.release(from: data)
    }
    func install(_ release: UpdateRelease, installedApp: URL, extensionFolder: URL) async throws -> String {
        let session = session()
        defer { session.finishTasksAndInvalidate() }
        let (file, response) = try await session.download(for: request(release.downloadURL))
        defer { try? fm.removeItem(at: file) }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == release.downloadURL else {
            throw InstallFailure(message: "Could not download the update.")
        }
        return try installVerified(file: file, release: release, installedApp: installedApp, extensionFolder: extensionFolder)
    }
    func installVerified(file: URL, release: UpdateRelease, installedApp: URL, extensionFolder: URL) throws -> String {
        let installer = ExtensionInstaller()
        let current = try installer.applicationVersion(at: installedApp)
        guard installer.compare(release.version, current) > 0 else {
            throw InstallFailure(message: "Orna is already up to date.")
        }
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
        let candidate = mount.appendingPathComponent("Orna.app")
        let payload = candidate.appendingPathComponent("Contents/Resources/Extension")
        guard (try? fm.destinationOfSymbolicLink(atPath: candidate.path)) == nil,
              try installer.applicationVersion(at: candidate) == release.version,
              try installer.manifest(at: payload).version == release.version else {
            throw InstallFailure(message: "The downloaded version does not match.")
        }
        try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", candidate.path])
        return try installer.install(payload: payload, destination: extensionFolder, companion: candidate, applicationDestination: installedApp)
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
