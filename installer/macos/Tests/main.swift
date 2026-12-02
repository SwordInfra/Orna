import Foundation
import CryptoKit
let fm = FileManager.default
let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try fm.createDirectory(at: root, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: root) }
func payload(_ name: String, _ version: String, _ key: String) throws -> URL {
    let url = root.appendingPathComponent(name)
    try fm.createDirectory(at: url, withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["manifest_version":3,"version":version,"key":key]).write(to: url.appendingPathComponent("manifest.json"))
    return url
}
let installer = ExtensionInstaller()
let home = root.appendingPathComponent("Test User", isDirectory: true)
precondition(ExtensionInstaller.destination(in: home).path == home.path + "/Library/Application Support/SwordLab/Orna/Extension")
precondition(InstallerBrowser.edge.bundleID == "com.microsoft.edgemac")
precondition(InstallerBrowser.chrome.bundleID == "com.google.Chrome")
precondition(InstallerBrowser.edge.extensionsURL.absoluteString == "edge://extensions/")
precondition(InstallerBrowser.chrome.extensionsURL.absoluteString == "chrome://extensions/")
let dest = root.appendingPathComponent("permanent/Extension")
let first = try payload("v1", "1.0.0", "YWJj")
let second = try payload("v2", "1.1.0", "YWJj")
try Data("runtime-v1".utf8).write(to: first.appendingPathComponent("runtime.js"))
try Data("runtime-v2".utf8).write(to: second.appendingPathComponent("runtime.js"))
let different = try payload("wrong", "2.0.0", "ZGVm")
let v1 = try installer.install(payload: first, destination: dest)
precondition(v1 == "1.0.0")
let installedV1 = try String(contentsOf: dest.appendingPathComponent("runtime.js"), encoding: .utf8)
precondition(installedV1 == "runtime-v1")
try Data("obsolete".utf8).write(to: dest.appendingPathComponent("old.js"))
let v2 = try installer.install(payload: second, destination: dest)
precondition(v2 == "1.1.0")
let installedV2 = try String(contentsOf: dest.appendingPathComponent("runtime.js"), encoding: .utf8)
precondition(installedV2 == "runtime-v2")
try Data("corrupt".utf8).write(to: dest.appendingPathComponent("runtime.js"))
let repaired = try installer.install(payload: second, destination: dest)
precondition(repaired == "1.1.0")
let repairedContent = try String(contentsOf: dest.appendingPathComponent("runtime.js"), encoding: .utf8)
precondition(repairedContent == "runtime-v2")
precondition(!fm.fileExists(atPath: dest.appendingPathComponent("old.js").path))
for p in [first, different] {
    do { _ = try installer.install(payload: p, destination: dest); fatalError("Expected rejection") } catch { }
    let current = try installer.manifest(at: dest)
    precondition(current.version == "1.1.0")
}
let link = root.appendingPathComponent("link")
try fm.createSymbolicLink(at: link, withDestinationURL: dest)
do { _ = try installer.install(payload: second, destination: link); fatalError("Expected symlink rejection") } catch { }
print("PASS: install, update, stale file removal, downgrade, key change and symlink rejection")

