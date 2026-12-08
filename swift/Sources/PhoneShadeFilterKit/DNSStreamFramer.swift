import Foundation

/// DNS over TCP (RFC 1035 §4.2.2, RFC 7766): each message is preceded by its length as a
/// two-byte big-endian integer. A stream read can hold part of a message or several; this
/// buffers bytes and hands back whole messages.
public struct DNSStreamFramer: Sendable {
    public static let maxMessageLength = Int(UInt16.max)

    private var buffer = Data()

    public init() {}

    /// Adds bytes read from the stream and returns every message now complete, in order.
    public mutating func append(_ bytes: Data) -> [Data] {
        buffer.append(bytes)
        var messages: [Data] = []
        while buffer.count >= 2 {
            let start = buffer.startIndex
            let length = Int(buffer[start]) << 8 | Int(buffer[start + 1])
            guard buffer.count >= 2 + length else { break }
            messages.append(Data(buffer[(start + 2)..<(start + 2 + length)]))
            buffer.removeSubrange(start..<(start + 2 + length))
        }
        return messages
    }

    /// Bytes received that don't yet make a whole message.
    public var pendingByteCount: Int { buffer.count }

    /// Prefixes a message with its length. Nil when it's too long for the format.
    public static func frame(_ message: Data) -> Data? {
        guard message.count <= maxMessageLength else { return nil }
        var out = Data(capacity: message.count + 2)
        out.append(UInt8(message.count >> 8))
        out.append(UInt8(message.count & 0xFF))
        out.append(message)
        return out
    }
}
