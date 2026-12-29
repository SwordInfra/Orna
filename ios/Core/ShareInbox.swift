import Foundation

struct ShareOwner: Codable, Equatable {
    let user, device: String
    let reset: Int
    init(_ auth: Credential) {
        user = auth.user.id
        device = auth.deviceId
        reset = auth.resetVersion
    }
}

/// One pending share if the short-lived token has expired. Only the containing
/// app can renew the session. No passwords, tokens or arbitrary paths on disk.
struct ShareInbox {
    let root: URL
    private var pending: URL { root.appendingPathComponent("pending", isDirectory: true) }
    private var metadata: URL { pending.appendingPathComponent("item.json") }
    struct Envelope: Codable {
        let id: UUID
        let owner: ShareOwner
        let item: SharedItem
        // Even an upload waiting on a heartbeat must never pick up a later share’s bytes.
        var filename: String { id.uuidString + ".pdf" }
    }

    func enqueue(_ item: SharedItem, file: URL?, owner: ShareOwner) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        if fm.fileExists(atPath: pending.path) { throw ServiceError("share_pending") }
        let envelope = Envelope(id: UUID(), owner: owner, item: item)
        let staging = root.appendingPathComponent(envelope.id.uuidString, isDirectory: true)
        try fm.createDirectory(at: staging, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: staging) }
        #if os(iOS)
        var attributes = URLResourceValues()
        attributes.isExcludedFromBackup = true
        var folder = staging
        try folder.setResourceValues(attributes)
        try fm.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: staging.path)
        #endif
        if item.source == .local {
            guard let file else { throw ServiceError("invalid_pdf") }
            try SharedItem.validatePDF(file)
            let target = staging.appendingPathComponent(envelope.filename)
            try fm.copyItem(at: file, to: target)
            #if os(iOS)
            try fm.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
            #endif
        }
        let data = try JSONEncoder().encode(envelope)
        #if os(iOS)
        try data.write(to: staging.appendingPathComponent("item.json"), options: .completeFileProtection)
        #else
        try data.write(to: staging.appendingPathComponent("item.json"))
        #endif
        // A concurrent share cannot replace a non-empty pending directory.
        try fm.moveItem(at: staging, to: pending)
    }

    func next(for owner: ShareOwner) throws -> Envelope? {
        guard FileManager.default.fileExists(atPath: metadata.path) else { return nil }
        let data = try Data(contentsOf: metadata)
        guard let entry = try? JSONDecoder().decode(Envelope.self, from: data),
              entry.owner == owner else { clear(); return nil }
        return entry
    }

    func file(for entry: Envelope) -> URL? {
        entry.item.source == .local ? pending.appendingPathComponent(entry.filename) : nil
    }

    func remove(_ entry: Envelope) {
        guard let data = try? Data(contentsOf: metadata),
              let current = try? JSONDecoder().decode(Envelope.self, from: data),
              entry.id == current.id else { return }
        clear()
    }

    func clear() { try? FileManager.default.removeItem(at: pending) }
}
