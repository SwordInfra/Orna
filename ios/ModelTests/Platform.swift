import Foundation

@propertyWrapper struct Published<Value> { var wrappedValue: Value }
protocol ObservableObject {}
class UIImage {
    struct Bitmap { let bytesPerRow = 4, width = 1, height = 1 }
    var cgImage: Bitmap? { Bitmap() }
    init?(data: Data) {}
}
enum UIDevice {
    enum Idiom { case pad, phone }
    static var current: UIDevice.Type { self }
    static let userInterfaceIdiom = Idiom.phone
}

@MainActor enum Vault {
    static var saved: SavedSession?
    static var locked = false
    static func load() throws -> SavedSession? {
        guard !locked else { throw ServiceError("vault") }
        return saved
    }
    static func store(_ session: SavedSession) throws {
        guard !locked else { throw ServiceError("vault") }
        saved = try JSONDecoder().decode(SavedSession.self, from: JSONEncoder().encode(session))
    }
    static func clear() throws { saved = nil }
}
