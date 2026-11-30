import AppKit
import Foundation
let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
if let iconURL = Bundle.main.resourceURL?.appendingPathComponent("Extension/src/assets/icon-128.png"), let icon = NSImage(contentsOf: iconURL) { app.applicationIconImage = icon }
let destination = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/SwordLab/Orna/Extension", isDirectory: true)
let confirm = NSAlert()
confirm.messageText = "Install Orna"
confirm.informativeText = "Install or update Orna in your permanent application data folder. No administrator access is required. Existing browser reading records are not removed. The first installation requires Developer mode in Chrome or Edge."
confirm.addButton(withTitle: "Install")
confirm.addButton(withTitle: "Cancel")
guard confirm.runModal() == .alertFirstButtonReturn else { exit(0) }
do {
    guard let payload = Bundle.main.resourceURL?.appendingPathComponent("Extension", isDirectory: true) else { throw InstallFailure(message: "Missing installation payload.") }
    let version = try ExtensionInstaller().install(payload: payload, destination: destination)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(destination.path, forType: .string)
    let done = NSAlert()
    done.messageText = "Orna \(version) is ready"
    done.informativeText = "The permanent folder path has been copied.\n\nFirst installation:\n1. Open chrome://extensions or edge://extensions.\n2. Enable Developer mode and choose Load unpacked.\n3. Press Command–Shift–G, paste the copied path, then select the folder.\n\nFor updates, click Reload on your existing Orna extension. Do not uninstall it."
    done.addButton(withTitle: "Show in Finder")
    done.addButton(withTitle: "Done")
    if done.runModal() == .alertFirstButtonReturn { NSWorkspace.shared.activateFileViewerSelecting([destination]) }
} catch {
    NSAlert(error: error).runModal()
    exit(1)
}
