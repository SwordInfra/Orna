import Foundation

/// The shared reading-activity endpoint accepts local calendar days and ISO weeks.
/// Summary rows never contain book identifiers or page numbers.
struct ReadingActivity {
    struct Summary: Decodable {
        let period: String
        let readSeconds, activeDays: Int
    }

    private var rows: [String: Summary] = [:]

    init() {}

    init(summaries: [Summary]) throws {
        guard summaries.count <= 415 else { throw ServiceError("invalid_activity") }
        for row in summaries {
            guard row.readSeconds > 0, row.activeDays > 0, rows[row.period] == nil,
                  row.readSeconds <= 9_007_199_254_740_991, row.activeDays <= row.readSeconds else {
                throw ServiceError("invalid_activity")
            }
            rows[row.period] = row
        }
    }

    static var calendar: Calendar {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        return calendar
    }

    static func day(_ date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    private static func key(_ period: Calendar.Component, _ date: Date) -> String {
        switch period {
        case .weekOfYear:
            let c = calendar.dateComponents([.yearForWeekOfYear, .weekOfYear], from: date)
            return String(format: "%04d-W%02d", c.yearForWeekOfYear!, c.weekOfYear!)
        case .month: return String(day(date).prefix(7))
        case .year: return String(day(date).prefix(4))
        case .day: return day(date)
        default: return "ALL"
        }
    }

    func seconds(on date: Date) -> Int { rows[Self.day(date)]?.readSeconds ?? 0 }
    func seconds(in period: Calendar.Component, on date: Date = Date()) -> Int {
        rows[Self.key(period, date)]?.readSeconds ?? 0
    }
    func activeDays(in period: Calendar.Component, on date: Date = Date()) -> Int {
        rows[Self.key(period, date)]?.activeDays ?? 0
    }

    mutating func add(_ seconds: Int, on date: Date) {
        let first = self.seconds(on: date) == 0
        for period in [Calendar.Component.day, .weekOfYear, .month, .year, .era] {
            let key = Self.key(period, date)
            let row = rows[key]
            rows[key] = Summary(period: key, readSeconds: (row?.readSeconds ?? 0) + seconds,
                                activeDays: (row?.activeDays ?? 0) + (first ? 1 : 0))
        }
    }
}

struct ActivityResponse: Decodable {
    let resetVersion: Int
    let summaries: [ReadingActivity.Summary]
    let ack: String?
}

struct ReadingReceipt: Decodable {
    struct Result: Decodable {
        let key, status: String
        let lastReadAt, readingStatusAt: Int?
        let readingStatus: ReadingStatus
    }
    let results: [Result]
}

struct ReadingOutbox: Codable {
    struct Delta: Codable {
        let date: String
        let seconds: Int
    }

    struct Batch: Codable {
        let date: String
        var mutationId: String?
        var resetVersion: Int?
        var deltas: [Delta]?
    }

    struct Mark: Codable {
        let key, mutationId: String
        let lastReadAt: Int
        let readingStartedAt: Int?

        // The sparse wire contract distinguishes an explicit null from a missing field.
        enum CodingKeys: String, CodingKey { case key, mutationId, lastReadAt, readingStartedAt }
        func encode(to encoder: Encoder) throws {
            var fields = encoder.container(keyedBy: CodingKeys.self)
            try fields.encode(key, forKey: .key)
            try fields.encode(mutationId, forKey: .mutationId)
            try fields.encode(lastReadAt, forKey: .lastReadAt)
            try fields.encode(readingStartedAt, forKey: .readingStartedAt)
        }
    }

    struct PendingMark: Codable {
        let createdAt: Int
        let change: Mark
    }

    // Only the unfinished threshold is local. Drop the counter once promoted.
    private struct Threshold: Codable {
        let createdAt: Int
        let statusAt: Int?
        let seconds: Int
    }

    private var threshold: [String: Threshold] = [:]
    private(set) var pending: [String: Int] = [:]
    private(set) var marks: [String: PendingMark] = [:]
    private(set) var flight: Batch?
    private var resetVersion: Int?

    init() {}

    var hasPending: Bool { !pending.isEmpty || flight != nil || !marks.isEmpty }
    var hasSeconds: Bool { !pending.isEmpty || flight != nil }

