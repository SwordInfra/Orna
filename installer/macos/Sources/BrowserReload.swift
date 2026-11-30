import AppKit

// Chromium does not expose an OS API to reload another installed extension.
// The user chooses a browser; never modify its profile or force-quit it.
enum BrowserReload {
    static func open() {
        let available = InstallerBrowser.allCases.compactMap { browser -> (InstallerBrowser, URL)? in
            guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser.bundleID) else { return nil }
            return (browser, url)
        }
        guard !available.isEmpty else {
            let alert = NSAlert()
            alert.messageText = "Open Chrome or Edge"
            alert.informativeText = "In Extensions, click Reload on Orna."
            alert.runModal()
            return
        }
        let alert = NSAlert()
        alert.messageText = "Reload Orna in your browser"
        alert.informativeText = "Open Extensions and click Reload on Orna. Do not remove the extension."
        for (browser, _) in available { alert.addButton(withTitle: "Open " + browser.name) }
        alert.addButton(withTitle: "Cancel")
        let index = alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
        guard available.indices.contains(index) else { return }
        let (browser, url) = available[index]
        NSWorkspace.shared.open([browser.extensionsURL], withApplicationAt: url, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            if let error = error {
                DispatchQueue.main.async { NSAlert(error: error).runModal() }
            }
        }
    }
}
