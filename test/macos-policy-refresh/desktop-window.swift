// CI-only observation of ordinary windows and activation of the original
// application. No AppleEvents, accessibility privilege or security changes.
import AppKit
import CoreGraphics
import Foundation

let mode = CommandLine.arguments[1]
guard let pid = Int32(CommandLine.arguments[2]) else { exit(1) }
if mode == "activate" {
    guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { exit(1) }
    _ = app.activate(options: [.activateIgnoringOtherApps])
    exit(0)
}
if mode == "focus-address" {
    // Send the ordinary Command-L shortcut only to the currently foreground
    // fixture browser. This is setup, not part of the native refresh.
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
          let down = CGEvent(keyboardEventSource: nil, virtualKey: 37, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: 37, keyDown: false) else { exit(1) }
    down.flags = .maskCommand
    up.flags = .maskCommand
    down.post(tap: .cghidEventTap)
    up.post(tap: .cghidEventTap)
    exit(0)
}
let windows = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
let ids = windows.compactMap { window -> Int? in
    guard (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
          (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
          let bounds = window[kCGWindowBounds as String] as? [String: CGFloat],
          (bounds["Width"] ?? 0) >= 300, (bounds["Height"] ?? 0) >= 200 else { return nil }
    return (window[kCGWindowNumber as String] as? NSNumber)?.intValue
}.sorted()
let json = try JSONSerialization.data(withJSONObject: ids)
print(String(decoding: json, as: UTF8.self))
