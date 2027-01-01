import SwiftUI
import UIKit

/// Extend only the paper beneath system cutouts. The web viewport remains
/// fixed when its controls appear, including in landscape and split view.
struct ReadingFrame: ViewModifier {
    let palette: String
    @State private var level: Float = -1
    @State private var enabledMonitoring = false

    private var colors: (paper: Color, ink: Color) {
        switch palette {
        case "warm": (rgb(0xf5eedc), rgb(0x514535))
        case "green": (rgb(0xe5efdf), rgb(0x354936))
        case "night": (rgb(0x2b2e33), rgb(0xd8dbe0))
        default: (.white, rgb(0x33343a))
        }
    }

    private func rgb(_ hex: Int) -> Color {
        Color(red: Double(hex >> 16) / 255, green: Double((hex >> 8) & 255) / 255,
              blue: Double(hex & 255) / 255)
    }

    func body(content: Content) -> some View {
        GeometryReader { proxy in
            let top = max(36, proxy.safeAreaInsets.top)
            VStack(spacing: 0) {
                HStack {
                    TimelineView(.everyMinute) { tick in
                        Text(tick.date, format: .dateTime.hour().minute())
                            .font(.system(size: 13, weight: .semibold)).monospacedDigit()
                    }
                    Spacer()
                    if level >= 0 {
                        RoundedRectangle(cornerRadius: 3.7).strokeBorder(lineWidth: 1)
                            .overlay(alignment: .leading) {
                                RoundedRectangle(cornerRadius: 1.5)
                                    .frame(width: 20 * CGFloat(level), height: 8).padding(.leading, 2)
                            }
                            .overlay(alignment: .trailing) {
                                Capsule().frame(width: 2, height: 4).offset(x: 3)
                            }
                            .frame(width: 24, height: 12).opacity(0.8)
                            .accessibilityElement()
                            .accessibilityLabel("电量")
                            .accessibilityValue(Text(level, format: .percent.precision(.fractionLength(0))))
                    }
                }
                .foregroundStyle(colors.ink)
                .padding(.horizontal, 38)
                .frame(height: top)
                content
            }
            .ignoresSafeArea(.container, edges: .vertical)
        }
        .background(colors.paper.ignoresSafeArea())
        .onAppear {
            let device = UIDevice.current
            enabledMonitoring = !device.isBatteryMonitoringEnabled
            device.isBatteryMonitoringEnabled = true
            level = device.batteryLevel
        }
        .onReceive(NotificationCenter.default.publisher(for: UIDevice.batteryLevelDidChangeNotification)) { _ in
            level = UIDevice.current.batteryLevel
        }
        .onDisappear {
            if enabledMonitoring { UIDevice.current.isBatteryMonitoringEnabled = false }
        }
    }
}
