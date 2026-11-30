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

// Companion and extension updates commit as one operation; a second swap failure
// must leave both old versions installed.
func companion(_ name: String, _ version: String, _ payload: URL) throws -> URL {
    let app = root.appendingPathComponent(name + ".app")
    let resources = app.appendingPathComponent("Contents/Resources")
    try fm.createDirectory(at: resources, withIntermediateDirectories: true)
    try fm.copyItem(at: payload, to: resources.appendingPathComponent("Extension"))
    try PropertyListSerialization.data(fromPropertyList: ["CFBundleIdentifier": "dev.swordlab.orna", "CFBundleShortVersionString": version], format: .xml, options: 0).write(to: app.appendingPathComponent("Contents/Info.plist"))
    return app
}
let app1 = try companion("one", "1.0.0", first)
let app2 = try companion("two", "1.1.0", second)
let appDest = root.appendingPathComponent("Applications/Orna.app")
let extDest = root.appendingPathComponent("paired/Extension")
_ = try installer.install(payload: first, destination: extDest, companion: app1, applicationDestination: appDest)
precondition((try! installer.applicationVersion(at: appDest)) == "1.0.0")
do {
    _ = try installer.install(payload: second, destination: extDest, companion: app2, applicationDestination: appDest, beforeApplicationCommit: { throw InstallFailure(message: "Simulated companion failure") })
    fatalError("Expected rollback")
} catch { }
precondition((try! installer.manifest(at: extDest)).version == "1.0.0")
precondition((try! installer.applicationVersion(at: appDest)) == "1.0.0")
_ = try installer.install(payload: second, destination: extDest, companion: app2, applicationDestination: appDest)
precondition((try! installer.applicationVersion(at: appDest)) == "1.1.0")
precondition((try! installer.manifest(at: extDest)).version == "1.1.0")
do { _ = try installer.install(payload: first, destination: extDest, companion: app1, applicationDestination: appDest); fatalError("Expected downgrade rejection") } catch { }
print("PASS: paired companion install, update and rollback")

let signingKey = Curve25519.Signing.PrivateKey()
let verifier = try UpdateVerifier(publicKey: signingKey.publicKey.rawRepresentation)
func envelope(_ version: String, _ hash: String, _ size: Int64, _ key: Curve25519.Signing.PrivateKey) throws -> Data {
    let bytes = try JSONSerialization.data(withJSONObject: ["version": version, "sha256": hash, "size": size])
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

if CommandLine.arguments.count == 3 {
    let dmg = URL(fileURLWithPath: CommandLine.arguments[1])
    let realPayload = URL(fileURLWithPath: CommandLine.arguments[2])
    let realManifest = try installer.manifest(at: realPayload)
    let oldPayload = try payload("old-real-payload", "0.0.1", realManifest.key!)
    let oldApp = try companion("old-real", "0.0.1", oldPayload)
    let realApp = root.appendingPathComponent("Actual/Orna.app")
    let realExtension = root.appendingPathComponent("Actual/Extension")
    _ = try installer.install(payload: oldPayload, destination: realExtension, companion: oldApp, applicationDestination: realApp)
    let bytes = try Data(contentsOf: dmg, options: [.mappedIfSafe])
    let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    let realRelease = try verifier.release(from: envelope(realManifest.version, hash, Int64(bytes.count), signingKey))
    let updater = try UpdateClient(publicKey: signingKey.publicKey.rawRepresentation)
    _ = try updater.installVerified(file: dmg, release: realRelease, installedApp: realApp, extensionFolder: realExtension)
    precondition((try! installer.applicationVersion(at: realApp)) == realManifest.version)
    precondition((try! installer.manifest(at: realExtension)).version == realManifest.version)
    do { _ = try updater.installVerified(file: dmg, release: realRelease, installedApp: realApp, extensionFolder: realExtension); fatalError("Expected stale update rejection") } catch { }
    print("PASS: verified real DMG upgrades the companion and extension")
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
precondition((try! intent("0.9.0")) == .blocked)
_ = try installer.install(payload: first, destination: stateExt, companion: app1, applicationDestination: stateApp)
precondition((try! intent("1.0.0")) == .open)
precondition((try! intent("1.1.0")) == .update)
precondition((try! intent("0.9.0")) == .newer)
try fm.removeItem(at: stateExt)
precondition((try! intent("1.0.0")) == .repair)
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
let translocatedManager = try companion("translocated", "1.1.0", second)
let alternate = root.appendingPathComponent("User Applications/Orna.app")
_ = try installer.install(payload: second, destination: stateExt, companion: app2, applicationDestination: installedManager)
_ = try installer.install(payload: first, destination: root.appendingPathComponent("alternate-extension"), companion: app1, applicationDestination: alternate)
let installedCandidates = [alternate, installedManager]
let direct = try installer.managerLaunch(source: installedManager, candidates: installedCandidates)
precondition(direct == .manage(installedManager, "1.1.0"))
let translocated = try installer.managerLaunch(source: translocatedManager, candidates: installedCandidates)
precondition(translocated == .manage(installedManager, "1.1.0"))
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

let setupFolder = root.appendingPathComponent("Setup/Extension")
try fm.createDirectory(at: setupFolder, withIntermediateDirectories: true)
precondition(installer.needsBrowserSetup(at: setupFolder))
precondition(installer.shouldPresentBrowserSetup(intent: .install, folder: setupFolder))
precondition(installer.shouldPresentBrowserSetup(intent: .update, folder: setupFolder))
try installer.completeBrowserSetup(at: setupFolder)
precondition(!installer.needsBrowserSetup(at: setupFolder))
precondition(installer.shouldPresentBrowserSetup(intent: .install, folder: setupFolder))
precondition(!installer.shouldPresentBrowserSetup(intent: .update, folder: setupFolder))
print("PASS: setup is pending until explicitly completed")