    /// Split a bounded foreground sample at local midnight, including DST changes.
    mutating func tick(from start: Date, to end: Date, view: inout ReadingActivity?) -> Int {
        let elapsed = end.timeIntervalSince(start)
        guard elapsed >= 2, elapsed <= 35 else { return 0 }
        if view == nil { view = ReadingActivity() }
        let seconds = Int(elapsed)
        let midnight = ReadingActivity.calendar.startOfDay(for: end)
        let today = min(seconds, Int(end.timeIntervalSince(midnight)))
        for (date, amount) in [(start, seconds - today), (end, today)] where amount > 0 {
            pending[ReadingActivity.day(date), default: 0] += amount
            view?.add(amount, on: date)
        }
        return seconds
    }

    mutating func record(_ book: Book, at time: Int, seconds: Int, advanced: Bool = false) {
        guard time > 0, time >= book.createdAt else { return }
        let previous = threshold.removeValue(forKey: book.id)
        let statusAt = book.row.readingStatusAt
        let queued = marks[book.id]
        var started: Int?
        if book.row.readingStatus != .finished, book.row.readingStatus != .reading, time > (statusAt ?? 0) {
            // Preserve the first promotion clock even as recency advances. A later
            // reset starts a fresh window, including only the tail of a crossing tick.
            if queued?.createdAt == book.createdAt, let first = queued?.change.readingStartedAt,
               first > (statusAt ?? 0) {
                started = first
            } else {
                let same = previous?.createdAt == book.createdAt && previous?.statusAt == statusAt
                let sinceReset = (time - max(book.createdAt, statusAt ?? 0)) / 1_000
                let total = (same ? previous?.seconds ?? 0 : 0) + min(seconds, sinceReset)
                if total >= 30 { started = time - (total - 30) * 1_000 }
                else if advanced { started = time }
                else if total > 0 {
                    threshold[book.id] = .init(createdAt: book.createdAt, statusAt: statusAt, seconds: total)
                }
            }
        }
        let change = Mark(key: book.id, mutationId: UUID().uuidString.lowercased(),
                          lastReadAt: max(time, started ?? 0), readingStartedAt: started)
        marks[book.id] = PendingMark(createdAt: book.createdAt, change: change)
    }

    func overlay(_ book: Book) -> Book {
        guard let entry = marks[book.id], entry.createdAt == book.createdAt else { return book }
        var updated = book
        updated.row.lastReadAt = max(book.lastReadAt ?? 0, entry.change.lastReadAt)
        if let started = entry.change.readingStartedAt, started > (book.row.readingStatusAt ?? 0),
           book.row.readingStatus != .finished { updated.row.readingStatus = .reading }
        return updated
    }

    mutating func finish(_ entry: PendingMark) {
        if marks[entry.change.key]?.change.mutationId == entry.change.mutationId {
            marks.removeValue(forKey: entry.change.key)
        }
    }

    mutating func discard(_ id: String) {
        threshold.removeValue(forKey: id)
        marks.removeValue(forKey: id)
    }

    mutating func reconcile(_ books: [String: Book]) {
        func available(_ id: String, _ created: Int) -> Bool {
            guard let book = books[id], book.createdAt == created else { return false }
            return !book.local || !book.sources.isEmpty
        }
        threshold = threshold.filter { available($0.key, $0.value.createdAt) }
        marks = marks.filter { available($0.key, $0.value.createdAt) }
    }

    // Freeze the mutation before sending. A lost receipt or relaunch replays
    // exactly the same days and UUID. New samples accumulate separately.
    mutating func request(on today: String) -> Batch {
        if let flight { return flight }
        guard let resetVersion, !pending.isEmpty else { return Batch(date: today) }
        let dates = pending.keys.sorted().prefix(31)
        let batch = Batch(date: today, mutationId: UUID().uuidString.lowercased(), resetVersion: resetVersion,
                          deltas: dates.map { Delta(date: $0, seconds: pending.removeValue(forKey: $0)!) })
        flight = batch
        return batch
    }

    // A reset invalidates receipts, not contributions that were never sent.
    mutating func clearReceipt() {
        flight = nil
        resetVersion = nil
    }

    mutating func accept(_ reply: ActivityResponse) throws -> ReadingActivity? {
        guard reply.resetVersion >= 0, reply.ack == flight?.mutationId,
              flight == nil || flight?.resetVersion == reply.resetVersion else { throw ServiceError("invalid_activity") }
        let summary = try ReadingActivity(summaries: reply.summaries)
        resetVersion = reply.resetVersion
        flight = nil
        return pending.isEmpty ? summary : nil
    }
}
