import Foundation

// The small slice of the DNS wire format (RFC 1035) the filter needs: read the one question
// in a query, and write the few answers the filter gives itself (blocked, FORMERR, SERVFAIL).
// Everything else is forwarded as raw bytes and never parsed. Every read is bounds-checked;
// malformed input throws, it never traps.

public enum DNSRecordType {
    public static let a: UInt16 = 1
    public static let aaaa: UInt16 = 28
}

public enum DNSClass {
    public static let internet: UInt16 = 1
}

public enum DNSResponseCode: UInt16, Sendable {
    case noError = 0
    case formatError = 1
    case serverFailure = 2
    case nameError = 3  // NXDOMAIN
}

public enum DNSParseError: Error, Equatable, Sendable {
    /// The message ends before the header or question does.
    case truncated
    /// The QR bit is set: this is a response, not a query.
    case notAQuery
    /// Only single-question queries are answered (every real resolver client sends one).
    case unsupportedQuestionCount(UInt16)
    /// A label length byte uses the reserved 0b01/0b10 prefixes.
    case invalidLabelType
    /// The name is longer than DNS allows (255 bytes on the wire).
    case nameTooLong
    /// A compression pointer points forward, at itself, or loops.
    case invalidPointer
}

/// A parsed DNS query: header fields plus its single question.
public struct DNSQuery: Sendable, Equatable {
    public static let headerLength = 12
    /// RFC 1035 limit on an encoded name, including length bytes and the root.
    static let maxNameWireLength = 255

    public let id: UInt16
    public let flags: UInt16
    /// The question's labels exactly as sent (case preserved, for echoing back).
    public let labels: [[UInt8]]
    /// The name in lowercase ASCII, labels joined by "." with no trailing dot; empty for the root.
    public let normalizedName: [UInt8]
    public let type: UInt16
    public let questionClass: UInt16

    /// The name as text, for tests and diagnostics. Never log it.
    public var name: String { String(decoding: normalizedName, as: UTF8.self) }

    public static func parse(_ message: Data) throws(DNSParseError) -> DNSQuery {
        var parsed: Result<DNSQuery, DNSParseError> = .failure(.truncated)
        message.withUnsafeBytes { raw in
            var reader = ByteReader(bytes: raw)
            parsed = Result { () throws(DNSParseError) -> DNSQuery in try parse(&reader) }
        }
        return try parsed.get()
    }

    private static func parse(_ reader: inout ByteReader) throws(DNSParseError) -> DNSQuery {
        let id = try reader.readUInt16()
        let flags = try reader.readUInt16()
        guard flags & 0x8000 == 0 else { throw .notAQuery }
        let questionCount = try reader.readUInt16()
        guard questionCount == 1 else { throw .unsupportedQuestionCount(questionCount) }
        // Answer, authority and additional counts: present in every header, unused here.
        try reader.skip(6)

        let labels = try readName(&reader)
        let type = try reader.readUInt16()
        let questionClass = try reader.readUInt16()

        var normalized: [UInt8] = []
        normalized.reserveCapacity(labels.reduce(0) { $0 + $1.count + 1 })
        for (index, label) in labels.enumerated() {
            if index > 0 { normalized.append(UInt8(ascii: ".")) }
            for byte in label {
                // ASCII-only lowercasing: DNS names compare case-insensitively on A–Z only.
                normalized.append((0x41...0x5A).contains(byte) ? byte | 0x20 : byte)
            }
        }
        return DNSQuery(
            id: id, flags: flags, labels: labels, normalizedName: normalized,
            type: type, questionClass: questionClass)
    }

    /// Reads a possibly compressed name. Pointers must point strictly backwards, which also
    /// rules out loops: every jump lands earlier than the last, so the walk terminates.
    private static func readName(_ reader: inout ByteReader) throws(DNSParseError) -> [[UInt8]] {
        var labels: [[UInt8]] = []
        var wireLength = 0
        var cursor = reader.offset
        var resumeAt: Int?  // where the main reader continues after the first pointer
        var lowestPointerTarget = cursor

        while true {
            guard cursor < reader.count else { throw .truncated }
            let length = Int(reader.byte(at: cursor))
            switch length & 0xC0 {
            case 0x00:
                if length == 0 {
                    reader.offset = resumeAt ?? (cursor + 1)
                    wireLength += 1
                    guard wireLength <= maxNameWireLength else { throw .nameTooLong }
                    return labels
                }
                let start = cursor + 1
                guard start + length <= reader.count else { throw .truncated }
                wireLength += 1 + length
                guard wireLength <= maxNameWireLength else { throw .nameTooLong }
                labels.append(reader.bytes(in: start..<(start + length)))
                cursor = start + length
            case 0xC0:
                guard cursor + 1 < reader.count else { throw .truncated }
                let target = ((length & 0x3F) << 8) | Int(reader.byte(at: cursor + 1))
                guard target < lowestPointerTarget, target >= DNSQuery.headerLength else {
                    throw .invalidPointer
                }
                if resumeAt == nil { resumeAt = cursor + 2 }
                lowestPointerTarget = target
                cursor = target
            default:
                throw .invalidLabelType
            }
        }
    }
}

