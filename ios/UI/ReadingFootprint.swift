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
    let close: () -> Void

    var body: some View {
        HomeDetailPage(title: "阅读足迹", backID: "activity.back", close: close) { _, wide in
            ActivityCard(activity: model.readingActivity, wide: wide, period: $period, detailed: true)
                .frame(maxWidth: 1036)
        }
    }
}

@MainActor
struct HomeDetailPage<Content: View>: View {
    let title: String
    let backID: String
    var backTitle = "首页"
    let close: () -> Void
    @ViewBuilder var content: (CGFloat, Bool) -> Content
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        GeometryReader { proxy in
            let wide = proxy.size.width > 700 && proxy.size.height >= 470 && !typeSize.isAccessibilitySize
            VStack(spacing: 0) {
                Text(title)
                    .font(.headline)
                    .accessibilityAddTraits(.isHeader)
                    .frame(maxWidth: .infinity, minHeight: wide ? 56 : 52)
                    .overlay(alignment: .leading) {
                        Button(action: close) {
                            HStack(spacing: 3) {
                                Image(systemName: "chevron.left").fontWeight(.semibold)
                                if proxy.size.width > 350 || backTitle.count <= 2 {
                                    Text(backTitle).lineLimit(1).minimumScaleFactor(0.75)
                                }
                            }
                            .font(.callout)
                            .foregroundStyle(OrnaStyle.purple)
                            .frame(minWidth: 44, maxWidth: max(44, proxy.size.width / 2 - 85), minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .padding(.leading, wide ? 27 : 14)
                        .accessibilityLabel(backTitle)
                        .accessibilityIdentifier(backID)
                    }
                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                Divider()
                ScrollView {
                    content(proxy.size.width, wide)
                        .padding(.horizontal, wide ? 42 : 20)
                        .padding(.vertical, wide ? 32 : 18)
                        .frame(maxWidth: .infinity)
                }
            }
        }
        .foregroundStyle(OrnaStyle.text)
        .background(OrnaStyle.background.ignoresSafeArea())
        .accessibilityAction(.escape) { close() }
        .simultaneousGesture(DragGesture(minimumDistance: 20).onEnded { gesture in
            if gesture.startLocation.x < 42 && gesture.translation.width > 60 &&
                gesture.translation.width > abs(gesture.translation.height) * 2 {
                close()
            }
        })
    }
}

private struct ActivityCard: View {
    let activity: ReadingActivity?
    let wide: Bool
    @Binding var period: Calendar.Component
    let detailed: Bool
    @State private var selectedDate = Date()
    @State private var pickingDate = false
    @Environment(\.scenePhase) private var phase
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
                    YearCalendar(activity: activity, today: today, selection: detailed ? $selectedDate : nil)
                }
            }
            if !wide || detailed {
                Divider()
                MonthTrend(activity: activity, today: today, wide: wide, detailed: detailed)
            }
            if detailed {
                Divider()
                if !wide {
                    let year = ReadingActivity.calendar.component(.year, from: today)
                    Text("\(String(year)) 年阅读日历").font(.headline).accessibilityAddTraits(.isHeader)
                    YearCalendar(activity: activity, today: today, selection: $selectedDate)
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
            : AnyLayout(HStackLayout(alignment: .top, spacing: 8))
        return VStack(alignment: .leading, spacing: 16) {
            Picker("统计周期", selection: $period) {
                Text("本周").tag(Calendar.Component.weekOfYear)
                Text("本月").tag(Calendar.Component.month)
                Text("今年").tag(Calendar.Component.year)
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : (wide ? 219 : 180))
            .accessibilityIdentifier("activity.period")
            layout {
                metric("阅读时长") {
                    if seconds >= 3600 { number(seconds / 3600, unit: "小时") }
                    if seconds > 0 && seconds < 60 { number(seconds, unit: "秒") }
                    else { number(seconds % 3600 / 60, unit: "分") }
                }
                metric("阅读天数") { number(days, unit: "天") }
                metric("日均时长") { number(seconds / max(1, days) / 60, unit: "分钟") }
            }
        }
    }

    private func metric<Content: View>(_ label: String, @ViewBuilder value: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
            HStack(alignment: .firstTextBaseline, spacing: 4, content: value)
                .lineLimit(1)
                .minimumScaleFactor(0.65)
        }
        .font(wide ? .footnote : .caption)
        .foregroundStyle(OrnaStyle.muted)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func number(_ value: Int, unit: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
            Text(String(value)).font((wide ? Font.title : Font.title2).bold().monospacedDigit())
                .foregroundStyle(OrnaStyle.text)
            Text(unit)
        }
    }

    private func dayDetails(_ activity: ReadingActivity, today: Date) -> some View {
        let calendar = ReadingActivity.calendar
        let start = calendar.dateInterval(of: .year, for: today)?.start ?? today
        let date = max(start, min(selectedDate, today))
        let seconds = activity.seconds(on: date)
        return VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("阅读日期").font(.subheadline.weight(.medium))
                Spacer()
                Button { pickingDate = true } label: {
                    Text(ReadingActivity.day(date).replacingOccurrences(of: "-", with: " / "))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(OrnaStyle.purple)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(OrnaStyle.lavender, in: RoundedRectangle(cornerRadius: 10))
                }
                .accessibilityIdentifier("activity.date")
                .popover(isPresented: $pickingDate) {
                    DatePicker("阅读日期", selection: $selectedDate, in: start...today, displayedComponents: .date)
                        .datePickerStyle(.graphical)
                        .environment(\.calendar, calendar)
                        .environment(\.locale, Locale(identifier: "zh_CN"))
                        .frame(idealWidth: 330)
                        .padding(8)
                        .presentationCompactAdaptation(.popover)
                        .onChange(of: selectedDate) { _, _ in pickingDate = false }
                }
                .onChange(of: phase) { _, phase in
                    if phase != .active { pickingDate = false }
                }
            }
            Text(seconds == 0 ? "当日暂无阅读记录" : "当日阅读 \(duration(seconds))")
                .font(.headline.monospacedDigit())
                .accessibilityIdentifier("activity.day")
            Text("日均时长按有阅读记录的天数计算。颜色越深，阅读时间越长。")
                .font(.caption).foregroundStyle(OrnaStyle.muted)
        }
    }

    private func duration(_ seconds: Int) -> String {
        if seconds < 60 { return "\(seconds) 秒" }
        let hours = seconds >= 3600 ? "\(seconds / 3600) 小时 " : ""
        return "\(hours)\(seconds % 3600 / 60) 分钟"
    }
}

