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
