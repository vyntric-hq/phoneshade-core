import Foundation
import Synchronization
import Testing
@testable import PhoneShadeFilterKit

/// Stands in for the network: the resolver upstream is the system boundary.
final class RecordingForwarder: DNSForwarder {
    enum Outcome { case echo, fail }
    private let outcome: Outcome
    private let received = Mutex<[Data]>([])

    init(_ outcome: Outcome) { self.outcome = outcome }

    var queries: [Data] { received.withLock { $0 } }

    func forward(_ query: Data) async throws -> Data {
        received.withLock { $0.append(query) }
        switch outcome {
        case .echo:
            var answer = query
            answer[2] |= 0x80  // mark as a response
            return answer
        case .fail:
            throw DoHError.transport(.timedOut)
        }
    }
}

final class Counter: Sendable {
    private let value = Mutex(0)
    func increment() { value.withLock { $0 += 1 } }
    var count: Int { value.withLock { $0 } }
}

@Suite("Answering a query end to end")
struct QueryResolverTests {
    let rules: FilterRules

    init() throws {
        rules = FilterRules(
            allow: try Blocklist(data: Fixture.blocklist(["fine.tracker.example"])),
            block: [try Blocklist(data: Fixture.blocklist(["tracker.example"]))]
        )
    }

    private func resolver(_ forwarder: RecordingForwarder, suspended: Bool = false, blocked: Counter = Counter()) -> QueryResolver {
        QueryResolver(rules: rules, forwarder: forwarder, isFilteringSuspended: { suspended }, onBlocked: { _ in blocked.increment() })
    }

    @Test func blockedLookupsAreAnsweredLocallyAndCounted() async throws {
        let forwarder = RecordingForwarder(.echo)
        let blocked = Counter()
        let answer = try #require(await resolver(forwarder, blocked: blocked).respond(to: Fixture.query("x.tracker.example", id: 99)))
        #expect(Fixture.uint16(answer, at: 0) == 99)
        #expect(Fixture.uint16(answer, at: 6) == 1)
        #expect(Array(answer.suffix(4)) == [0, 0, 0, 0])
        #expect(forwarder.queries.isEmpty, "blocked lookups never leave the phone")
        #expect(blocked.count == 1)
    }

    @Test func otherLookupsAreForwardedAsRawBytes() async throws {
        let forwarder = RecordingForwarder(.echo)
        let query = Fixture.query("news.example")
        let answer = try #require(await resolver(forwarder).respond(to: query))
        #expect(forwarder.queries == [query])
        #expect(answer.count == query.count)
        #expect(answer[2] & 0x80 != 0)
    }

    @Test func allowListedLookupsAreForwarded() async throws {
        let forwarder = RecordingForwarder(.echo)
        _ = await resolver(forwarder).respond(to: Fixture.query("fine.tracker.example"))
        #expect(forwarder.queries.count == 1)
    }

    @Test func localOffSwitchForwardsBlockedNames() async throws {
        let forwarder = RecordingForwarder(.echo)
        let blocked = Counter()
        _ = await resolver(forwarder, suspended: true, blocked: blocked).respond(to: Fixture.query("x.tracker.example"))
        #expect(forwarder.queries.count == 1)
        #expect(blocked.count == 0)
    }

    @Test func resolverFailureAnswersSERVFAIL() async throws {
        let answer = try #require(await resolver(RecordingForwarder(.fail)).respond(to: Fixture.query("news.example", id: 5)))
        #expect(Fixture.uint16(answer, at: 0) == 5)
        #expect(Fixture.uint16(answer, at: 2) & 0x000F == DNSResponseCode.serverFailure.rawValue)
    }

    @Test func malformedQueriesGetFORMERRAndAreNeverForwarded() async throws {
        let forwarder = RecordingForwarder(.echo)
        var malformed = Fixture.query("x.tracker.example")
        malformed.removeLast(6)
        let answer = try #require(await resolver(forwarder).respond(to: malformed))
        #expect(Fixture.uint16(answer, at: 2) & 0x000F == DNSResponseCode.formatError.rawValue)
        #expect(await resolver(forwarder).respond(to: Data([1, 2, 3])) == nil)
        #expect(forwarder.queries.isEmpty)
    }
}
