import Foundation
import Vision
import AppKit
import CoreGraphics

// Read the actual screen, not simulated preferences. Coordinates are in
// macOS desktop points (Vision uses normalized bottom-left coordinates).
let imageURL = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
// Include small System Settings hints and browser buttons on 1080p runners.
request.minimumTextHeight = 0.005
// The small modal title may be missed during a full-screen request.
if CommandLine.arguments.count > 2 && CommandLine.arguments[2] == "modal" {
    request.regionOfInterest = CGRect(x: 0.33, y: 0.29, width: 0.34, height: 0.45)
}
try VNImageRequestHandler(url: imageURL).perform([request])
let screen = CGDisplayBounds(CGMainDisplayID())
let lines: [[String: Any]] = (request.results ?? []).compactMap { observation in
    guard let candidate = observation.topCandidates(1).first else { return nil }
    let box = observation.boundingBox
    return ["text": candidate.string,
            "x": Int(screen.minX + box.midX * screen.width),
            "y": Int(screen.minY + (1 - box.midY) * screen.height)]
}
let data = try JSONSerialization.data(withJSONObject: lines)
print(String(decoding: data, as: UTF8.self))
