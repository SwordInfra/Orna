import Foundation
import Darwin

// Separate from the activation protocol: status/check never downloads or
// installs. Only an explicit, version-bound install command can do so.
struct NativeUpdateService {
    let current: () throws -> String
    let check: () async throws -> UpdateRelease
    let install: (UpdateRelease) async throws -> String
    var kind: ReleaseKind = .extensionPackage

    func handle(_ data: Data) async throws -> Data {
        guard let request = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let command = request["command"] as? String else {
            throw InstallFailure(message: "Invalid update command.")
        }
        let installer = ExtensionInstaller()
        let installed = try current()
        var result = ["protocolVersion": "1", "installedVersion": installed]
        switch command {
        case "checkUpdate":
            let release = try await check()
            guard release.kind == kind else { throw InstallFailure(message: "Wrong update type.") }
            if installer.compare(release.version, installed) > 0 { result["availableVersion"] = release.version }
        case "installUpdate":
            guard let target = request["targetVersion"] as? String, NativeActivation.validVersion(target) else {
                throw InstallFailure(message: "Missing or invalid approved update version.")
            }
            if installer.compare(target, installed) > 0 {
                let release = try await check()
                guard release.kind == kind, release.version == target else {
                    throw InstallFailure(message: "The available version changed. Check for updates again.")
                }
                result["installedVersion"] = try await install(release)
            }
        default:
            throw InstallFailure(message: "Unknown update command.")
        }
        return try JSONSerialization.data(withJSONObject: result)
    }
}

enum NativeUpdateHost {
    static func handle(_ data: Data, application: URL, folder: URL = ExtensionInstaller.destination()) async throws -> Data {
        let installer = ExtensionInstaller()
        let key = try installer.applicationKey(at: application)
        let keyURL = application.appendingPathComponent("Contents/Resources/UpdatePublicKey.txt")
        guard let publicKey = Data(base64Encoded: try String(contentsOf: keyURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)) else {
            throw InstallFailure(message: "Missing update verification key.")
        }
        let client = try UpdateClient(publicKey: publicKey)
        let service = NativeUpdateService(current: {
            let manifest = try installer.manifest(at: folder)
            guard manifest.key == key else { throw InstallFailure(message: "Invalid installed extension identity.") }
            return manifest.version
        }, check: {
            try await client.check(kind: .extensionPackage)
        }, install: { release in
            try await client.installExtension(release, extensionFolder: folder, expectedKey: key, requireExisting: true)
        })
        // Serialize native-host downloads across Chrome and Edge. All actual
        // replacements still use the original shared .install.lock with the
        // companion application and uninstall.
        let request = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        let command = request?["command"] as? String
        let standalone = application.resolvingSymlinksInPath().standardizedFileURL.path == NativeActivation.hostRoot().resolvingSymlinksInPath().standardizedFileURL.path
        let hostService = NativeUpdateService(current: {
            try installer.applicationVersion(at: application)
        }, check: {
            try await client.check(kind: .installer)
        }, install: { release in
            guard standalone else { throw InstallFailure(message: "Run the latest Installer once to deploy the independent Native Host.") }
            return try await client.installHost(release, host: application)
        }, kind: .installer)
        if command == "installUpdate" || command == "installHostUpdate" {
            let lock = open(folder.deletingLastPathComponent().appendingPathComponent(".native-update.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
            guard lock >= 0 else { throw InstallFailure(message: "Cannot open update lock.") }
            defer { close(lock) }
            guard flock(lock, LOCK_EX | LOCK_NB) == 0 else { throw InstallFailure(message: "Another Orna update is running.") }
            if command == "installHostUpdate" {
                guard standalone, var body = request else { throw InstallFailure(message: "Native Host is not independently installed.") }
                body["command"] = "installUpdate"
                return try await hostService.handle(JSONSerialization.data(withJSONObject: body))
            }
            return try await service.handle(data)
        }
        let response = try await service.handle(data)
        if command == "checkUpdate", standalone,
           var result = try JSONSerialization.jsonObject(with: response) as? [String:String] {
            result["hostVersion"] = try installer.applicationVersion(at: application)
            do {
                let hostResponse = try await hostService.handle(data)
                if let offer = try JSONSerialization.jsonObject(with: hostResponse) as? [String:String] {
                    result["availableHostVersion"] = offer["availableVersion"]
                }
            } catch { result["hostCheckError"] = "1" }
            return try JSONSerialization.data(withJSONObject: result)
        }
        return response
    }

    static func run(application: URL) async -> Int32 {
        guard let header = NativeActivation.readExactly(4) else { return 1 }
        let size = Int(header[0]) | Int(header[1]) << 8 | Int(header[2]) << 16 | Int(header[3]) << 24
        guard size > 0, size <= 4096, let body = NativeActivation.readExactly(size) else { return 1 }
        let reply: Data
        do {
            if let request = try JSONSerialization.jsonObject(with: body) as? [String: Any], request["command"] != nil {
                do { reply = try await handle(body, application: application) }
                catch { reply = try JSONSerialization.data(withJSONObject: ["protocolVersion":"1", "error":error.localizedDescription]) }
            } else {
                reply = try NativeActivation.receive(body)
            }
        } catch { return 1 }
        var length = UInt32(reply.count).littleEndian
        FileHandle.standardOutput.write(Data(bytes: &length, count: 4))
        FileHandle.standardOutput.write(reply)
        return 0
    }
}
