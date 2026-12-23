import Foundation
import Vision
import AppKit
import CoreGraphics
import CoreImage

// Read the actual screen, not simulated preferences. Coordinates are in
// macOS desktop points (Vision uses normalized bottom-left coordinates).
let imageURL = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
// Include small System Settings hints and browser buttons on 1080p runners.
request.minimumTextHeight = 0.005
// Magnify the screenshot itself. The system panel is centered on the display,
// while browser confirmation follows the title detected in the first pass.
let desktop = CGDisplayBounds(CGMainDisplayID())
var screen = desktop
if CommandLine.arguments.count > 2 {
    guard let source = CIImage(contentsOf: imageURL) else { exit(1) }
    if CommandLine.arguments[2] == "browser" {
        guard CommandLine.arguments.count == 5,
              let x = Int(CommandLine.arguments[3]), let y = Int(CommandLine.arguments[4]) else { exit(1) }
        screen = CGRect(x: x - 360, y: y - 70, width: 720, height: 460).intersection(desktop)
    } else {
        screen = desktop.insetBy(dx: max(0, (desktop.width - 720) / 2),
                                 dy: max(0, (desktop.height - 700) / 2))
    }
    // Desktop points start at the top left. Core Image pixels start at the bottom left.
    let scale = source.extent.width / desktop.width
    let crop = CGRect(x: screen.minX, y: desktop.maxY - screen.maxY,
                      width: screen.width, height: screen.height)
        .applying(CGAffineTransform(scaleX: scale, y: scale))
    let zoom = source.cropped(to: crop)
        .transformed(by: CGAffineTransform(translationX: -crop.minX, y: -crop.minY))
        .transformed(by: CGAffineTransform(scaleX: 2, y: 2))
    try VNImageRequestHandler(ciImage: zoom, options: [:]).perform([request])
} else {
    try VNImageRequestHandler(url: imageURL).perform([request])
}
let lines: [[String: Any]] = (request.results ?? []).compactMap { observation in
    guard let candidate = observation.topCandidates(1).first else { return nil }
    let box = observation.boundingBox
    return ["text": candidate.string,
            "x": Int(screen.minX + box.midX * screen.width),
            "y": Int(screen.minY + (1 - box.midY) * screen.height)]
}
let data = try JSONSerialization.data(withJSONObject: lines)
print(String(decoding: data, as: UTF8.self))
