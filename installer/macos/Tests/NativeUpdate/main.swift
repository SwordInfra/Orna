import Foundation

let release = UpdateRelease(kind: .extensionPackage, version: "1.2.0", sha256: String(repeating: "a", count: 64), size: 1)
var downloads = 0
var installed = "1.1.0"
let service = NativeUpdateService(current: { installed }, check: { release }, install: { candidate in
    downloads += 1
    installed = candidate.version
    return candidate.version
})
func command(_ body: [String: String]) async throws -> [String: String] {
    let result = try await service.handle(JSONSerialization.data(withJSONObject: body))
    return try JSONSerialization.jsonObject(with: result) as! [String: String]
}
let available = try await command(["command":"checkUpdate"])
precondition(available["availableVersion"] == "1.2.0" && downloads == 0)
for invalid in [["command":"installUpdate"], ["command":"installUpdate","targetVersion":"1.3.0"], ["command":"installUpdate","targetVersion":"../bad"], ["command":"unknown"]] {
    do { _ = try await command(invalid); fatalError("Expected rejection") } catch {}
}
precondition(downloads == 0)
let upgraded = try await command(["command":"installUpdate","targetVersion":"1.2.0"])
precondition(upgraded["installedVersion"] == "1.2.0" && downloads == 1)
_ = try await command(["command":"installUpdate","targetVersion":"1.2.0"])
precondition(downloads == 1)
print("PASS: read-only check, explicit target, stale feed rejection, idempotent installation")

let hostRelease = UpdateRelease(kind: .installer, version: "1.2.5", sha256: String(repeating: "b", count: 64), size: 1)
var hostInstalled = "1.2.4"
var hostDownloads = 0
let hostService = NativeUpdateService(current: { hostInstalled }, check: { hostRelease }, install: { candidate in
    hostDownloads += 1
    hostInstalled = candidate.version
    return candidate.version
}, kind: .installer)
let hostCheck = try await hostService.handle(JSONSerialization.data(withJSONObject: ["command":"checkUpdate"]))
let hostOffer = try JSONSerialization.jsonObject(with: hostCheck) as! [String:String]
precondition(hostOffer["availableVersion"] == "1.2.5" && hostDownloads == 0)
_ = try await hostService.handle(JSONSerialization.data(withJSONObject: ["command":"installUpdate","targetVersion":"1.2.5"]))
precondition(hostInstalled == "1.2.5" && hostDownloads == 1)
print("PASS: separately approved host update")
