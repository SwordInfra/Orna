import Foundation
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
