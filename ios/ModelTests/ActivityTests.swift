import Foundation

extension ModelTests {
    static func activitySync() async throws {
        let midnight = ReadingActivity.calendar.date(from: DateComponents(year: 2026, month: 12, day: 30))!
        let yesterday = midnight.addingTimeInterval(-5), today = midnight.addingTimeInterval(7)
        var view: ReadingActivity? = ReadingActivity(), queue = ReadingOutbox()
        check(queue.tick(from: yesterday, to: today, view: &view) == 12 &&
              view?.seconds(on: today) == 7 && view?.seconds(on: yesterday) == 5 &&
              view?.activeDays(in: .year, on: today) == 2, "split a foreground interval at midnight")
        check(queue.tick(from: midnight, to: midnight.addingTimeInterval(40), view: &view) == 0,
              "discard suspended or implausible timer gaps")
        let date = ReadingActivity.day(today)
        check(queue.request(on: date).mutationId == nil, "obtain the account activity reset version first")
        _ = try queue.accept(ActivityResponse(resetVersion: 7, summaries: [], ack: nil))
        let batch = queue.request(on: date)
        let encoded = try JSONEncoder().encode(queue)
        var resumed = try JSONDecoder().decode(ReadingOutbox.self, from: encoded)
        _ = resumed.tick(from: midnight, to: today, view: &view)
        let retry = resumed.request(on: date)
        check(retry.mutationId == batch.mutationId && retry.deltas?.map(\.seconds) == [5, 7],
              "restart preserves the exact batch while new samples wait")
        do {
            _ = try resumed.accept(ActivityResponse(resetVersion: 7, summaries: [], ack: "wrong"))
            check(false, "a mismatched receipt cannot retire the batch")
        } catch { check(resumed.flight != nil, "invalid receipt keeps the mutation") }
        var cleared = resumed
        cleared.clearReceipt()
        check(cleared.flight == nil && cleared.pending[date] == 7 && cleared.request(on: date).mutationId == nil,
              "a cloud activity reset invalidates the receipt but retains unsent observations")
        let partial = try resumed.accept(ActivityResponse(resetVersion: 7, summaries: [], ack: batch.mutationId))
        check(partial == nil && resumed.request(on: date).deltas?.first?.seconds == 7,
              "new observations survive a late receipt without exposing a partial summary")

        var time = today
        let server = Fixture(), model = server.model(clock: { time })
        server.row.page = 1
        server.row.operationAt = nil
        server.row.readingStatus = .unread
        await model.start()
        for _ in 0..<200 where model.readingActivity == nil { await Task.yield() }
        check(model.books[0].recentReadingAt == nil, "an unopened book is not recent")
        await model.open(model.books[0])
        guard let file = model.document?.file else { check(false, "open PDF"); return }
        time.addTimeInterval(5)
        model.sampleReading()
        check(!model.syncPending, "opening and parsing do not count as reading")
        model.readerPainted(file: file)
        time.addTimeInterval(15)
        model.sampleReading()
        check(model.books[0].recentReadingAt != nil && model.books[0].readingStatus == .unread,
              "a painted short read updates recency without advancing status")
        time.addTimeInterval(15)
        model.sampleReading()
        check(model.books[0].readingStatus == .reading && model.books[0].operationAt == nil,
              "thirty seconds on the same page promote without changing progress")
        server.dropActivityReply = true
        model.suspend()
        for _ in 0..<200 where server.dropActivityReply { await Task.yield() }
        let lost = Vault.saved?.activity.flight?.mutationId
        time.addTimeInterval(60)
        model.sampleReading()
        check(lost != nil && server.days[date] == 30, "persist an unacknowledged delivery")
        await model.resume()
        model.closeDocument()
        for _ in 0..<200 where model.syncPending { await Task.yield() }
        let ids = server.activityRequests.compactMap(\.mutationId)
        check(ids.count == 2 && ids.first == lost && ids.last == lost && server.days[date] == 30 &&
              model.readingActivity?.seconds(on: time) == 30, "resume retries once and excludes background time")
        check(!model.syncPending && server.writes.isEmpty && server.row.readingStatus == .reading &&
              server.row.lastReadAt != nil && server.row.operationAt == nil,
              "same-page observations use sparse mutations and do not create progress")
        await model.open(model.books[0])
        guard let next = model.document?.file else { check(false, "reopen PDF"); return }
        model.readerPainted(file: next)
        server.offline = true
        time.addTimeInterval(12)
        model.closeDocument()
        for _ in 0..<200 where Vault.saved?.activity.flight == nil { await Task.yield() }
        let offline = Vault.saved?.activity.flight?.mutationId
        check(offline != nil && model.syncPending, "closing an offline document preserves its final interval")
        server.offline = false
        let restarted = MobileModel(clock: { time })
        await restarted.start()
        for _ in 0..<200 where restarted.syncPending { await Task.yield() }
        check(!restarted.syncPending && server.days[date] == 42 &&
              server.activityRequests.last?.mutationId == offline && server.row.operationAt == nil,
              "a fresh launch replays the offline batch and preserves real progress")
        await restarted.signOut()
        check(restarted.readingActivity == nil && Vault.saved == nil, "logout removes the account's activity")

        var saved = server.saved()
        let book = Book(server.row, plan: "pro", syncLocal: true, cloudFirst: true)
        var unread = book
        unread.row.readingStatus = .unread
        unread.row.readingStatusAt = 100
        saved.activity.record(unread, at: 200, seconds: 1, advanced: true)
        check(saved.overlay(unread).readingStatus == .reading, "turning past page one promotes immediately")
        unread.row.readingStatusAt = 300
        check(saved.overlay(unread).readingStatus == .unread, "a later manual reset wins")
        unread.row.readingStatus = .finished
        saved.activity.record(unread, at: 400, seconds: 30)
        check(saved.overlay(unread).readingStatus == .finished, "keep an explicit finished status")
        check(!SavedSession(credential: server.token("a", "b", user: "other"), recovering: saved).activity.hasPending,
              "a different account cannot replay activity")
        server.resetVersion += 1
        check(!SavedSession(credential: server.token("a", "b"), recovering: saved).activity.hasPending,
              "a reading reset invalidates pending activity")
    }
}
