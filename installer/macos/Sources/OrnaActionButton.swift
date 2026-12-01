import AppKit
import CoreGraphics

/// An NSButton with native keyboard, target/action and accessibility behavior,
/// but a full-height painted surface. AppKit's rounded bezel is a fixed-size
/// system glyph: increasing its frame alone does not increase its visible height.
final class OrnaActionButton: NSButton {
    enum Style: Equatable { case primary, secondary, destructive }
    static let primaryHeight: CGFloat = 36
    static let secondaryHeight: CGFloat = 32
    private let style: Style
    private static let trashIconSize: CGFloat = 12
    private static let iconGap: CGFloat = 6

    init(title: String, style: Style, target: AnyObject? = nil, action: Selector? = nil) {
        self.style = style
        super.init(frame: .zero)
        self.title = title
        self.target = target
        self.action = action
        isBordered = false
        setButtonType(.momentaryPushIn)
        font = .systemFont(ofSize: style == .destructive ? 12 : 13, weight: style == .primary ? .semibold : .medium)
        alignment = .center
        focusRingType = .exterior
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    private var purple: NSColor {
        NSColor(srgbRed: 117/255.0, green: 65/255.0, blue: 187/255.0, alpha: 1)
    }
    private var pressedPurple: NSColor {
        NSColor(srgbRed: 105/255.0, green: 52/255.0, blue: 181/255.0, alpha: 1)
    }
    private var outline: NSBezierPath {
        NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 6, yRadius: 6)
    }

    private var dangerFill: NSColor {
        NSColor(srgbRed: 166/255.0, green: 28/255.0, blue: 47/255.0, alpha: 1)
    }
    private var pressedDanger: NSColor {
        NSColor(srgbRed: 139/255.0, green: 23/255.0, blue: 39/255.0, alpha: 1)
    }

