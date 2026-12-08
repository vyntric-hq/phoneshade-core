import Foundation
import Testing
@testable import PhoneShadeFilterKit

@Suite("Parsing DNS queries")
struct DNSQueryParseTests {
    @Test func readsHeaderAndQuestion() throws {
        let query = try DNSQuery.parse(Fixture.query("Ads.Example.COM", type: DNSRecordType.aaaa, id: 0x1234))
        #expect(query.id == 0x1234)
        #expect(query.flags == 0x0100)
        #expect(query.type == DNSRecordType.aaaa)
        #expect(query.questionClass == DNSClass.internet)
        #expect(query.name == "ads.example.com")
        // Case is preserved for echoing back (0x20 randomisation relies on it).
        #expect(query.labels.map { String(decoding: $0, as: UTF8.self) } == ["Ads", "Example", "COM"])
    }

    @Test func rootNameIsEmpty() throws {
        var message = Fixture.query("x")
        // Replace the name with the root (a single zero byte).
        message.replaceSubrange(12..<15, with: [0])
        let query = try DNSQuery.parse(message)
        #expect(query.normalizedName.isEmpty)
        #expect(query.labels.isEmpty)
    }

    @Test func ignoresTrailingAdditionalRecords() throws {
        var message = Fixture.query("example.com")
        message[11] = 1  // ARCOUNT = 1 (an EDNS OPT record follows)
        message.append(contentsOf: [0, 0, 41, 0x10, 0, 0, 0, 0, 0, 0, 0])
        #expect(try DNSQuery.parse(message).name == "example.com")
    }

    @Test func rejectsResponses() {
        #expect(throws: DNSParseError.notAQuery) { try DNSQuery.parse(Fixture.query("a.com", flags: 0x8180)) }
    }

    @Test func rejectsQuestionCountsOtherThanOne() {
        #expect(throws: DNSParseError.unsupportedQuestionCount(0)) {
            try DNSQuery.parse(Fixture.query("a.com", questionCount: 0))
        }
        #expect(throws: DNSParseError.unsupportedQuestionCount(2)) {
            try DNSQuery.parse(Fixture.query("a.com", questionCount: 2))
        }
    }

    @Test func everyTruncationThrowsInsteadOfCrashing() {
        let full = Fixture.query("tracker.example.com")
        for length in 0..<full.count {
            #expect(throws: DNSParseError.truncated) { try DNSQuery.parse(full.prefix(length)) }
        }
    }

    @Test func rejectsReservedLabelTypes() {
        var message = Fixture.query("a.com")
        message[12] = 0x41  // 0b01 prefix
        #expect(throws: DNSParseError.invalidLabelType) { try DNSQuery.parse(message) }
    }

    @Test func rejectsPointersThatDontPointBackwards() {
        // A pointer to itself (offset 12) and one forwards, both would loop or read garbage.
        var selfPointer = Fixture.query("a.com")
        selfPointer.replaceSubrange(12..<19, with: [0xC0, 12])
        #expect(throws: DNSParseError.invalidPointer) { try DNSQuery.parse(selfPointer) }

        var intoHeader = Fixture.query("a.com")
        intoHeader.replaceSubrange(12..<19, with: [0xC0, 2])
        #expect(throws: DNSParseError.invalidPointer) { try DNSQuery.parse(intoHeader) }

        var truncatedPointer = Fixture.query("a.com").prefix(12)
        truncatedPointer.append(0xC0)
        #expect(throws: DNSParseError.truncated) { try DNSQuery.parse(truncatedPointer) }
    }

    @Test func rejectsNamesLongerThanDNSAllows() {
        let label = String(repeating: "a", count: 63)
        let name = Array(repeating: label, count: 5).joined(separator: ".")  // 5 × 64 + 1 > 255
        #expect(throws: DNSParseError.nameTooLong) { try DNSQuery.parse(Fixture.query(name)) }
    }

    @Test func acceptsTheLongestLegalName() throws {
        // 3 × 64 + 62 + 1 = 255 bytes on the wire.
        let name = [String(repeating: "a", count: 63), String(repeating: "b", count: 63),
                    String(repeating: "c", count: 63), String(repeating: "d", count: 61)].joined(separator: ".")
        #expect(try DNSQuery.parse(Fixture.query(name)).name == name)
    }

    @Test func randomBytesNeverCrash() {
        var generator = SeededGenerator(state: 0x5EED)
        for _ in 0..<20_000 {
            let length = Int.random(in: 0...80, using: &generator)
            let bytes = (0..<length).map { _ in UInt8.random(in: 0...255, using: &generator) }
            _ = try? DNSQuery.parse(Data(bytes))
            _ = DNSResponse.formatError(forUnparsable: Data(bytes))
        }
    }

    @Test func mutatedQueriesNeverCrash() {
        var generator = SeededGenerator(state: 42)
        let base = [UInt8](Fixture.query("a.b.tracker.example.com"))
        for _ in 0..<20_000 {
            var bytes = base
            for _ in 0..<Int.random(in: 1...4, using: &generator) {
                bytes[Int.random(in: 0..<bytes.count, using: &generator)] = UInt8.random(in: 0...255, using: &generator)
            }
            if let query = try? DNSQuery.parse(Data(bytes)) {
                _ = DNSResponse.blocked(for: query)
            }
        }
    }
}

