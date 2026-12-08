import Foundation
import Testing
@testable import PhoneShadeFilterKit

@Suite("Reading PSBL lists")
struct BlocklistTests {
    let list: Blocklist

    init() throws {
        list = try Blocklist(data: Fixture.blocklist([
            "doubleclick.net", "tracker.example.com", "ads.io", "zzz.test", "a.co",
        ]))
    }

    @Test func countsEntries() {
        #expect(list.count == 5)
    }

    @Test(arguments: ["doubleclick.net", "ads.io", "a.co", "zzz.test", "tracker.example.com"])
    func matchesListedDomains(name: String) {
        #expect(list.matches(name))
    }

    @Test(arguments: ["stats.g.doubleclick.net", "x.ads.io", "deep.a.b.tracker.example.com", "DoubleClick.NET."])
    func matchesSubdomains(name: String) {
        #expect(list.matches(name))
    }

    @Test(arguments: ["example.com", "com", "notdoubleclick.net", "doubleclick.network", "ads.io.evil", "a.c", "", "zzz.tes"])
    func doesNotMatchParentsOrLookalikes(name: String) {
        #expect(!list.matches(name))
    }

    @Test func emptyListMatchesNothing() throws {
        let empty = try Blocklist(data: Fixture.blocklist([]))
        #expect(empty.count == 0)
        #expect(!empty.matches("anything.com"))
    }

    @Test func searchesLargeListsCorrectly() throws {
        let domains = (0..<5_000).map { "host\($0).tracker\($0 % 37).example" }
        let large = try Blocklist(data: Fixture.blocklist(domains))
        for domain in domains.shuffled().prefix(500) {
            #expect(large.matches(domain))
            #expect(large.matches("sub." + domain))
        }
        #expect(!large.matches("host5000.tracker5.example"))
    }

    @Test func loadsAMappedFile() throws {
        let directory = try Fixture.temporaryDirectory()
        let url = directory.appendingPathComponent("trackers.bin")
        try Fixture.blocklist(["tracker.example"]).write(to: url)
        let loaded = try Blocklist.load(contentsOf: url)
        #expect(loaded.matches("cdn.tracker.example"))
    }

    @Test func rejectsShortFiles() {
        #expect(throws: Blocklist.FormatError.tooShort) { try Blocklist(data: Data("PSBL".utf8)) }
    }

    @Test func rejectsBadMagic() {
        var data = Fixture.blocklist(["a.com"])
        data[0] = UInt8(ascii: "X")
        #expect(throws: Blocklist.FormatError.badMagic) { try Blocklist(data: data) }
    }

    @Test func rejectsOtherVersions() {
        var data = Fixture.blocklist(["a.com"])
        data[4] = 2
        #expect(throws: Blocklist.FormatError.unsupportedVersion(2)) { try Blocklist(data: data) }
    }

    @Test func rejectsCountsLargerThanTheFile() {
        var data = Fixture.blocklist(["a.com"])
        data[8] = 0xFF
        data[9] = 0xFF
        #expect(throws: Blocklist.FormatError.offsetsTruncated) { try Blocklist(data: data) }
    }

    @Test func rejectsOffsetsOutsideTheStrings() {
        var data = Fixture.blocklist(["a.com", "b.com"])
        data[16] = 200  // offsets[1] past the end
        #expect(throws: Blocklist.FormatError.badOffset(index: 1)) { try Blocklist(data: data) }
    }

    @Test func rejectsOffsetsThatGoBackwards() {
        var data = Fixture.blocklist(["a.com", "b.com", "c.com"])
        data[20] = 1  // offsets[2] = 1 < offsets[1] = 5
        #expect(throws: Blocklist.FormatError.badOffset(index: 2)) { try Blocklist(data: data) }
    }

    @Test func randomBytesNeverCrash() {
        var generator = SeededGenerator(state: 7)
        let header = Data("PSBL".utf8) + Data([1, 0, 0, 0])
        for _ in 0..<5_000 {
            let tail = (0..<Int.random(in: 0...64, using: &generator)).map { _ in UInt8.random(in: 0...255, using: &generator) }
            if let list = try? Blocklist(data: header + Data(tail)) {
                _ = list.matches("a.b.c")
            }
        }
    }
}
