import SwiftUI

struct AccountLayout<Content: View>: View {
    let step: AccountStep
    @ViewBuilder let content: () -> Content
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        GeometryReader { proxy in
            let wide = proxy.size.width > 700
            let height = proxy.size.height + proxy.safeAreaInsets.top + proxy.safeAreaInsets.bottom
            HStack(spacing: 0) {
                if wide {
                    landscape
                        .frame(width: proxy.size.width * 0.48)
                        .ignoresSafeArea(.container, edges: [.top, .leading, .bottom])
                }
                ScrollViewReader { scroll in
                    ScrollView {
                        VStack(spacing: -18) {
                            if !wide {
                                landscape.frame(height: min(320, max(150, height * 0.28)))
                            }
                            VStack(alignment: .leading, spacing: 0) {
                                OrnaWordmark(wide: wide)
                                content()
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, wide ? 42 : 24)
                            .padding(.horizontal, wide ? min(56, proxy.size.width * 0.06) : 26)
                            .background(OrnaStyle.card, in: RoundedRectangle(cornerRadius: 23))
                        }
                        .frame(maxWidth: wide ? 500 : .infinity, minHeight: wide ? proxy.size.height : 0)
                        .frame(maxWidth: .infinity)
                        .id("account.top")
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .scrollBounceBehavior(.basedOnSize)
                    .ignoresSafeArea(.container, edges: wide ? [] : .top)
                    .onChange(of: step) { _, _ in scroll.scrollTo("account.top", anchor: .top) }
                }
            }
        }
        .foregroundStyle(OrnaStyle.text)
        .background(OrnaStyle.card.ignoresSafeArea())
        .tint(OrnaStyle.purple)
    }

    private var landscape: some View {
        Color.clear
            .overlay {
                Image("Landscape")
                    .resizable()
                    .scaledToFill()
                    .overlay(Color.black.opacity(scheme == .dark ? 0.22 : 0))
            }
            .clipped()
            .accessibilityHidden(true)
    }
}

struct AccountRow<Content: View>: View {
    let icon: String
    var focused = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .foregroundStyle(OrnaStyle.purple)
                .frame(width: 20)
                .accessibilityHidden(true)
            content()
        }
        .font(.subheadline)
        .padding(.horizontal, 15)
        .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
        .background(OrnaStyle.field.opacity(0.6), in: RoundedRectangle(cornerRadius: 14))
        .overlay {
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(focused ? OrnaStyle.accent : OrnaStyle.line)
        }
    }
}

struct AccountLinkStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(OrnaStyle.purple)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
