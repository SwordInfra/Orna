import UIKit
import Photos
import ImageIO
import UniformTypeIdentifiers

/// One export at a time, owned by the mounted Reader. Photos receives only
/// sanitized pixels. Sharing may also include Orna's fixed public URL.
@MainActor
final class BookmarkExport {
    struct Actions {
        let authorize: @MainActor () async -> PHAuthorizationStatus
        let write: @MainActor (Data) async throws -> Void
        let present: @MainActor (UIActivityViewController, UIView) -> Bool
    }

    private static let system = Actions(
        authorize: {
            let status = PHPhotoLibrary.authorizationStatus(for: .addOnly)
            guard status == .notDetermined else { return status }
            return await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        },
        write: { png in
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: png, options: nil)
            }
        },
        present: { panel, source in
            guard let window = source.window, let presenter = window.rootViewController,
                  presenter.viewIfLoaded?.window === window, presenter.presentedViewController == nil,
                  !presenter.isBeingDismissed else { return false }
            presenter.present(panel, animated: true)
            return true
        }
    )

    private let actions: Actions
    private var pending: UUID?
    private weak var panel: UIActivityViewController?
    private var reply: CheckedContinuation<String, Never>?

    init(actions: Actions? = nil) { self.actions = actions ?? Self.system }

    // Check the encoded length before allocating the decoded buffer. Require
    // a complete, single-frame PNG of the expected size before decoding pixels.
    nonisolated static func sanitizedPNG(_ encoded: String) -> Data? {
        let limit = 8 * 1024 * 1024
        guard encoded.utf8.count <= ((limit + 2) / 3) * 4,
              let bytes = Data(base64Encoded: encoded), bytes.count <= limit,
              bytes.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
              bytes.suffix(12) == Data([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]),
              let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let type = CGImageSourceGetType(source), type as String == UTType.png.identifier,
              CGImageSourceGetCount(source) == 1,
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = info[kCGImagePropertyPixelWidth] as? Int, width == 1080,
              let height = info[kCGImagePropertyPixelHeight] as? Int, (1200...8192).contains(height),
              let image = CGImageSourceCreateImageAtIndex(
                source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
              ),
              image.width == width, image.height == height,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let canvas = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                     bytesPerRow: 0, space: space,
                                     bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }

        // Draw into a fresh sRGB bitmap to drop metadata and custom profiles.
        canvas.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
        let output = NSMutableData()
        guard CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete,
              let pixels = canvas.makeImage(),
              let destination = CGImageDestinationCreateWithData(output as CFMutableData, UTType.png.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(destination, pixels, nil)
        guard CGImageDestinationFinalize(destination), output.length <= limit else { return nil }
        return output as Data
    }

    func handle(_ body: [String: Any], from source: UIView,
                active: @escaping @MainActor () -> Bool) async -> String {
        guard body["type"] as? String == "bookmark",
              let action = body["action"] as? String, action == "save" || action == "share",
              let encoded = body["png"] as? String else { return "failed" }
        let includeWebsite: Bool
        if let flag = body["includeWebsite"] {
            // WebKit bridges both JS numbers and booleans to NSNumber.
            guard action == "share", body.count == 4, let value = flag as? NSNumber,
                  CFGetTypeID(value) == CFBooleanGetTypeID() else { return "failed" }
            includeWebsite = value.boolValue
        } else {
            guard body.count == 3 else { return "failed" }
            includeWebsite = false
        }
        guard pending == nil, !Task.isCancelled, active() else { return "cancelled" }
        let id = UUID()
        pending = id
        defer { if pending == id { pending = nil } }

        let data = await Task.detached(priority: .userInitiated) {
            autoreleasepool { Self.sanitizedPNG(encoded) }
        }.value
        guard pending == id, !Task.isCancelled, active() else { return "cancelled" }
        guard let png = data else { return "failed" }

        if action == "share" {
            return await share(png, includeWebsite: includeWebsite, from: source, id: id, active: active)
        }

        let status = await actions.authorize()
        guard pending == id, !Task.isCancelled else { return "cancelled" }
        guard status == .authorized || status == .limited else { return "denied" }
        // A system permission prompt can briefly deactivate the scene. Wait
        // for the same Reader to regain its live lease before committing.
        for _ in 0..<50 {
            if active() { break }
            guard pending == id, !Task.isCancelled, let scene = source.window?.windowScene,
                  scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive
            else { return "cancelled" }
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return "cancelled" }
        }
        guard pending == id, !Task.isCancelled else { return "cancelled" }
        // The permission dialog may outlive the reader's foreground check.
        // Let the user retry instead of silently losing a requested save.
        guard active() else { return "failed" }
        do {
            try await actions.write(png)
            return pending == id && !Task.isCancelled ? "saved" : "cancelled"
        } catch { return "failed" }
    }

    static func shareItems(_ image: UIImage, includeWebsite: Bool) -> [Any] {
        if includeWebsite, let website = URL(string: "https://swordlab.dev/products/orna/") {
            return [image, website]
        }
        return [image]
    }

    private func share(_ png: Data, includeWebsite: Bool, from source: UIView, id: UUID,
                       active: @escaping @MainActor () -> Bool) async -> String {
        guard let image = UIImage(data: png) else { return "failed" }
        let items = Self.shareItems(image, includeWebsite: includeWebsite)
        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        if let anchor = sheet.popoverPresentationController {
            anchor.sourceView = source
            anchor.sourceRect = CGRect(x: source.bounds.midX, y: source.bounds.midY, width: 1, height: 1)
            anchor.permittedArrowDirections = []
        }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard pending == id, !Task.isCancelled, active() else {
                    continuation.resume(returning: "cancelled")
                    return
                }
                panel = sheet
                reply = continuation
                sheet.completionWithItemsHandler = { [weak self] _, completed, _, error in
                    let result = error != nil ? "failed" : (completed ? "shared" : "cancelled")
                    Task { @MainActor in self?.finish(id, result: result) }
                }
                if !actions.present(sheet, source) { finish(id, result: "failed") }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                if self?.pending == id { self?.cancel() }
            }
        }
    }

    private func finish(_ id: UUID, result: String) {
        guard id == pending else { return }
        panel?.completionWithItemsHandler = nil
        panel = nil
        let continuation = reply
        reply = nil
        continuation?.resume(returning: result)
    }

    func cancel() {
        guard let id = pending else { return }
        let presented = panel
        finish(id, result: "cancelled")
        pending = nil
        if presented?.presentingViewController != nil { presented?.dismiss(animated: false) }
    }
}
