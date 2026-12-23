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
// The review panel and unsigned-profile warning are centered on the desktop.
// Magnify the actual pixels before OCR, then map the recognized text back
// to desktop points. A Vision region of interest alone can miss small buttons.
var screen = CGDisplayBounds(CGMainDisplayID())
if CommandLine.arguments.count > 2 && CommandLine.arguments[2] == "modal" {
    guard let source = CIImage(contentsOf: imageURL) else { exit(1) }
    let scale = source.extent.width / screen.width
    screen = screen.insetBy(dx: max(0, (screen.width - 720) / 2),
                            dy: max(0, (screen.height - 700) / 2))
    let crop = screen.applying(CGAffineTransform(scaleX: scale, y: scale))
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