// First installation may commit independent companion and extension versions together; a second swap failure
// must leave both old versions installed.
func companion(_ name: String, _ version: String, _ payload: URL) throws -> URL {
    let app = root.appendingPathComponent(name + ".app")
    let resources = app.appendingPathComponent("Contents/Resources")
    try fm.createDirectory(at: resources, withIntermediateDirectories: true)
    try Data((try installer.manifest(at: payload).key!).utf8).write(to: resources.appendingPathComponent("ExtensionPublicKey.txt"))
    try PropertyListSerialization.data(fromPropertyList: ["CFBundleIdentifier": "dev.swordlab.orna", "CFBundleShortVersionString": version], format: .xml, options: 0).write(to: app.appendingPathComponent("Contents/Info.plist"))
    return app
}
let app1 = try companion("one", "5.0.0", first)
let app2 = try companion("two", "5.1.0", second)
let appDest = root.appendingPathComponent("Applications/Orna.app")
let extDest = root.appendingPathComponent("paired/Extension")
_ = try installer.install(payload: first, destination: extDest, companion: app1, applicationDestination: appDest)
precondition((try! installer.applicationVersion(at: appDest)) == "5.0.0")
do {
    _ = try installer.install(payload: second, destination: extDest, companion: app2, applicationDestination: appDest, beforeApplicationCommit: { throw InstallFailure(message: "Simulated companion failure") })
    fatalError("Expected rollback")
} catch { }
precondition((try! installer.manifest(at: extDest)).version == "1.0.0")
precondition((try! installer.applicationVersion(at: appDest)) == "5.0.0")
_ = try installer.install(payload: second, destination: extDest, companion: app2, applicationDestination: appDest)
precondition((try! installer.applicationVersion(at: appDest)) == "5.1.0")
precondition((try! installer.manifest(at: extDest)).version == "1.1.0")
do { _ = try installer.install(payload: first, destination: extDest, companion: app1, applicationDestination: appDest); fatalError("Expected downgrade rejection") } catch { }
print("PASS: paired companion install, update and rollback")

// Native-only upgrades must not replace, downgrade, or read the extension files.
let independentApp = try companion("native-only", "5.2.0", first)
try installer.installApplication(companion: independentApp, destination: appDest, extensionFolder: extDest)
precondition((try! installer.applicationVersion(at: appDest)) == "5.2.0")
precondition((try! installer.manifest(at: extDest)).version == "1.1.0")
do {
    try installer.installApplication(companion: app2, destination: appDest, extensionFolder: extDest)
    fatalError("Expected native downgrade rejection")
} catch { }
precondition(!fm.fileExists(atPath: appDest.appendingPathComponent("Contents/Resources/Extension").path))
print("PASS: independent native-only updates")
let signingKey = Curve25519.Signing.PrivateKey()
let verifier = try UpdateVerifier(publicKey: signingKey.publicKey.rawRepresentation)
func envelope(_ version: String, _ hash: String, _ size: Int64, _ key: Curve25519.Signing.PrivateKey, kind: String = "installer") throws -> Data {
    let bytes = try JSONSerialization.data(withJSONObject: ["kind": kind, "version": version, "sha256": hash, "size": size])
    return try JSONSerialization.data(withJSONObject: ["payload": bytes.base64EncodedString(), "signature": key.signature(for: bytes).base64EncodedString()])
}
let sample = root.appendingPathComponent("sample.dmg")
let sampleBytes = Data("payload".utf8)
try sampleBytes.write(to: sample)
let sampleHash = SHA256.hash(data: sampleBytes).map { String(format: "%02x", $0) }.joined()
let signed = try envelope("2.0.0", sampleHash, Int64(sampleBytes.count), signingKey)
let parsed = try verifier.release(from: signed)
precondition(parsed.version == "2.0.0")
precondition(parsed.downloadURL.absoluteString == "https://assets.swordlab.dev/orna/macos/releases/\(sampleHash)/Orna-Installer-2.0.0.dmg")
try verifier.verify(file: sample, release: parsed)
for invalid in [try envelope("2.0.0", sampleHash, 7, Curve25519.Signing.PrivateKey()), try envelope("../x", sampleHash, 7, signingKey), try envelope("2.0.0", "bad", 7, signingKey), try envelope("2.0.0", sampleHash, 0, signingKey)] {
    do { _ = try verifier.release(from: invalid); fatalError("Expected invalid feed rejection") } catch { }
}
try Data("tamper!".utf8).write(to: sample)
do { try verifier.verify(file: sample, release: parsed); fatalError("Expected corrupt download rejection") } catch { }
print("PASS: update signature, version, URL, length and digest validation")