/// Builds the answers the filter gives itself.
public enum DNSResponse {
    /// The TTL on blocked answers: short, so a list update or turning filtering off takes
    /// effect within a minute.
    public static let blockedTTL: UInt32 = 60

    private static let responseBit: UInt16 = 0x8000
    private static let opcodeMask: UInt16 = 0x7800
    private static let recursionDesiredBit: UInt16 = 0x0100
    private static let recursionAvailableBit: UInt16 = 0x0080

    /// A blocked lookup: A → 0.0.0.0, AAAA → ::, anything else → NXDOMAIN. ID and question kept.
    public static func blocked(for query: DNSQuery, ttl: UInt32 = blockedTTL) -> Data {
        let address: [UInt8]?
        switch (query.type, query.questionClass) {
        case (DNSRecordType.a, DNSClass.internet): address = [UInt8](repeating: 0, count: 4)
        case (DNSRecordType.aaaa, DNSClass.internet): address = [UInt8](repeating: 0, count: 16)
        default: address = nil
        }
        guard let address else { return answer(for: query, code: .nameError) }

        var out = header(for: query, code: .noError, answerCount: 1)
        appendQuestion(of: query, to: &out)
        out.append(contentsOf: [0xC0, UInt8(DNSQuery.headerLength)])  // pointer to the question name
        appendUInt16(query.type, to: &out)
        appendUInt16(DNSClass.internet, to: &out)
        appendUInt32(ttl, to: &out)
        appendUInt16(UInt16(address.count), to: &out)
        out.append(contentsOf: address)
        return out
    }

    /// An answer with no records and the given code, echoing the question.
    public static func answer(for query: DNSQuery, code: DNSResponseCode) -> Data {
        var out = header(for: query, code: code, answerCount: 0)
        appendQuestion(of: query, to: &out)
        return out
    }

    /// FORMERR for a message that couldn't be parsed. Needs at least a full header to read
    /// the ID from; anything shorter gets no answer at all.
    public static func formatError(forUnparsable message: Data) -> Data? {
        guard message.count >= DNSQuery.headerLength else { return nil }
        let bytes = [UInt8](message.prefix(4))
        let id = UInt16(bytes[0]) << 8 | UInt16(bytes[1])
        let flags = UInt16(bytes[2]) << 8 | UInt16(bytes[3])
        var out = Data()
        appendUInt16(id, to: &out)
        appendUInt16(
            responseBit | (flags & (opcodeMask | recursionDesiredBit)) | recursionAvailableBit
                | DNSResponseCode.formatError.rawValue, to: &out)
        out.append(contentsOf: [UInt8](repeating: 0, count: 8))
        return out
    }

    private static func header(for query: DNSQuery, code: DNSResponseCode, answerCount: UInt16) -> Data {
        var out = Data()
        out.reserveCapacity(64)
        appendUInt16(query.id, to: &out)
        appendUInt16(
            responseBit | (query.flags & (opcodeMask | recursionDesiredBit)) | recursionAvailableBit
                | code.rawValue, to: &out)
        appendUInt16(1, to: &out)  // questions
        appendUInt16(answerCount, to: &out)
        appendUInt16(0, to: &out)  // authority
        appendUInt16(0, to: &out)  // additional
        return out
    }

    private static func appendQuestion(of query: DNSQuery, to out: inout Data) {
        for label in query.labels {
            out.append(UInt8(label.count))
            out.append(contentsOf: label)
        }
        out.append(0)
        appendUInt16(query.type, to: &out)
        appendUInt16(query.questionClass, to: &out)
    }

    private static func appendUInt16(_ value: UInt16, to out: inout Data) {
        out.append(UInt8(value >> 8))
        out.append(UInt8(value & 0xFF))
    }

    private static func appendUInt32(_ value: UInt32, to out: inout Data) {
        appendUInt16(UInt16(value >> 16), to: &out)
        appendUInt16(UInt16(value & 0xFFFF), to: &out)
    }
}

/// Bounds-checked big-endian reads over a zero-based byte buffer.
struct ByteReader {
    let bytes: UnsafeRawBufferPointer
    var offset = 0

    var count: Int { bytes.count }

    func byte(at index: Int) -> UInt8 { bytes[index] }

    func bytes(in range: Range<Int>) -> [UInt8] { Array(bytes[range]) }

    mutating func readUInt16() throws(DNSParseError) -> UInt16 {
        guard offset + 2 <= bytes.count else { throw .truncated }
        defer { offset += 2 }
        return UInt16(bytes[offset]) << 8 | UInt16(bytes[offset + 1])
    }

    mutating func skip(_ length: Int) throws(DNSParseError) {
        guard offset + length <= bytes.count else { throw .truncated }
        offset += length
    }
}
