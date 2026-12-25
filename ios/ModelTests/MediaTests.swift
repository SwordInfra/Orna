import Foundation

extension ModelTests {
    static func sourceErrors() async {
        let server = Fixture(), model = server.model()
        server.row.fileVersion = "original"
        server.row.url = nil
        await model.start()
        for (code, kind) in [("pdf_missing", Book.SourceFailure.Kind.missing), ("pdf_too_large", .tooLarge)] {
            server.downloadErrors[.cloud] = code
            await model.open(model.books[0])
            await model.refresh()
            check(model.document == nil && model.books.first?.sourceFailure == .init(source: .cloud, kind: kind),
                  "a cloud-only failure survives refresh with the actual source and reason")
        }
        server.row.fileVersion = "replacement"
        await model.refresh()
        check(model.books[0].sourceFailure == nil, "a replacement file does not inherit a prior error")

        server.downloadErrors = [:]
        await model.open(model.books[0])
        guard let document = model.document else { check(false, "open before parser failure"); return }
        model.readerFailure(.invalidPDF, file: document.file)
        model.closeDocument()
        await model.refresh()
        check(model.books[0].sourceFailure == .init(source: .cloud, kind: .invalidPDF),
              "a whole-document parse error stays on the shelf")
        await model.open(model.books[0])
        guard let retry = model.document else { check(false, "retry parse failure"); return }
        model.metadata(author: nil, pages: 200, file: retry.file)
        model.readerFailure(.invalidPDF, file: document.file)
        check(model.books[0].sourceFailure == nil, "a successful retry clears diagnostics and ignores obsolete reader callbacks")
        model.closeDocument()

        server.row.url = "https://example.org/book.pdf"
        server.downloadErrors[.cloud] = "pdf_missing"
        await model.refresh()
        await model.open(model.books[0])
        check(model.document?.source == .origin(URL(string: server.row.url!)!) && model.books[0].sourceFailure == nil,
              "a successful fallback records the actual source and clears the cloud error")
        await model.signOut()
    }

    static func covers() async {
        let server = Fixture(), model = server.model()
        await model.start()
        await model.open(model.books[0])
        guard let document = model.document else { check(false, "open before thumbnail"); return }
        check(model.needsThumbnail(document.book), "a readable book with no cover requests a thumbnail")
        let data = Data("preview".utf8)
        model.thumbnail(data, file: document.file.appendingPathExtension("old"))
        check(model.needsThumbnail(document.book), "ignore stale thumbnail callbacks")
        model.thumbnail(data, file: document.file)
        model.closeDocument()
        await model.refresh()
        let cached = await model.cover(model.books[0])
        check(cached != nil && server.coverReads == 0, "reuse the first page without fetching a missing cloud cover")
        await model.signOut()

        // Keep the device ID and row key identical to expose an unpurged cache.
        server.loginUser = "other"
        await model.signIn(email: "other@example.org", password: "good")
        let stale = await model.cover(model.books[0])
        check(stale == nil && server.coverReads == 0, "a new account must never see the previous thumbnail")
        server.row.cover = true
        server.row.coverVersion = "version1"
        await model.refresh()
        let first = await model.cover(model.books[0])
        let again = await model.cover(model.books[0])
        check(first != nil && again != nil && server.coverReads == 1, "reuse matching cloud cover versions")
        server.row.coverVersion = "version2"
        await model.refresh()
        _ = await model.cover(model.books[0])
        check(server.coverReads == 2, "fetch a changed cover for the same record")
        server.row.source = "local_pdf"
        server.row.url = nil
        await model.refresh()
        let proBook = model.books[0]
        server.plan = "plus"
        server.syncLocal = false
        await model.refresh()
        let locked = await model.cover(model.books[0])
        let staleCover = await model.cover(proBook)
        check(locked == nil && staleCover == nil && server.coverReads == 2,
              "a downgraded account must not retrieve a cover for an unavailable original")
        await model.signOut()
    }
}

extension ModelTests {
    static func alternateSource() async {
        for cloudFirst in [true, false] {
            let server = Fixture(), model = server.model()
            server.cloudFirst = cloudFirst
            await model.start()
            let first = model.books[0].sources.first!
            let alternate = model.books[0].sources.last!
            await model.open(model.books[0])
            model.readerFailure(.invalidPDF, file: model.document!.file)
            model.closeDocument()
            server.downloadErrors[alternate] = "invalid_pdf"
            await model.open(model.books[0], preferredSource: alternate)
            check(server.downloads.map(\.0) == [first, alternate] && model.document == nil &&
                  model.books.first?.sourceFailure?.source == alternate, "do not loop back to the unparseable source")
            server.downloadErrors = [:]
            await model.open(model.books[0], preferredSource: alternate)
            check(model.document?.source == alternate && model.books.first?.sourceFailure == nil,
                  "retry just the chosen alternative")
            model.closeDocument()
            if cloudFirst { server.row.url = "https://example.org/replacement.pdf" }
            else { server.row.stored = false }
            await model.open(model.books[0], preferredSource: alternate)
            check(model.document == nil && server.downloads.count == 3, "do not use a stale source after revalidation")
            await model.signOut()
        }
    }
}
