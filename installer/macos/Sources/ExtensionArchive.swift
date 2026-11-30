import Foundation

// Restrict extraction to the exact, simple ZIP format emitted by our Linux
// publisher: regular files, no extra fields, descriptors, ZIP64 or comments.
enum ExtensionArchive {
    private static func invalid() -> InstallFailure { InstallFailure(message: "Unsafe or invalid extension archive.") }
    static func paths(in data: Data) throws -> Set<String> {
        func u16(_ i: Int) -> Int { Int(data[i]) | Int(data[i+1]) << 8 }
        func u32(_ i: Int) -> Int { u16(i) | u16(i+2) << 16 }
        guard data.count >= 22, data.count <= 536_870_912 else { throw invalid() }
        let end = data.count - 22
        guard u32(end) == 0x06054b50, u16(end+4) == 0, u16(end+6) == 0,
              u16(end+8) == u16(end+10), u16(end+20) == 0 else { throw invalid() }
        let count = u16(end+10), start = u32(end+16), length = u32(end+12)
        guard count > 0, count <= 20_000, start <= end, length == end-start else { throw invalid() }
        var cursor = start, nextLocal = 0, total = 0
        var names = Set<String>(), folded = Set<String>()
        for _ in 0..<count {
            guard cursor <= end-46, u32(cursor) == 0x02014b50 else { throw invalid() }
            let flags = u16(cursor+8), method = u16(cursor+10)
            let compressed = u32(cursor+20), size = u32(cursor+24), nameLength = u16(cursor+28)
            let local = u32(cursor+42), mode = u32(cursor+38) >> 16
            guard flags == 0 || flags == 0x800, method == 8 || method == 0,
                  nameLength > 0, nameLength <= end-cursor-46,
                  u16(cursor+30) == 0, u16(cursor+32) == 0, u16(cursor+34) == 0,
                  mode & 0xf000 == 0x8000, size <= 536_870_912-total,
                  local == nextLocal, local <= start-30, u32(local) == 0x04034b50,
                  u16(local+6) == flags, u16(local+8) == method,
                  u32(local+14) == u32(cursor+16), u32(local+18) == compressed,
                  u32(local+22) == size, u16(local+26) == nameLength, u16(local+28) == 0,
                  nameLength <= start-local-30,
                  compressed <= start-local-30-nameLength else { throw invalid() }
            let nameData = data.subdata(in: cursor+46..<cursor+46+nameLength)
            guard nameData == data.subdata(in: local+30..<local+30+nameLength),
                  let name = String(data: nameData, encoding: .utf8),
                  !name.contains("\\"), !name.contains(":"),
                  !name.unicodeScalars.contains(where: { $0.value < 32 || $0.value == 127 }),
                  name.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") }) else { throw invalid() }
            let canonical = name.decomposedStringWithCanonicalMapping.folding(options: [.caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            guard names.insert(name).inserted, folded.insert(canonical).inserted else { throw invalid() }
            nextLocal = local+30+nameLength+compressed
            cursor += 46+nameLength
            total += size
        }
        guard cursor == end, nextLocal == start, names.contains("manifest.json") else { throw invalid() }
        for name in folded {
            var parts = name.split(separator: "/")
            while parts.count > 1 {
                parts.removeLast()
                if folded.contains(parts.joined(separator: "/")) { throw invalid() }
            }
        }
        return names
    }
    static func extract(file: URL, to root: URL) throws {
        let expected = try paths(in: Data(contentsOf: file, options: .mappedIfSafe))
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/unzip")
        process.arguments = ["-qq", file.path, "-d", root.path]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { throw invalid() }
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey]
        guard let files = FileManager.default.enumerator(at: root, includingPropertiesForKeys: Array(keys)) else { throw invalid() }
        var seen = Set<String>()
        for case let url as URL in files {
            let values = try url.resourceValues(forKeys: keys)
            guard values.isSymbolicLink != true else { throw invalid() }
            if values.isDirectory == true { continue }
            guard values.isRegularFile == true else { throw invalid() }
            let prefix = root.standardizedFileURL.path + "/"
            let path = url.standardizedFileURL.path
            guard path.hasPrefix(prefix) else { throw invalid() }
            let name = String(path.dropFirst(prefix.count))
            guard expected.contains(name) else { throw invalid() }
            seen.insert(name)
        }
        guard seen == expected else { throw invalid() }
    }
}
