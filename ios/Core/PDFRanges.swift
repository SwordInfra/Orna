import Foundation

// Native requests stay outside the web view. A cloud reader can supply a
// renewed credential without exposing it to PDF.js or reopening the book.
struct PDFRanges {
    static let chunkSize = 1024 * 1024
    static let maxBytes = 1024 * chunkSize

    let length: Int
    let read: (Int) async throws -> Data
    var readAuthorized: ((Int, Credential) async throws -> Data)? = nil
}
