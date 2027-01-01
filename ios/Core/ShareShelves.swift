import Foundation

struct ShareShelf: Codable, Identifiable, Equatable {
    let id: String?
    let name: String
    let count: Int

    static func rows(_ categories: [ShelfCategory], books: [String: Book]) -> [Self] {
        let ids = Set(categories.map(\.id))
        var counts: [String: Int] = [:]
        for book in books.values {
            let id = book.categoryId ?? ""
            counts[ids.contains(id) ? id : "", default: 0] += 1
        }
        return [Self(id: nil, name: "未分类", count: counts["", default: 0])] + categories.map {
            Self(id: $0.id, name: $0.name, count: counts[$0.id, default: 0])
        }
    }
}

struct ShareSelection: Codable, Equatable {
    let id: String?
    // Only present for a category that is staged until the final submission.
    let name: String?
    static let none = Self(id: nil, name: nil)
}

struct ShareRecord: Codable {
    let key, title: String
    let categoryId: String?
    let createdAt: Int
}

struct ShareCatalog: Decodable {
    let resetVersion: Int
    let shelves: [ShareShelf]
    let existing: ShareRecord?

    var selection: ShareSelection {
        guard let id = existing?.categoryId, shelves.contains(where: { $0.id == id }) else { return .none }
        return ShareSelection(id: id, name: nil)
    }
}