    private func drawTrash(at origin: NSPoint, color: NSColor) {
        let size = Self.trashIconSize
        // Use an explicit 12 pt line icon, not the NSButton cell's intrinsic
        // image size. Map top-down coordinates in either AppKit orientation.
        func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
            NSPoint(x: origin.x + x, y: origin.y + (isFlipped ? y : size - y))
        }
        let path = NSBezierPath()
        path.lineWidth = 1.15
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        path.move(to: point(1, 3)); path.line(to: point(11, 3))
        path.move(to: point(4, 3)); path.line(to: point(4, 1))
        path.line(to: point(8, 1)); path.line(to: point(8, 3))
        path.move(to: point(2.5, 3)); path.line(to: point(3.2, 11))
        path.line(to: point(8.8, 11)); path.line(to: point(9.5, 3))
        path.move(to: point(5, 5)); path.line(to: point(5, 9))
        path.move(to: point(7, 5)); path.line(to: point(7, 9))
        color.setStroke()
        path.stroke()
    }

    override func draw(_ dirtyRect: NSRect) {
        let pressed = cell?.isHighlighted == true
        let textColor: NSColor
        switch style {
        case .primary:
            let fill = pressed ? pressedPurple : purple
            (isEnabled ? fill : fill.withAlphaComponent(0.48)).setFill()
            textColor = isEnabled ? .white : NSColor.white.withAlphaComponent(0.85)
        case .secondary:
            (pressed ? NSColor.selectedControlColor : NSColor.controlBackgroundColor).setFill()
            textColor = isEnabled ? .labelColor : .disabledControlTextColor
        case .destructive:
            let fill = pressed ? pressedDanger : dangerFill
            (isEnabled ? fill : fill.withAlphaComponent(0.48)).setFill()
            textColor = isEnabled ? .white : NSColor.white.withAlphaComponent(0.85)
        }
        let path = outline
        path.fill()
        if style == .secondary {
            NSColor.separatorColor.setStroke()
            path.lineWidth = 1
            path.stroke()
        }
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font ?? NSFont.systemFont(ofSize: 13),
            .foregroundColor: textColor
        ]
        let text = title as NSString
        let size = text.size(withAttributes: attrs)
        var textX = bounds.midX - size.width / 2
        if style == .destructive {
            let iconSize = Self.trashIconSize
            let groupWidth = iconSize + Self.iconGap + size.width
            let groupX = bounds.midX - groupWidth / 2
            drawTrash(at: NSPoint(x: groupX, y: bounds.midY - iconSize / 2), color: textColor)
            textX = groupX + iconSize + Self.iconGap
        }
        text.draw(at: NSPoint(x: textX, y: bounds.midY - size.height / 2), withAttributes: attrs)
    }

    override func highlight(_ flag: Bool) {
        super.highlight(flag)
        needsDisplay = true
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        needsDisplay = true
    }

    override var focusRingMaskBounds: NSRect { bounds }
    override func drawFocusRingMask() { outline.fill() }

    /// The bitmap context is explicitly 8-bit premultiplied RGBA in sRGB.
    /// Sample its bytes directly: NSBitmapImageRep.colorAt/usingColorSpace
    /// can fail even when the diagnostic PNG contains the exact expected RGB.
    private struct VerificationBitmap {
        let pixelsWide: Int
        let pixelsHigh: Int
        let bytesPerRow: Int
        let bytes: Data
        let image: NSBitmapImageRep

        func matches(x: Int, y: Int, red: Int, green: Int, blue: Int,
                     tolerance: Int = 17, minimumAlpha: Int = 230) -> Bool {
            guard x >= 0, y >= 0, x < pixelsWide, y < pixelsHigh else { return false }
            let offset = y * bytesPerRow + x * 4
            let alpha = Int(bytes[offset + 3])
            guard alpha >= minimumAlpha, alpha > 0 else { return false }
            // Undo premultiplication before comparing the sRGB components.
            func component(_ index: Int) -> Int {
                (Int(bytes[offset + index]) * 255 + alpha / 2) / alpha
            }
            return abs(component(0) - red) <= tolerance &&
                   abs(component(1) - green) <= tolerance &&
                   abs(component(2) - blue) <= tolerance
        }
    }

    /// Render the same draw(_:) implementation used on screen into an
    /// explicit 2x sRGB bitmap. View caching is window-server dependent and
    /// can return empty or composited pixels before the AppKit event loop
    /// runs (as in the command-line installer smoke test).
    private func renderForVerification(appearance name: NSAppearance.Name) -> VerificationBitmap? {
        guard let appearance = NSAppearance(named: name),
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let scale: CGFloat = 2
        let width = Int((bounds.width * scale).rounded(.up))
        let height = Int((bounds.height * scale).rounded(.up))
        guard width > 0, height > 0,
              let context = CGContext(data: nil, width: width, height: height,
                                      bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: colorSpace,
                                      bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.clear(CGRect(x: 0, y: 0, width: width, height: height))
        context.scaleBy(x: scale, y: scale)
        if isFlipped {
            context.translateBy(x: 0, y: bounds.height)
            context.scaleBy(x: 1, y: -1)
        }
        context.translateBy(x: -bounds.minX, y: -bounds.minY)
        let previousAppearance = self.appearance
        let previousContext = NSGraphicsContext.current
        defer {
            NSGraphicsContext.current = previousContext
            self.appearance = previousAppearance
        }
        self.appearance = appearance
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: isFlipped)
        appearance.performAsCurrentDrawingAppearance {
            self.draw(self.bounds)
        }
        context.flush()
        guard let image = context.makeImage(), let data = context.data else { return nil }
        return VerificationBitmap(pixelsWide: width, pixelsHigh: height,
                                  bytesPerRow: context.bytesPerRow,
                                  bytes: Data(bytes: data, count: context.bytesPerRow * height),
                                  image: NSBitmapImageRep(cgImage: image))
    }

    private func logVerificationFailure(_ bitmap: VerificationBitmap, appearance: NSAppearance.Name, reason: String) {
        NSLog("Button '%@' [%@] verification failed: %@", title, appearance.rawValue, reason)
        guard let directory = ProcessInfo.processInfo.environment["ORNA_NATIVE_UI_SCREENSHOTS"],
              let png = bitmap.image.representation(using: .png, properties: [:]) else { return }
        let folder = URL(fileURLWithPath: directory, isDirectory: true)
        let name = style == .destructive ? "uninstall" : "primary"
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try png.write(to: folder.appendingPathComponent("failed-" + name + "-" + appearance.rawValue + ".png"), options: .atomic)
        } catch { NSLog("Could not write button diagnostic: %@", String(describing: error)) }
    }

    /// Verify the actual destructive control in both appearances: its glyph
    /// and title have room for symmetric padding, white foreground pixels are
    /// visible, and the red background fills the button height.
    func verifyDestructiveRendering() -> Bool {
        guard style == .destructive, bounds.height >= Self.secondaryHeight, isEnabled else { return false }
        let attrs: [NSAttributedString.Key: Any] = [.font: font ?? NSFont.systemFont(ofSize: 12)]
        let titleWidth = (title as NSString).size(withAttributes: attrs).width
        guard bounds.width >= titleWidth + Self.trashIconSize + Self.iconGap + 20 else { return false }
        for name in [NSAppearance.Name.aqua, .darkAqua] {
            guard let bitmap = renderForVerification(appearance: name),
                  bitmap.pixelsHigh > 0, bitmap.pixelsWide > 0 else {
                NSLog("Could not render button '%@' [%@]", title, name.rawValue)
                return false
            }
            let sx = CGFloat(bitmap.pixelsWide) / bounds.width
            let sy = CGFloat(bitmap.pixelsHigh) / bounds.height
            let iconX = bounds.midX - (Self.trashIconSize + Self.iconGap + titleWidth) / 2
            var iconPixels = 0
            var textPixels = 0
            for y in Int(4 * sy)..<Int((bounds.height - 4) * sy) {
                for x in Int(10 * sx)..<Int((bounds.width - 10) * sx) {
                    if bitmap.matches(x: x, y: y, red: 255, green: 255, blue: 255, tolerance: 43, minimumAlpha: 205) {
                        if CGFloat(x) / sx < iconX + Self.trashIconSize { iconPixels += 1 }
                        else if CGFloat(x) / sx > iconX + Self.trashIconSize + Self.iconGap { textPixels += 1 }
                    }
                }
            }
            let x = Int(10 * sx)
            let redPixels = (0..<bitmap.pixelsHigh).filter { y in
                bitmap.matches(x: x, y: y, red: 166, green: 28, blue: 47)
            }.count
            if iconPixels < 4 || textPixels < 4 ||
                CGFloat(redPixels) / CGFloat(bitmap.pixelsHigh) < 0.90 {
                logVerificationFailure(bitmap, appearance: name,
                    reason: "red rows \(redPixels)/\(bitmap.pixelsHigh); white icon pixels \(iconPixels); white text pixels \(textPixels)")
                return false
            }
            NSLog("PASS: %@ [%@] red rows %ld/%ld, white icon %ld, white text %ld", title, name.rawValue, redPixels, bitmap.pixelsHigh, iconPixels, textPixels)
        }
        return true
    }

    /// Run on the actual AppKit control, not just its frame. The uninterrupted
    /// vertical band avoids the label and samples the rendered pixels at 1x/2x.
    /// Both appearances must retain nearly the entire intended purple height.
    func verifyRenderedHeight() -> Bool {
        guard style == .primary, bounds.height >= Self.primaryHeight, isEnabled else { return false }
        for name in [NSAppearance.Name.aqua, .darkAqua] {
            guard let bitmap = renderForVerification(appearance: name),
                  bitmap.pixelsHigh > 0, bitmap.pixelsWide > 0 else {
                NSLog("Could not render button '%@' [%@]", title, name.rawValue)
                return false
            }
            let x = Int(12 * CGFloat(bitmap.pixelsWide) / bounds.width)
            let purplePixels = (0..<bitmap.pixelsHigh).filter { y in
                bitmap.matches(x: x, y: y, red: 117, green: 65, blue: 187)
            }.count
            if CGFloat(purplePixels) / CGFloat(bitmap.pixelsHigh) < 0.90 {
                logVerificationFailure(bitmap, appearance: name,
                    reason: "purple rows \(purplePixels)/\(bitmap.pixelsHigh)")
                return false
            }
            NSLog("PASS: %@ [%@] purple rows %ld/%ld", title, name.rawValue, purplePixels, bitmap.pixelsHigh)
        }
        return true
    }
}

/// Optional CI evidence of the real AppKit views in both appearances.
func captureNativeUISnapshots(_ view: NSView, name: String) {
    guard let directory = ProcessInfo.processInfo.environment["ORNA_NATIVE_UI_SCREENSHOTS"] else { return }
    let original = view.appearance
    defer { view.appearance = original }
    for (suffix, appearance) in [("light", NSAppearance.Name.aqua), ("dark", NSAppearance.Name.darkAqua)] {
        view.appearance = NSAppearance(named: appearance)
        view.needsDisplay = true
        guard let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { continue }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        guard let png = bitmap.representation(using: .png, properties: [:]) else { continue }
        let folder = URL(fileURLWithPath: directory, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try png.write(to: folder.appendingPathComponent(name + "-" + suffix + ".png"), options: .atomic)
        } catch { NSLog("Could not capture native UI: %@", String(describing: error)) }
    }
}