@Suite("Building DNS answers")
struct DNSResponseTests {
    @Test func blockedAAnswersZeroAddress() throws {
        let query = try DNSQuery.parse(Fixture.query("Tracker.example.com", id: 0xABCD))
        let answer = DNSResponse.blocked(for: query)
        let bytes = [UInt8](answer)

        #expect(Fixture.uint16(answer, at: 0) == 0xABCD)
        let flags = Fixture.uint16(answer, at: 2)
        #expect(flags & 0x8000 != 0, "QR set")
        #expect(flags & 0x0100 != 0, "RD copied")
        #expect(flags & 0x0080 != 0, "RA set")
        #expect(flags & 0x000F == 0, "NOERROR")
        #expect(Fixture.uint16(answer, at: 4) == 1)
        #expect(Fixture.uint16(answer, at: 6) == 1)

        // The question is echoed byte for byte, original case included.
        let question = [UInt8](Fixture.query("Tracker.example.com").suffix(from: 12))
        #expect(Array(bytes[12..<(12 + question.count)]) == question)

        let record = Array(bytes[(12 + question.count)...])
        #expect(record[0..<2] == [0xC0, 0x0C])
        #expect(UInt16(record[2]) << 8 | UInt16(record[3]) == DNSRecordType.a)
        let ttl = UInt32(record[6]) << 24 | UInt32(record[7]) << 16 | UInt32(record[8]) << 8 | UInt32(record[9])
        #expect(ttl == 60)
        #expect(UInt16(record[10]) << 8 | UInt16(record[11]) == 4)
        #expect(Array(record[12...]) == [0, 0, 0, 0])
    }

    @Test func blockedAAAAAnswersUnspecifiedAddress() throws {
        let query = try DNSQuery.parse(Fixture.query("tracker.example.com", type: DNSRecordType.aaaa))
        let answer = [UInt8](DNSResponse.blocked(for: query))
        #expect(answer.count == 12 + 25 + 12 + 16)
        #expect(Array(answer.suffix(18)) == [0, 16] + [UInt8](repeating: 0, count: 16))
    }

    @Test(arguments: [UInt16(65), 64, 15, 16, 255])
    func blockedOtherTypesAreNXDOMAIN(type: UInt16) throws {
        let query = try DNSQuery.parse(Fixture.query("tracker.example.com", type: type))
        let answer = DNSResponse.blocked(for: query)
        #expect(Fixture.uint16(answer, at: 2) & 0x000F == DNSResponseCode.nameError.rawValue)
        #expect(Fixture.uint16(answer, at: 6) == 0, "no answer records")
        #expect(try DNSQuery.parse(Fixture.query("tracker.example.com", type: type)).type == type)
    }

    @Test func answersParseBackAsTheSameQuestion() throws {
        let query = try DNSQuery.parse(Fixture.query("a.b.example.org", type: DNSRecordType.aaaa, id: 7))
        var answer = DNSResponse.answer(for: query, code: .serverFailure)
        #expect(Fixture.uint16(answer, at: 2) & 0x000F == DNSResponseCode.serverFailure.rawValue)
        // Clear QR so the query parser reads it back.
        answer[2] &= 0x7F
        let roundTrip = try DNSQuery.parse(answer)
        #expect(roundTrip.id == 7)
        #expect(roundTrip.name == "a.b.example.org")
        #expect(roundTrip.type == DNSRecordType.aaaa)
    }

    @Test func formatErrorNeedsAHeader() {
        #expect(DNSResponse.formatError(forUnparsable: Data([1, 2, 3, 4, 5])) == nil)
        let answer = DNSResponse.formatError(forUnparsable: Data([0x12, 0x34, 0x01, 0x00] + [UInt8](repeating: 0xFF, count: 8)))
        #expect(answer.map([UInt8].init) == [0x12, 0x34, 0x81, 0x81, 0, 0, 0, 0, 0, 0, 0, 0])
    }
}

@Suite("DNS over TCP framing")
struct DNSStreamFramerTests {
    @Test func reassemblesMessagesSplitAcrossReads() throws {
        let message = Fixture.query("example.com")
        let framed = try #require(DNSStreamFramer.frame(message))
        var framer = DNSStreamFramer()
        #expect(framer.append(framed.prefix(1)).isEmpty)
        #expect(framer.append(framed.dropFirst(1).prefix(5)).isEmpty)
        #expect(framer.append(framed.dropFirst(6)) == [message])
        #expect(framer.pendingByteCount == 0)
    }

    @Test func splitsSeveralMessagesInOneRead() throws {
        let first = Fixture.query("one.example")
        let second = Fixture.query("two.example")
        var stream = try #require(DNSStreamFramer.frame(first))
        stream.append(try #require(DNSStreamFramer.frame(second)))
        stream.append(0x00)  // start of a third length prefix
        var framer = DNSStreamFramer()
        #expect(framer.append(stream) == [first, second])
        #expect(framer.pendingByteCount == 1)
    }

    @Test func zeroLengthMessageIsYieldedEmpty() {
        var framer = DNSStreamFramer()
        #expect(framer.append(Data([0, 0])) == [Data()])
    }

    @Test func refusesMessagesTooLongToFrame() {
        #expect(DNSStreamFramer.frame(Data(count: 65_536)) == nil)
        #expect(DNSStreamFramer.frame(Data(count: 65_535))?.prefix(2).map { $0 } == [0xFF, 0xFF])
    }
}
