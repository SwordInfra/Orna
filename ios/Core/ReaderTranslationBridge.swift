import Foundation

/// One coordinator per reading copy. The bridge accepts no URL, account,
/// credential or arbitrary model request from the page.
@MainActor
final class ReaderTranslationBridge {
    typealias Translate = @MainActor (String, String) async throws -> String
    private var pending: Task<String, Error>?
    private var latestRequest = 0

    func cancel() {
        pending?.cancel()
        pending = nil
    }

    func handle(_ body: [String: Any], translate: @escaping Translate,
                settings: @MainActor () -> Void) async -> [String: Any] {
        func failure(_ error: ReaderTranslation.Failure) -> [String: Any] {
            ["ok": false, "error": error.rawValue]
        }
        switch body["type"] as? String {
        case "cancelTranslation" where body.count == 2:
            // A delayed cancellation for the previous language must not
            // kill a newer translation. Retire even a not-yet-started job.
            guard let id = body["requestId"] as? Int, id > 0 else { return failure(.invalidText) }
            if id >= latestRequest {
                latestRequest = id
                cancel()
            }
            return ["ok": true]
        case "translationSettings" where body.count == 1:
            settings()
            return ["ok": true]
        case "translate" where body.count == 4:
            break
        default:
            return failure(.invalidText)
        }
        guard let id = body["requestId"] as? Int, id > latestRequest,
              let text = body["text"] as? String, let target = body["target"] as? String,
              (try? ReaderTranslation(text, target: target)) != nil else { return failure(.invalidText) }
        latestRequest = id
        cancel()
        let task = Task { @MainActor in
            try Task.checkCancellation()
            return try await translate(text, target)
        }
        pending = task
        defer { if pending == task { pending = nil } }
        let result = await withTaskCancellationHandler(operation: { await task.result },
                                                       onCancel: { task.cancel() })
        guard pending == task, !task.isCancelled, !Task.isCancelled else { return failure(.unavailable) }
        switch result {
        case .success(let text): return ["ok": true, "text": text]
        case .failure(let error): return failure(error as? ReaderTranslation.Failure ?? .unavailable)
        }
    }
}