if CommandLine.arguments.count == 4 {
    let dmg = URL(fileURLWithPath: CommandLine.arguments[1])
    let zip = URL(fileURLWithPath: CommandLine.arguments[2])
    let realPayload = URL(fileURLWithPath: CommandLine.arguments[3])
    let realManifest = try installer.manifest(at: realPayload)
    let oldPayload = try payload("old-real-payload", "0.0.1", realManifest.key!)
    let oldApp = try companion("old-real", "0.0.1", oldPayload)
    let realApp = root.appendingPathComponent("Actual/Orna.app")
    let realExtension = root.appendingPathComponent("Actual/Extension")
    _ = try installer.install(payload: oldPayload, destination: realExtension, companion: oldApp, applicationDestination: realApp)
    let updater = try UpdateClient(publicKey: signingKey.publicKey.rawRepresentation)
    let zipBytes = try Data(contentsOf: zip, options: [.mappedIfSafe])
    let zipHash = SHA256.hash(data: zipBytes).map { String(format: "%02x", $0) }.joined()
    let zipEnvelope = try envelope(realManifest.version, zipHash, Int64(zipBytes.count), signingKey, kind: "extension")
    let extensionRelease = try verifier.release(from: zipEnvelope, kind: .extensionPackage)
    // The signed archive parser must fail even if malformed bytes were signed.
    let expectedPaths = try ExtensionArchive.paths(in: zipBytes)
    precondition(expectedPaths.contains("manifest.json"))
    var corrupt = zipBytes
    corrupt[0] = 0
    do { _ = try ExtensionArchive.paths(in: corrupt); fatalError("Accepted invalid local header") } catch { }
    let eocd = zipBytes.count - 22
    let central = (0..<4).reduce(0) { $0 | Int(zipBytes[eocd + 16 + $1]) << ($1 * 8) }
    var unsafeMode = zipBytes
    unsafeMode[central + 41] = 0xa1 // symbolic link, not a regular file
    do { _ = try ExtensionArchive.paths(in: unsafeMode); fatalError("Accepted symbolic link") } catch { }
    var unsafePath = zipBytes
    unsafePath[central + 46] = 46
    unsafePath[30] = 46 // matching local and central name, hidden/traversal prefix
    do { _ = try ExtensionArchive.paths(in: unsafePath); fatalError("Accepted hidden path") } catch { }
    do { _ = try updater.installExtensionVerified(file: zip, release: extensionRelease, extensionFolder: realExtension, expectedKey: "ZGVm"); fatalError("Accepted wrong identity") } catch { }
    precondition((try! installer.manifest(at: realExtension)).version == "0.0.1")
    let freshApp = root.appendingPathComponent("Fresh/Orna.app")
    let freshExtension = root.appendingPathComponent("Fresh/Extension")
    _ = try updater.installExtensionVerified(file: zip, release: extensionRelease, extensionFolder: freshExtension, expectedKey: realManifest.key!, companion: oldApp, applicationDestination: freshApp)
    precondition((try! installer.manifest(at: freshExtension)).version == realManifest.version)
    precondition((try! installer.applicationVersion(at: freshApp)) == "0.0.1")
    do { _ = try verifier.release(from: zipEnvelope); fatalError("Accepted extension as native update") } catch { }
    _ = try updater.installExtensionVerified(file: zip, release: extensionRelease, extensionFolder: realExtension, expectedKey: realManifest.key!)
    precondition((try! installer.manifest(at: realExtension)).version == realManifest.version)
    precondition((try! installer.applicationVersion(at: realApp)) == "0.0.1")
    let bytes = try Data(contentsOf: dmg, options: [.mappedIfSafe])
    let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    let nativeVersion = try String(contentsOfFile: "installer/macos/version.txt", encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
    let realRelease = try verifier.release(from: envelope(nativeVersion, hash, Int64(bytes.count), signingKey))
    let standaloneHost = root.appendingPathComponent("Actual/NativeHost")
    let oldHostBinary = oldApp.appendingPathComponent("Contents/Helpers/OrnaNativeHost")
    try fm.createDirectory(at: oldHostBinary.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("#!/bin/sh\nexit 0\n".utf8).write(to: oldHostBinary)
    try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: oldHostBinary.path)
    try Data(signingKey.publicKey.rawRepresentation.base64EncodedString().utf8).write(to: oldApp.appendingPathComponent("Contents/Resources/UpdatePublicKey.txt"))
    _ = try installer.installNativeHost(source: oldApp, destination: standaloneHost)
    let oldManagerVersion = try installer.applicationVersion(at: realApp)
    let hostInstalledVersion = try updater.installHostVerified(file: dmg, release: realRelease, host: standaloneHost)
    precondition(hostInstalledVersion == nativeVersion)
    precondition((try! installer.applicationVersion(at: realApp)) == oldManagerVersion)
    precondition((try! installer.manifest(at: realExtension)).version == realManifest.version)
    precondition(!fm.fileExists(atPath: standaloneHost.appendingPathComponent("Contents/MacOS/Orna").path))
    let retained = try installer.installNativeHost(source: oldApp, destination: standaloneHost)
    precondition(retained == nativeVersion)
    let independent = standaloneHost.appendingPathComponent("Contents/Helpers/OrnaNativeHost")
    let process = Process()
    process.executableURL = independent
    process.arguments = [NativeActivation.origin]
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    try process.run(); process.waitUntilExit()
    precondition(process.terminationStatus == 1)
    print("PASS: signed standalone host update, no manager or extension replacement, no downgrade")
    _ = try updater.installVerified(file: dmg, release: realRelease, installedApp: realApp, extensionFolder: realExtension)
    precondition((try! installer.applicationVersion(at: realApp)) == nativeVersion)
    precondition((try! installer.manifest(at: realExtension)).version == realManifest.version)
    do { _ = try updater.installVerified(file: dmg, release: realRelease, installedApp: realApp, extensionFolder: realExtension); fatalError("Expected stale update rejection") } catch { }
    print("PASS: real signed ZIP and DMG update independently")
}

// Installation intent depends on the companion, not merely legacy extension files.
let stateApp = root.appendingPathComponent("State/Orna.app")
let stateExt = root.appendingPathComponent("State/Extension")
func intent(_ version: String) throws -> InstallIntent {
    try installer.intent(incoming: version, key: "YWJj", application: stateApp, extensionFolder: stateExt)
}
precondition((try! intent("1.0.0")) == .install)
_ = try installer.install(payload: first, destination: stateExt)
precondition((try! intent("1.1.0")) == .install)
precondition((try! intent("0.9.0")) == .install)
_ = try installer.install(payload: first, destination: stateExt, companion: app1, applicationDestination: stateApp)
precondition((try! intent("5.0.0")) == .open)
precondition((try! intent("5.1.0")) == .update)
precondition((try! intent("4.0.0")) == .newer)
try fm.removeItem(at: stateExt)
precondition((try! intent("5.0.0")) == .repair)
_ = try installer.install(payload: first, destination: stateExt)
let profile = root.appendingPathComponent("BrowserProfile")
try fm.createDirectory(at: profile, withIntermediateDirectories: true)
let records = profile.appendingPathComponent("reading-records")
try Data("keep me".utf8).write(to: records)
do {
    try installer.uninstall(application: stateApp, extensionFolder: stateExt, removeExtension: true, beforeApplicationRemoval: { throw InstallFailure(message: "injected failure") })
    fatalError("Expected uninstall rollback")
} catch { }
precondition(fm.fileExists(atPath: stateApp.path) && fm.fileExists(atPath: stateExt.path))
try installer.uninstall(application: stateApp, extensionFolder: stateExt, removeExtension: false)
precondition(!fm.fileExists(atPath: stateApp.path) && fm.fileExists(atPath: stateExt.path))
_ = try installer.install(payload: first, destination: stateExt, companion: app1, applicationDestination: stateApp)
try installer.uninstall(application: stateApp, extensionFolder: stateExt, removeExtension: true)
precondition(!fm.fileExists(atPath: stateApp.path) && !fm.fileExists(atPath: stateExt.path))
precondition((try! Data(contentsOf: records)) == Data("keep me".utf8))
print("PASS: install state, same-version open, downgrade protection, uninstall rollback and browser data preservation")
_ = try installer.install(payload: first, destination: stateExt, companion: app1, applicationDestination: stateApp)
let foreignRuntime = root.appendingPathComponent("Foreign/Extension")
_ = try installer.install(payload: different, destination: foreignRuntime)
do {
    try installer.uninstall(application: stateApp, extensionFolder: foreignRuntime, removeExtension: true)
    fatalError("Expected foreign extension rejection")
} catch { }
precondition(fm.fileExists(atPath: stateApp.path) && fm.fileExists(atPath: foreignRuntime.path))
let appLink = root.appendingPathComponent("Linked.app")
try fm.createSymbolicLink(at: appLink, withDestinationURL: stateApp)
do {
    try installer.uninstall(application: appLink, extensionFolder: stateExt, removeExtension: true)
    fatalError("Expected uninstall symlink rejection")
} catch { }
precondition(fm.fileExists(atPath: stateApp.path) && fm.fileExists(atPath: stateExt.path))
try installer.uninstall(application: stateApp, extensionFolder: stateExt, removeExtension: true)

// Launch resolution must work even when LaunchServices executes a copy of
// the installed application from an App Translocation directory.
let installedManager = root.appendingPathComponent("ManagerTest/Applications/Orna.app")
let translocatedManager = try companion("translocated", "5.1.0", second)
let alternate = root.appendingPathComponent("User Applications/Orna.app")
_ = try installer.install(payload: second, destination: stateExt, companion: app2, applicationDestination: installedManager)
_ = try installer.install(payload: first, destination: root.appendingPathComponent("alternate-extension"), companion: app1, applicationDestination: alternate)
let installedCandidates = [alternate, installedManager]
let direct = try installer.managerLaunch(source: installedManager, candidates: installedCandidates)
precondition(direct == .manage(installedManager, "5.1.0"))
let translocated = try installer.managerLaunch(source: translocatedManager, candidates: installedCandidates)
precondition(translocated == .manage(installedManager, "5.1.0"))
let olderCopy = try installer.managerLaunch(source: app1, candidates: [installedManager])
precondition(olderCopy == .openInstalled(installedManager))
let noInstall = try installer.managerLaunch(source: translocatedManager, candidates: [])
precondition(noInstall == .installRequired)
let wrongApp = try companion("wrong-manager", "2.0.0", different)
let wrongKey = try installer.managerLaunch(source: wrongApp, candidates: [installedManager])
precondition(wrongKey == .installRequired)
let managerLink = root.appendingPathComponent("ManagerLink.app")
try fm.createSymbolicLink(at: managerLink, withDestinationURL: installedManager)
let linkedTarget = try installer.managerLaunch(source: translocatedManager, candidates: [managerLink])
precondition(linkedTarget == .installRequired)
print("PASS: installed manager launch, translocated copy, older copy and invalid targets")

// Native messaging status is scoped to the browser and anonymous profile.
let activationFolder = root.appendingPathComponent("Activation")
let activationProfile = UUID().uuidString
let reportData = try JSONSerialization.data(withJSONObject: ["version": "1.0.0", "browser": "chrome", "profile": activationProfile])
let response = try NativeActivation.receive(reportData, root: activationFolder, folder: dest)
let reply = try JSONSerialization.jsonObject(with: response) as! [String: String]
precondition(reply["version"] == "1.1.0")
precondition(reply["generation"] == "")
precondition(NativeActivation.reports(.chrome, root: activationFolder).map(\.version) == ["1.0.0"])
precondition(NativeActivation.reports(.edge, root: activationFolder).isEmpty)
try NativeActivation.requestRetry(version: "1.1.0", root: activationFolder)
let retryData = try NativeActivation.receive(reportData, root: activationFolder, folder: dest)
let retryReply = try JSONSerialization.jsonObject(with: retryData) as! [String: String]
precondition(UUID(uuidString: retryReply["generation"] ?? "") != nil)
let newReport = try JSONSerialization.data(withJSONObject: ["version": "1.1.0", "browser": "chrome", "profile": activationProfile])
_ = try NativeActivation.receive(newReport, root: activationFolder, folder: dest)
precondition(NativeActivation.reports(.chrome, root: activationFolder).map(\.version) == ["1.1.0"])
for malformed in [["version":"bad","browser":"chrome","profile":activationProfile], ["version":"1.0.0","browser":"../edge","profile":activationProfile], ["version":"1.0.0","browser":"edge","profile":"../file"]] {
    do {
        _ = try NativeActivation.receive(JSONSerialization.data(withJSONObject: malformed), root: activationFolder, folder: dest)
        fatalError("Expected invalid native message rejection")
    } catch {}
}
print("PASS: native activation host, version ACK, independent browser reports, retry generation and input validation")

// Host registration uses the headless helper, including on migration from
// earlier manifests, and unregisters only our own host paths.
let hostHome = root.appendingPathComponent("NativeHostHome")
let hostApp = try companion("NativeHostFixture", "1.2.4", second)
try Data("test-key".utf8).write(to: hostApp.appendingPathComponent("Contents/Resources/UpdatePublicKey.txt"))
let helper = hostApp.appendingPathComponent("Contents/Helpers/OrnaNativeHost")
try fm.createDirectory(at: helper.deletingLastPathComponent(), withIntermediateDirectories: true)
try Data("#!/bin/sh\nexit 0\n".utf8).write(to: helper)
try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
try NativeActivation.register(application: hostApp, browsers: [.chrome, .edge], home: hostHome)
for browser in InstallerBrowser.allCases {
    let hostURL = NativeActivation.hostManifest(browser, home: hostHome)
    let host = try JSONSerialization.jsonObject(with: Data(contentsOf: hostURL)) as! [String: Any]
    precondition(host["path"] as? String == NativeActivation.hostExecutable(home: hostHome).path)
    precondition(host["allowed_origins"] as? [String] == [NativeActivation.origin])
}
// Deleting the optional manager does not remove the registered host or its keys.
let independentHost = NativeActivation.hostRoot(home: hostHome)
let independentVersion = try installer.applicationVersion(at: independentHost)
precondition(independentVersion == "1.2.4")
try fm.removeItem(at: hostApp)
precondition(fm.isExecutableFile(atPath: NativeActivation.hostExecutable(home: hostHome).path))
let independentKey = try installer.applicationKey(at: independentHost)
precondition(independentKey == "YWJj")
// An older manifest is also removed if it belongs to this installation.
let oldHostURL = NativeActivation.hostManifest(.edge, home: hostHome)
try JSONSerialization.data(withJSONObject: ["path":hostApp.appendingPathComponent("Contents/MacOS/Orna").path,"name":NativeActivation.name]).write(to: oldHostURL)
NativeActivation.unregister(application: hostApp, home: hostHome, root: root.appendingPathComponent("UnusedActivation"))
precondition(!fm.fileExists(atPath: oldHostURL.path))
precondition(!fm.fileExists(atPath: NativeActivation.hostManifest(.chrome, home: hostHome).path))
print("PASS: dedicated native host registration and legacy cleanup")
