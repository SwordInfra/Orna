import SwiftUI
import Charts

struct ReadingFootprint: View {
    let activity: ReadingActivity?
    let wide: Bool
    @Binding var period: Calendar.Component
    let openDetails: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("阅读足迹").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                Spacer()
                if activity != nil {
                    Button(action: openDetails) {
                        HomeLink(title: "查看")
                    }
                    .accessibilityIdentifier("activity.details")
                }
            }
            .frame(minHeight: 44)
            ActivityCard(activity: activity, wide: wide, period: $period, detailed: false)
        }
    }
}

@MainActor
struct ReadingFootprintPage: View {
    @ObservedObject var model: MobileModel
    @Binding var period: Calendar.Component
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        GeometryReader { proxy in
            let wide = proxy.size.width > 700 && proxy.size.height >= 470 && !typeSize.isAccessibilitySize
            ScrollView {
                ActivityCard(activity: model.readingActivity, wide: wide, period: $period, detailed: true)
                    .padding(wide ? 32 : 18)
                    .frame(maxWidth: 1100)
                    .frame(maxWidth: .infinity)
            }
        }
        .foregroundStyle(OrnaStyle.text)
        .background(OrnaStyle.background.ignoresSafeArea())
        .navigationTitle("阅读足迹")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
    }
}

private struct ActivityCard: View {
    let activity: ReadingActivity?
    let wide: Bool
    @Binding var period: Calendar.Component
    let detailed: Bool
    @State private var selectedDate = Date()
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if let activity {
                TimelineView(.periodic(from: .now, by: 60)) { context in
                    card(activity, today: context.date)
                }
            } else {
                Text("暂无阅读足迹数据")
                    .font(.subheadline)
                    .foregroundStyle(OrnaStyle.muted)
                    .padding(.vertical, 12)
            }
        }
    }

    private func card(_ activity: ReadingActivity, today: Date) -> some View {
        let shape = RoundedRectangle(cornerRadius: 19)
        let layout = wide ? AnyLayout(HStackLayout(spacing: 19)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 16))
        return VStack(alignment: .leading, spacing: 20) {
            layout {
                metrics(activity, today: today)
                    .frame(maxWidth: wide ? 340 : .infinity, alignment: .leading)
                if wide {
                    Divider()
                    YearCalendar(activity: activity, today: today)
                }
            }
            if !wide || detailed {
                MonthTrend(activity: activity, today: today)
            }
            if detailed {
                if !wide {
                    let year = ReadingActivity.calendar.component(.year, from: today)
                    Text("\(String(year)) 年阅读日历").font(.headline).accessibilityAddTraits(.isHeader)
                    YearCalendar(activity: activity, today: today)
                }
                dayDetails(activity, today: today)
            }
        }
        .padding(wide ? 22 : 16)
        .background(OrnaStyle.card, in: shape)
        .overlay(shape.strokeBorder(OrnaStyle.line))
    }

    private func metrics(_ activity: ReadingActivity, today: Date) -> some View {
        let days = activity.activeDays(in: period, on: today)
        let seconds = activity.seconds(in: period, on: today)
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 13))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        return VStack(alignment: .leading, spacing: 16) {
            Picker("统计周期", selection: $period) {
                Text("本周").tag(Calendar.Component.weekOfYear)
                Text("本月").tag(Calendar.Component.month)
                Text("今年").tag(Calendar.Component.year)
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : 214)
            .accessibilityIdentifier("activity.period")
            layout {
                metric("阅读时长", duration(seconds))
                metric("阅读天数", "\(days) 天")
                metric("日均时长", days > 0 ? duration(seconds / days) : "—")
            }
        }
    }

    private func metric(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.caption).foregroundStyle(OrnaStyle.muted)
            Text(value).font(.headline.monospacedDigit()).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func dayDetails(_ activity: ReadingActivity, today: Date) -> some View {
        let calendar = ReadingActivity.calendar
        let start = calendar.dateInterval(of: .year, for: today)?.start ?? today
        let date = max(start, min(selectedDate, today))
        return VStack(alignment: .leading, spacing: 9) {
            Divider()
            DatePicker("阅读日期", selection: $selectedDate, in: start...today, displayedComponents: .date)
                .environment(\.calendar, calendar)
            Text("当日阅读 \(duration(activity.seconds(on: date)))").font(.headline.monospacedDigit())
                .accessibilityIdentifier("activity.day")
            Text("日均时长按有阅读记录的天数计算。颜色越深，阅读时间越长。")
                .font(.caption).foregroundStyle(OrnaStyle.muted)
        }
    }

    private func duration(_ seconds: Int) -> String {
        if seconds < 60 { return "\(seconds) 秒" }
        if seconds < 3600 { return "\(seconds / 60) 分" }
        return "\(seconds / 3600) 时 \(seconds % 3600 / 60) 分"
    }
}

