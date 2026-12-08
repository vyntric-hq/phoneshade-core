import Foundation

/// A sorted list of domains in the `PSBL` binary format, searched in place.
///
/// Layout (all integers u32 little-endian):
///
///     "PSBL" | version = 1 | count | offsets[count] | strings
///
/// `strings` holds lowercase ASCII domains, concatenated without separators and sorted
/// ascending bytewise. Domain `i` spans `offsets[i] ..< offsets[i + 1]` (the last runs to the
/// end of the file); offsets are relative to the start of `strings`.
///
/// The file is memory-mapped and never copied into Swift collections: the extension runs
/// under a tight memory limit, and mapped pages are clean memory the system can drop.
public struct Blocklist: Sendable {
    public enum FormatError: Error, Equatable, Sendable {
        case tooShort
        case badMagic
        case unsupportedVersion(UInt32)
        /// The offset table runs past the end of the file.
        case offsetsTruncated
        /// An offset points outside the strings section, or offsets go backwards.
        case badOffset(index: Int)
    }

    static let magic: [UInt8] = Array("PSBL".utf8)
    static let supportedVersion: UInt32 = 1
    static let headerLength = 12

    private let data: Data
    private let stringsStart: Int
    public let count: Int

    /// Validates the header and offset table once (one linear pass), so lookups can index
    /// without further checks.
    public init(data: Data) throws(FormatError) {
        var result: Result<(count: Int, stringsStart: Int), FormatError> = .failure(.tooShort)
        data.withUnsafeBytes { raw in
            result = Result { () throws(FormatError) in try Blocklist.validate(raw) }
        }
        let layout = try result.get()
        self.data = data
        self.count = layout.count
        self.stringsStart = layout.stringsStart
    }

    /// Maps a list file. Throws on a missing or unreadable file, or a bad format.
    public static func load(contentsOf url: URL) throws -> Blocklist {
        try Blocklist(data: Data(contentsOf: url, options: .alwaysMapped))
    }

    private static func validate(_ raw: UnsafeRawBufferPointer) throws(FormatError) -> (count: Int, stringsStart: Int) {
        guard raw.count >= headerLength else { throw .tooShort }
        guard Array(raw[0..<4]) == magic else { throw .badMagic }
        let version = readUInt32(raw, at: 4)
        guard version == supportedVersion else { throw .unsupportedVersion(version) }
        let count = Int(readUInt32(raw, at: 8))
        let stringsStart = headerLength + 4 * count
        guard stringsStart <= raw.count else { throw .offsetsTruncated }
        let stringsLength = raw.count - stringsStart
        var previous = 0
        for index in 0..<count {
            let offset = Int(readUInt32(raw, at: headerLength + 4 * index))
            guard offset >= previous, offset <= stringsLength else { throw .badOffset(index: index) }
            previous = offset
        }
        return (count, stringsStart)
    }

    private static func readUInt32(_ raw: UnsafeRawBufferPointer, at offset: Int) -> UInt32 {
        UInt32(raw[offset]) | UInt32(raw[offset + 1]) << 8 | UInt32(raw[offset + 2]) << 16
            | UInt32(raw[offset + 3]) << 24
    }

    /// True when `name` or any parent domain is on the list.
    ///
    /// `name` must already be lowercase ASCII without a trailing dot (as `DNSQuery` gives it).
    /// For `a.b.example.com` this searches `a.b.example.com`, `b.example.com`, `example.com`,
    /// then `com`.
    public func matches(_ name: [UInt8]) -> Bool {
        guard count > 0, !name.isEmpty else { return false }
        return data.withUnsafeBytes { raw in
            name.withUnsafeBufferPointer { nameBytes in
                var start = 0
                while start < nameBytes.count {
                    let suffix = UnsafeBufferPointer(rebasing: nameBytes[start...])
                    if containsExact(suffix, in: raw) { return true }
                    guard let dot = nameBytes[start...].firstIndex(of: UInt8(ascii: ".")) else { break }
                    start = dot + 1
                }
                return false
            }
        }
    }

    /// Convenience for tests and tools: lowercases and strips a trailing dot first.
    public func matches(_ name: String) -> Bool {
        var bytes = Array(name.lowercased().utf8)
        if bytes.last == UInt8(ascii: ".") { bytes.removeLast() }
        return matches(bytes)
    }

    /// Binary search for an exact entry.
    private func containsExact(_ key: UnsafeBufferPointer<UInt8>, in raw: UnsafeRawBufferPointer) -> Bool {
        var low = 0
        var high = count - 1
        while low <= high {
            let mid = low + (high - low) / 2
            let order = compare(entryAt: mid, with: key, in: raw)
            if order == 0 { return true }
            if order < 0 { low = mid + 1 } else { high = mid - 1 }
        }
        return false
    }

    /// Bytewise order of entry `index` against `key`: negative, zero, or positive.
    private func compare(entryAt index: Int, with key: UnsafeBufferPointer<UInt8>, in raw: UnsafeRawBufferPointer) -> Int {
        let start = stringsStart + Int(Self.readUInt32(raw, at: Self.headerLength + 4 * index))
        let end = index + 1 < count
            ? stringsStart + Int(Self.readUInt32(raw, at: Self.headerLength + 4 * (index + 1)))
            : raw.count
        let entryLength = end - start
        let shared = min(entryLength, key.count)
        if shared > 0, let keyBase = key.baseAddress, let rawBase = raw.baseAddress {
            let order = memcmp(rawBase + start, keyBase, shared)
            if order != 0 { return Int(order) }
        }
        return entryLength - key.count
    }
}
