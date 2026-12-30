import Foundation

extension ModelTests {
    static func annotationRetries() async {
        let server = Fixture(), model = server.model()
        let fingerprint = String(repeating: "b", count: 64)
        server.row.key = String(repeating: "A", count: 43)
        server.annotationData = Data(#"{"version":0,"items":[],"fingerprint":null}"#.utf8)
        await model.start()
        await model.open(model.books[0])
        guard let file = model.document?.file else { check(false, "open annotation retry fixture"); return }
        model.metadata(author: nil, pages: 200, file: file)
        model.readerPainted(file: file)
        server.annotationErrors = [URLError(.networkConnectionLost)]
        check(await model.annotations(file: file, fingerprint: fingerprint) != nil && server.annotationReads == 2,
              "one interrupted annotation GET may recover")
        server.annotationErrors = [ServiceError("annotations_unavailable"), URLError(.timedOut)]
        check(await model.annotations(file: file, fingerprint: fingerprint) == nil && server.annotationReads == 4,
              "retry budget is exhausted after two attempts")
        server.annotationErrors = [ServiceError("annotations_record_changed")]
        check(await model.annotations(file: file, fingerprint: fingerprint) == nil && server.annotationReads == 5,
              "a changed record must not be retried")
        server.annotationErrors = [URLError(.timedOut)]
        let closing = Task { await model.annotations(file: file, fingerprint: fingerprint) }
        for _ in 0..<300 where server.annotationReads == 5 { await Task.yield() }
        check(await model.annotations(file: file, fingerprint: fingerprint) == nil && server.annotationReads == 6,
              "a concurrent caller cannot start a second request")
        model.closeDocument()
        check(await closing.value == nil && server.annotationReads == 6 && model.errorMessage == nil,
              "closing the reader cancels the delayed retry without surfacing a reader failure")
        await model.signOut()
    }

    static func annotationIsolation() async {
        await annotationRetries()
        let server = Fixture(), model = server.model()
        let fingerprint = String(repeating: "a", count: 64)
        server.row.key = String(repeating: "A", count: 43)
        server.annotationData = Data(#"{"version":1,"items":[],"fingerprint":"\#(fingerprint)"}"#.utf8)
        await model.start()
        await model.open(model.books[0])
        guard let file = model.document?.file else { check(false, "open a book for annotations"); return }
        model.metadata(author: nil, pages: 200, file: file)
        check(await model.annotations(file: file, fingerprint: fingerprint) == nil && server.annotationReads == 0,
              "defer highlights until a successful page paint")
        model.readerPainted(file: file)
        check(await model.annotations(file: file, fingerprint: fingerprint) != nil, "allow the current reading copy")
        let replaced = String(repeating: "b", count: 64)
        check(await model.annotations(file: file, fingerprint: replaced) == nil, "a different PDF cannot inherit highlights")
        server.duringAnnotationRead = { model.closeDocument() }
        check(await model.annotations(file: file, fingerprint: fingerprint) == nil, "drop a reply after close")
        await model.open(model.books[0])
        guard let next = model.document?.file else { check(false, "reopen for annotations"); return }
        model.metadata(author: nil, pages: 200, file: next)
        model.readerPainted(file: next)
        check(await model.annotations(file: file, fingerprint: fingerprint) == nil && server.annotationReads == 3,
              "a detached bridge cannot query the replacement reading copy")
        server.duringAnnotationRead = { await model.signOut() }
        check(await model.annotations(file: next, fingerprint: fingerprint) == nil && model.user == nil,
              "a reply from a signed-out account is never delivered")
        check(server.writes.isEmpty, "annotation reads do not manufacture progress")
    }
}
