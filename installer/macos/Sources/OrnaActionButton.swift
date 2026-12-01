import AppKit

/// An NSButton with native keyboard, target/action and accessibility behavior,
/// but a full-height painted surface. AppKit's rounded bezel is a fixed-size
/// system glyph: increasing its frame alone does not increase its visible height.
final class OrnaActionButton: NSButton {
    enum Style: Equatable { case primary, secondary }
    static let primaryHeight: CGFloat = 36
    static let secondaryHeight: CGFloat = 32
    private let style: Style

    init(title: String, style: Style, target: AnyObject? = nil, action: Selector? = nil) {
        self.style = style
        super.init(frame: .zero)
        self.title = title
        self.target = target
        self.action = action
        isBordered = false
        setButtonType(.momentaryPushIn)
        font = .systemFont(ofSize: 13, weight: style == .primary ? .semibold : .medium)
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
        text.draw(at: NSPoint(x: bounds.midX - size.width / 2, y: bounds.midY - size.height / 2),
                  withAttributes: attrs)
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

    /// Run on the actual AppKit control, not just its frame. The uninterrupted
    /// vertical band avoids the label and samples the rendered pixels at 1x/2x.
    /// Both appearances must retain nearly the entire intended purple height.
    func verifyRenderedHeight() -> Bool {
        guard style == .primary, bounds.height >= Self.primaryHeight, isEnabled else { return false }
        let original = appearance
        defer { appearance = original }
        for name in [NSAppearance.Name.aqua, .darkAqua] {
            appearance = NSAppearance(named: name)
            needsDisplay = true
            guard let bitmap = bitmapImageRepForCachingDisplay(in: bounds),
                  bitmap.pixelsHigh > 0, bitmap.pixelsWide > 0 else { return false }
            cacheDisplay(in: bounds, to: bitmap)
            let x = Int(12 * CGFloat(bitmap.pixelsWide) / bounds.width)
            var purplePixels = 0
            for y in 0..<bitmap.pixelsHigh {
                guard let color = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
                if abs(color.redComponent - 117/255.0) < 0.07 &&
                   abs(color.greenComponent - 65/255.0) < 0.07 &&
                   abs(color.blueComponent - 187/255.0) < 0.07 && color.alphaComponent > 0.9 {
                    purplePixels += 1
                }
            }
            if CGFloat(purplePixels) / CGFloat(bitmap.pixelsHigh) < 0.90 { return false }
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