private struct MonthTrend: View {
    let activity: ReadingActivity
    let today: Date
    let wide: Bool
    let detailed: Bool

    var body: some View {
        let calendar = ReadingActivity.calendar
        let days = (-29...0).compactMap { calendar.date(byAdding: .day, value: $0, to: calendar.startOfDay(for: today)) }
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text("近 30 天").font(wide ? .callout.bold() : .subheadline.bold())
                Spacer()
                Text("分钟").font(.caption2).foregroundStyle(OrnaStyle.muted)
            }
            Chart(days, id: \.self) { date in
                BarMark(x: .value("日期", date, unit: .day, calendar: calendar),
                        y: .value("阅读分钟", Double(activity.seconds(on: date)) / 60))
                    .foregroundStyle(OrnaStyle.accent.opacity(date == days.last ? 1 : 0.61))
                    .cornerRadius(2)
            }
            .chartXAxis(.hidden)
            .chartYAxis {
                AxisMarks(values: .automatic(desiredCount: 4)) { AxisGridLine() }
            }
            .frame(height: wide ? 150 : (detailed ? 115 : 92))
            .accessibilityIdentifier("activity.trend")
            HStack(spacing: 0) {
                ForEach([0, 7, 14, 21, 29], id: \.self) { index in
                    if index > 0 { Spacer(minLength: 2) }
                    if days.indices.contains(index) {
                        let day = days[index]
                        Text("\(calendar.component(.month, from: day))/\(calendar.component(.day, from: day))")
                    }
                }
            }
            .font(.caption2)
            .foregroundStyle(OrnaStyle.muted)
        }
    }
}

private struct YearCalendar: View {
    let activity: ReadingActivity
    let today: Date
    let selection: Binding<Date>?

    var body: some View {
        let calendar = ReadingActivity.calendar
        let year = calendar.component(.year, from: today)
        let start = calendar.dateInterval(of: .year, for: today)?.start ?? today
        let count = calendar.range(of: .day, in: .year, for: start)?.count ?? 365
        // ISO weeks run Monday to Sunday. Drawing and tapping share the same partial weeks.
        let offset = (calendar.component(.weekday, from: start) + 5) % 7
        let weeks = (offset + count + 6) / 7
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
                let dx = size.width / CGFloat(weeks)
                let dy = size.height / 7
                for index in 0..<count {
                    guard let date = calendar.date(byAdding: .day, value: index, to: start) else { continue }
                    let position = index + offset
                    let cell = CGRect(x: CGFloat(position / 7) * dx, y: CGFloat(position % 7) * dy,
                                      width: dx * 0.82, height: dy * 0.82)
                    let color = date > today ? OrnaStyle.line.opacity(0.35) : shade(activity.seconds(on: date))
                    context.fill(Path(roundedRect: cell, cornerRadius: 1.4), with: .color(color))
                }
            }
            .aspectRatio(CGFloat(weeks) / 7, contentMode: .fit)
            .overlay {
                if let selection {
                    GeometryReader { proxy in
                        Color.clear.contentShape(Rectangle()).onTapGesture { location in
                            let column = Int(location.x * CGFloat(weeks) / max(1, proxy.size.width))
                            let row = Int(location.y * 7 / max(1, proxy.size.height))
                            let index = column * 7 + row - offset
                            guard (0..<count).contains(index),
                                  let date = calendar.date(byAdding: .day, value: index, to: start),
                                  date <= today else { return }
                            selection.wrappedValue = date
                        }
                    }
                }
            }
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
