import Foundation

let fm = FileManager.default
let root = fm.temporaryDirectory.appendingPathComponent("orna-browser-setup-" + UUID().uuidString)
try fm.createDirectory(at: root, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: root) }
let dest = root.appendingPathComponent("Extension")
try fm.createDirectory(at: dest, withIntermediateDirectories: true)
try JSONSerialization.data(withJSONObject: ["manifest_version":3,"version":"1.1.0","key":"YWJj"]).write(to: dest.appendingPathComponent("manifest.json"))

// Read-only browser detection and independent verification.
let browserHome = root.appendingPathComponent("SetupHome")
let setupReports = root.appendingPathComponent("SetupReports")
func profilePrefs(_ browser: InstallerBrowser, name: String = "Default", dev: Bool,
                  path: String? = nil, disabled: Bool = false) throws {
    let browserRoot = BrowserSetupState.root(browser, home: browserHome)
    let directory = browserRoot.appendingPathComponent(name)
    try fm.createDirectory(at: directory, withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: ["profile":["last_used":name]]).write(to: browserRoot.appendingPathComponent("Local State"), options: .atomic)
    try JSONSerialization.data(withJSONObject: ["extensions":["ui":["developer_mode":dev]]]).write(to: directory.appendingPathComponent("Preferences"), options: .atomic)
    var settings: [String:Any] = [:]
    if let path = path { settings[BrowserSetupState.extensionID] = ["path":path,"disable_reasons":disabled ? [1] : []] as [String:Any] }
    try JSONSerialization.data(withJSONObject: ["extensions":["settings":settings]]).write(to: directory.appendingPathComponent("Secure Preferences"), options: .atomic)
}
func inspectSetup(_ browser: InstallerBrowser, running: Bool = true, now: TimeInterval = Date().timeIntervalSince1970) -> BrowserSetupState.Status {
    BrowserSetupState.inspect(browser, folder: dest, running: running, home: browserHome, reportsRoot: setupReports, now: now)
}
precondition(inspectSetup(.chrome).developer == .unknown)
precondition(inspectSetup(.edge).registration == .unknown)
try profilePrefs(.chrome, dev: false)
try profilePrefs(.edge, name: "Profile 2", dev: true)
precondition(inspectSetup(.chrome).stage == 0)
precondition(inspectSetup(.edge).stage == 1 && inspectSetup(.edge).profile == "Profile 2")
try profilePrefs(.chrome, dev: true)
precondition(inspectSetup(.chrome).stage == 1)
// A matching ID at a different directory is not the managed installation.
try profilePrefs(.chrome, dev: true, path: "/different/Extension")
precondition(inspectSetup(.chrome).registration == .missing)
try profilePrefs(.chrome, dev: true, path: dest.path)
precondition(inspectSetup(.chrome).stage == 2 && inspectSetup(.chrome).actionTitle == "Activate")
let setupChromeReport = try JSONSerialization.data(withJSONObject: ["version":"1.1.0","browser":"chrome","profile":UUID().uuidString])
_ = try NativeActivation.receive(setupChromeReport, root: setupReports, folder: dest)
let chromeReady = inspectSetup(.chrome)
let edgePending = inspectSetup(.edge)
precondition(chromeReady.verified && chromeReady.actionTitle == "Manage" && !edgePending.verified)
precondition(BrowserSetupState.allSelectedReady([.chrome], [.chrome:chromeReady,.edge:edgePending]))
precondition(!BrowserSetupState.allSelectedReady([.chrome,.edge], [.chrome:chromeReady,.edge:edgePending]))
precondition(!BrowserSetupState.allSelectedReady([], [.chrome:chromeReady]))
try profilePrefs(.edge, name: "Profile 2", dev: true, path: dest.path)
let setupEdgeReport = try JSONSerialization.data(withJSONObject: ["version":"1.1.0","browser":"edge","profile":UUID().uuidString])
_ = try NativeActivation.receive(setupEdgeReport, root: setupReports, folder: dest)
precondition(BrowserSetupState.allSelectedReady([.chrome,.edge], [.chrome:inspectSetup(.chrome),.edge:inspectSetup(.edge)]))
precondition(!inspectSetup(.edge, now: Date().timeIntervalSince1970 + 100).verified)
precondition(inspectSetup(.edge, running: false).summary.contains("Last verified"))
try profilePrefs(.edge, name: "Profile 2", dev: true, path: dest.path, disabled: true)
precondition(!inspectSetup(.edge).verified)
try profilePrefs(.edge, name: "Profile 2", dev: true)
precondition(!inspectSetup(.edge).verified && inspectSetup(.edge).actionTitle == "Set up")
print("PASS: independent Chrome/Edge detection, profile discovery, unknown state, managed path, ACK, disabled and removed registrations, single/multi-browser selection")
