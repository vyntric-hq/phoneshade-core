import Foundation
import Synchronization
import Testing
@testable import PhoneShadeFilterKit

/// Stands in for the network: the resolver upstream is the system boundary.
final class RecordingForwarder: DNSForwarder {
    enum Outcome { case echo, fail }
    private let current: Mutex<Outcome>
    private let received = Mutex<[Data]>([])

    init(_ outcome: Outcome) { current = Mutex(outcome) }

    var outcome: Outcome {
        get { current.withLock { $0 } }
        set { current.withLock { $0 = newValue } }
    }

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

final class TestClock: Sendable {
    private let value = Mutex(Date(timeIntervalSince1970: 1_800_000_000))
    var now: Date { value.withLock { $0 } }
    func advance(by seconds: TimeInterval) { value.withLock { $0 += seconds } }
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

    private func resolver(
        _ forwarder: RecordingForwarder, network: RecordingForwarder? = nil, clock: TestClock = TestClock(),
        suspended: Bool = false, blocked: Counter = Counter()
    ) -> QueryResolver {
        QueryResolver(
            rules: rules, forwarder: forwarder, network: network, now: { clock.now },
            isFilteringSuspended: { suspended }, onBlocked: { _ in blocked.increment() })
    }

    @Test func shadesUpAsksTheNetworksOwnResolver() async throws {
        let encrypted = RecordingForwarder(.echo)
        let network = RecordingForwarder(.echo)
        let answer = await resolver(encrypted, network: network, suspended: true).respond(to: Fixture.query("x.tracker.example"))
        #expect(answer != nil)
        #expect(network.queries.count == 1)
        #expect(encrypted.queries.isEmpty, "as if the filter weren't there: a sign-in Wi-Fi only lets its own resolver through")
    }

    @Test func shadesUpStillResolvesWhenTheNetworkResolverFails() async throws {
        let encrypted = RecordingForwarder(.echo)
        let answer = try #require(await resolver(encrypted, network: RecordingForwarder(.fail), suspended: true).respond(to: Fixture.query("news.example")))
        #expect(answer[2] & 0x80 != 0)
        #expect(encrypted.queries.count == 1)
    }

    @Test func anUnreachableEncryptedResolverFallsBackToTheNetworkAndStillBlocks() async throws {
        let encrypted = RecordingForwarder(.fail)
        let network = RecordingForwarder(.echo)
        let blocked = Counter()
        let resolver = resolver(encrypted, network: network, blocked: blocked)
        let answer = try #require(await resolver.respond(to: Fixture.query("portal.example", id: 7)))
        #expect(Fixture.uint16(answer, at: 2) & 0x000F == 0, "answered by the network, not SERVFAIL")
        _ = await resolver.respond(to: Fixture.query("x.tracker.example"))
        #expect(blocked.count == 1)
        #expect(network.queries.count == 1, "blocked lookups never leave the phone, fallback or not")
    }

    @Test func afterAFailureLookupsSkipTheEncryptedResolverUntilOneTriesAgain() async throws {
        let encrypted = RecordingForwarder(.fail)
        let network = RecordingForwarder(.echo)
        let clock = TestClock()
        let resolver = resolver(encrypted, network: network, clock: clock)
        _ = await resolver.respond(to: Fixture.query("a.example"))
        _ = await resolver.respond(to: Fixture.query("b.example"))
        #expect(encrypted.queries.count == 1, "no second wait for a resolver that just failed")
        #expect(network.queries.count == 2)

        clock.advance(by: QueryResolver.upstreamRetryInterval + 1)
        _ = await resolver.respond(to: Fixture.query("c.example"))
        #expect(encrypted.queries.count == 2, "one lookup tries again once the wait is over")
        _ = await resolver.respond(to: Fixture.query("d.example"))
        #expect(encrypted.queries.count == 2)
        #expect(network.queries.count == 4)
    }

    @Test func theEncryptedResolverIsUsedAgainOnceItAnswers() async throws {
        let encrypted = RecordingForwarder(.fail)
        let network = RecordingForwarder(.echo)
        let clock = TestClock()
        let resolver = resolver(encrypted, network: network, clock: clock)
        _ = await resolver.respond(to: Fixture.query("a.example"))
        encrypted.outcome = .echo
        clock.advance(by: QueryResolver.upstreamRetryInterval + 1)
        _ = await resolver.respond(to: Fixture.query("b.example"))
        _ = await resolver.respond(to: Fixture.query("c.example"))
        #expect(encrypted.queries.count == 3)
        #expect(network.queries.count == 1)
    }

    @Test func withBothResolversDownTheAnswerIsSERVFAIL() async throws {
        let answer = try #require(await resolver(RecordingForwarder(.fail), network: RecordingForwarder(.fail)).respond(to: Fixture.query("news.example")))
        #expect(Fixture.uint16(answer, at: 2) & 0x000F == DNSResponseCode.serverFailure.rawValue)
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

    /// A resolver that never answers until told to.
    private final class StuckForwarder: DNSForwarder, @unchecked Sendable {
        private let gate = AsyncStream<Void>.makeStream()
        func forward(_ message: Data) async throws -> Data {
            for await _ in gate.stream { break }
            throw URLError(.timedOut)
        }
        func release() { gate.continuation.finish() }
    }

    @Test func aFloodOfLookupsGetsTryAgainInsteadOfPilingUp() async throws {
        let stuck = StuckForwarder()
        let resolver = QueryResolver(rules: .empty, forwarder: stuck, now: { Date() }, isFilteringSuspended: { false }, onBlocked: { _ in })
        let waiting = (0..<QueryResolver.maxInFlight).map { n in
            Task { await resolver.respond(to: Fixture.query("host\(n).example")) }
        }
        // Give them all time to reach the resolver.
        for _ in 0..<50 { await Task.yield() }
        try await Task.sleep(for: .milliseconds(100))
        let extra = try #require(await resolver.respond(to: Fixture.query("one-more.example")))
        #expect(extra[3] & 0x0F == 2, "past the limit: SERVFAIL at once, nothing forwarded")
        stuck.release()
        for task in waiting { _ = await task.value }
        // With the queue drained, lookups are taken again.
        let after = try #require(await resolver.respond(to: Fixture.query("later.example")))
        #expect(after[3] & 0x0F == 2)
    }
}