private struct MonthTrend: View {
    let activity: ReadingActivity
    let today: Date

    var body: some View {
        let calendar = ReadingActivity.calendar
        let days = (-29...0).compactMap { calendar.date(byAdding: .day, value: $0, to: calendar.startOfDay(for: today)) }
        VStack(alignment: .leading, spacing: 10) {
            Text("最近 30 天").font(.caption.weight(.medium)).foregroundStyle(OrnaStyle.muted)
            Chart(days, id: \.self) { date in
                BarMark(x: .value("日期", date, unit: .day, calendar: calendar),
                        y: .value("阅读分钟", Double(activity.seconds(on: date)) / 60))
                    .foregroundStyle(OrnaStyle.accent.gradient)
                    .cornerRadius(2)
            }
            .chartXAxis {
                AxisMarks(values: .stride(by: .day, count: 7)) {
                    AxisValueLabel(format: .dateTime.month(.defaultDigits).day())
                }
            }
            .chartYAxisLabel("分钟")
            .frame(height: 114)
            .accessibilityIdentifier("activity.trend")
        }
    }
}

private struct YearCalendar: View {
    let activity: ReadingActivity
    let today: Date

    var body: some View {
        let calendar = ReadingActivity.calendar
        let year = calendar.component(.year, from: today)
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 0) {
                ForEach(1...12, id: \.self) { month in
                    Text("\(month)月").font(.caption2)
                        .lineLimit(1).minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .foregroundStyle(OrnaStyle.muted)
            Canvas { context, size in
                guard let start = calendar.dateInterval(of: .year, for: today)?.start,
                      let range = calendar.range(of: .day, in: .year, for: start) else { return }
                // ISO weeks run Monday to Sunday. Include partial weeks at both edges.
                let offset = (calendar.component(.weekday, from: start) + 5) % 7
                let weeks = (offset + range.count + 6) / 7
                let dx = size.width / CGFloat(weeks)
                let dy = size.height / 7
                for index in 0..<range.count {
                    guard let date = calendar.date(byAdding: .day, value: index, to: start) else { continue }
                    let position = index + offset
                    let cell = CGRect(x: CGFloat(position / 7) * dx, y: CGFloat(position % 7) * dy,
                                      width: dx * 0.82, height: dy * 0.82)
                    let color = date > today ? OrnaStyle.line.opacity(0.35) : shade(activity.seconds(on: date))
                    context.fill(Path(roundedRect: cell, cornerRadius: 1.4), with: .color(color))
                }
            }
            .frame(height: 76)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(String(year)) 年阅读日历，已阅读 \(activity.activeDays(in: .year, on: today)) 天")
        .accessibilityIdentifier("activity.year")
    }

    private func shade(_ seconds: Int) -> Color {
        switch seconds {
        case 0: return OrnaStyle.field
        case ..<960: return OrnaStyle.accent.opacity(0.25)
        case ..<2100: return OrnaStyle.accent.opacity(0.5)
        case ..<3600: return OrnaStyle.accent.opacity(0.75)
        default: return OrnaStyle.purple
        }
    }
}
