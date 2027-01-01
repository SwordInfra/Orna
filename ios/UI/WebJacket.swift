import UIKit

// Keep the hostname, wrapping UInt32 hash and colors in sync with src/web-covers.mjs.
// No request to the saved site or a third-party preview service is needed.
struct WebJacket {
    private static let palettes = [
        (0xe9e4f4, 0x51456f), (0xe1ece6, 0x426456), (0xf3e6d6, 0x805b37),
        (0xe1ebf6, 0x375b86), (0xf2e3e6, 0x854b60), (0xe7e8eb, 0x495567)
    ]
    let domain, initial, headline: String
    let background, foreground: Int

    init(url: URL?, title: String) {
        let host = url?.host?.lowercased() ?? ""
        let name = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        domain = name.isEmpty ? "Web" : name
        initial = domain.prefix(1).uppercased()
        let text = title.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        headline = text.isEmpty ? domain : text
        let hash = domain.unicodeScalars.reduce(UInt32(0)) { ($0 &* 31) &+ $1.value }
        (background, foreground) = Self.palettes[Int(hash) % Self.palettes.count]
    }

    private func color(_ rgb: Int) -> UIColor {
        UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }

    // The same bitmap is reused by the grid, list and category stacks.
    // A weak model key bounds its lifetime. Never put page paths or queries in this cache.
    @MainActor private static let caches = NSMapTable<AnyObject, NSCache<NSArray, UIImage>>(
        keyOptions: [.weakMemory, .objectPointerPersonality], valueOptions: .strongMemory
    )

    @MainActor func image(owner: AnyObject, account: String?, id: String, createdAt: Int) -> UIImage {
        let cache: NSCache<NSArray, UIImage>
        if let hit = Self.caches.object(forKey: owner) {
            cache = hit
        } else {
            cache = NSCache()
            cache.countLimit = 48
            cache.totalCostLimit = 16 * 1024 * 1024
            Self.caches.setObject(cache, forKey: owner)
        }
        let key = [account ?? "", id, String(createdAt), domain, headline] as NSArray
        if let hit = cache.object(forKey: key) { return hit }
        let image = render()
        cache.setObject(image, forKey: key, cost: 252 * 356 * 4)
        return image
    }

    // Scale the extension's relative sizes to the existing iOS jacket aspect ratio.
    @MainActor private func render() -> UIImage {
        let size = CGSize(width: 252, height: 356)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        let ink = color(foreground)
        return UIGraphicsImageRenderer(size: size, format: format).image { renderer in
            let canvas = renderer.cgContext
            canvas.setFillColor(color(background).cgColor)
            canvas.fill(CGRect(origin: .zero, size: size))
            canvas.setStrokeColor(ink.withAlphaComponent(0.15).cgColor)
            canvas.setLineWidth(2)
            for radius: CGFloat in [111, 127] {
                canvas.strokeEllipse(in: CGRect(x: 229 - radius, y: 51 - radius,
                                                width: radius * 2, height: radius * 2))
            }
            ink.setFill()
            let mark = CGRect(x: 25, y: 32, width: 50, height: 50)
            UIBezierPath(roundedRect: mark, cornerRadius: 11.5).fill()
            let badge: [NSAttributedString.Key: Any] = [
                .font: UIFont.boldSystemFont(ofSize: 30), .foregroundColor: UIColor.white
            ]
            let glyph = (initial as NSString).size(withAttributes: badge)
            (initial as NSString).draw(at: CGPoint(x: mark.midX - glyph.width / 2, y: mark.midY - glyph.height / 2),
                                       withAttributes: badge)
            let font = UIFont.systemFont(ofSize: 24, weight: .bold)
            (headline as NSString).draw(with: CGRect(x: 25, y: 128, width: 204, height: ceil(font.lineHeight) * 5),
                options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
                attributes: [.font: font, .foregroundColor: ink], context: nil)
            canvas.setFillColor(ink.withAlphaComponent(0.25).cgColor)
            canvas.fill(CGRect(x: 25, y: 304, width: 202, height: 2))
            let line = NSMutableParagraphStyle()
            line.lineBreakMode = .byTruncatingTail
            (domain as NSString).draw(in: CGRect(x: 25, y: 318, width: 202, height: 22),
                withAttributes: [.font: UIFont.systemFont(ofSize: 16.4, weight: .semibold),
                                 .foregroundColor: ink, .paragraphStyle: line])
        }
    }
}
