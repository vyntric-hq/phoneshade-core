import Foundation
@testable import PhoneShadeFilterKit

/// Builds fixtures in memory. List files are never committed to the tests.
enum Fixture {
    /// Encodes domains in the PSBL format, sorted bytewise and de-duplicated as the real
    /// generator does.
    static func blocklist(_ domains: [String]) -> Data {
        let sorted = Array(Set(domains.map { Array($0.utf8) })).sorted { $0.lexicographicallyPrecedes($1) }
        var out = Data("PSBL".utf8)
        appendLE(1, to: &out)
        appendLE(UInt32(sorted.count), to: &out)
        var offset: UInt32 = 0
        for domain in sorted {
            appendLE(offset, to: &out)
            offset += UInt32(domain.count)
        }
        for domain in sorted { out.append(contentsOf: domain) }
        return out
    }

    static func appendLE(_ value: UInt32, to out: inout Data) {
        withUnsafeBytes(of: value.littleEndian) { out.append(contentsOf: $0) }
    }

    /// A standard recursive query for one name.
    static func query(
        _ name: String, type: UInt16 = DNSRecordType.a, id: UInt16 = 0xBEEF,
        flags: UInt16 = 0x0100, questionCount: UInt16 = 1
    ) -> Data {
        var out = Data()
        append16(id, to: &out)
        append16(flags, to: &out)
        append16(questionCount, to: &out)
        append16(0, to: &out)
        append16(0, to: &out)
        append16(0, to: &out)
        out.append(encodedName(name))
        append16(type, to: &out)
        append16(DNSClass.internet, to: &out)
        return out
    }

    static func encodedName(_ name: String) -> Data {
        var out = Data()
        for label in name.split(separator: ".") {
            out.append(UInt8(label.utf8.count))
            out.append(contentsOf: label.utf8)
        }
        out.append(0)
        return out
    }

    static func append16(_ value: UInt16, to out: inout Data) {
        out.append(UInt8(value >> 8))
        out.append(UInt8(value & 0xFF))
    }

    static func uint16(_ data: Data, at offset: Int) -> UInt16 {
        let bytes = [UInt8](data)
        return UInt16(bytes[offset]) << 8 | UInt16(bytes[offset + 1])
    }

    static func temporaryDirectory() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("psfk-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }
}

/// A deterministic generator so fuzz failures reproduce.
struct SeededGenerator: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state = state &* 6364136223846793005 &+ 1442695040888963407
        return state
    }
}
