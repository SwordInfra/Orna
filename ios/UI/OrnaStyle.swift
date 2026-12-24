import SwiftUI
import UIKit

enum OrnaStyle {
    private static func color(_ light: Int, _ dark: Int) -> Color {
        Color(uiColor: UIColor { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(
                red: CGFloat((value >> 16) & 255) / 255,
                green: CGFloat((value >> 8) & 255) / 255,
                blue: CGFloat(value & 255) / 255, alpha: 1
            )
        })
    }

    static let background = color(0xfcfbfd, 0x141318)
    static let card = color(0xffffff, 0x242329)
    static let field = color(0xefedf3, 0x323038)
    static let text = color(0x201e28, 0xf6f4fb)
    static let muted = color(0x716f7d, 0xb2aebd)
    static let subtle = color(0x8f8b9b, 0x9a95a6)
    static let line = text.opacity(0.09)
    static let purple = color(0x7043c0, 0xc5a4ff)
    static let accent = color(0x8252d2, 0xaa80f2)
    static let lavender = color(0xf0eafa, 0x37294d)
    static let actionText = color(0xffffff, 0x27183e)
}

struct OrnaWordmark: View {
    let wide: Bool

    var body: some View {
        HStack(spacing: wide ? 10 : 8) {
            Image("OrnaMark")
                .resizable()
                .scaledToFit()
                .frame(width: wide ? 36 : 32, height: wide ? 36 : 32)
                .clipShape(RoundedRectangle(cornerRadius: 9))
                .accessibilityHidden(true)
            Text("Orna")
                .font(.system(size: wide ? 29 : 26, weight: .bold))
                .tracking(-1.2)
                .foregroundStyle(OrnaStyle.text)
        }
    }
}

struct OrnaAvatar: View {
    let user: AccountUser?
    let size: CGFloat

    var body: some View {
        let name = [user?.name, user?.email].compactMap { $0?.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
        Group {
            if let name {
                Text(String(name.prefix(1)).uppercased())
                    .font(.system(size: size * 0.43, weight: .bold))
            } else {
                Image(systemName: "person")
            }
        }
        .frame(width: size, height: size)
        .foregroundStyle(OrnaStyle.purple)
        .background(
            LinearGradient(colors: [OrnaStyle.lavender, OrnaStyle.accent.opacity(0.20)],
                           startPoint: .topLeading, endPoint: .bottomTrailing), in: Circle()
        )
        .overlay(Circle().strokeBorder(OrnaStyle.accent.opacity(0.12)))
    }
}

struct OrnaActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.bold())
            .foregroundStyle(OrnaStyle.actionText)
            .tint(OrnaStyle.actionText)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(OrnaStyle.purple, in: RoundedRectangle(cornerRadius: 15))
            .opacity(configuration.isPressed ? 0.8 : 1)
    }
}
