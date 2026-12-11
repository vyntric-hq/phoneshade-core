import Foundation
import Synchronization

/// Answers one DNS message: parse it, decide, then either answer as blocked or forward it.
///
/// This is the whole filter apart from moving bytes in and out of the system's flows, which
/// the extension does. The clock and the shared switches reach it only through the injected
/// closures, so it's deterministic under test.
public struct QueryResolver: Sendable {
    private let rules: FilterRules
    private let forwarder: any DNSForwarder
    private let network: (any DNSForwarder)?
    private let now: @Sendable () -> Date
    private let upstream = UpstreamHealth()
    private let isFilteringSuspended: @Sendable () -> Bool
    private let onBlocked: @Sendable (BlockCategory) -> Void
    private let inFlight = InFlight()

    /// How many lookups may be waiting on the resolver at once. One app flooding lookups
    /// then gets "try again" for the excess instead of using up the filter's small memory
    /// allowance and taking every app's lookups down with it.
    public static let maxInFlight = 256

    /// A count shared by every copy of one resolver.
    private final class InFlight: Sendable {
        private let count = Mutex(0)
        func enter(limit: Int) -> Bool {
            count.withLock { n in
                guard n < limit else { return false }
                n += 1
                return true
            }
        }
        func leave() { count.withLock { $0 -= 1 } }
    }

    /// How long lookups go straight to the network's own resolver after the encrypted one
    /// couldn't be reached. One lookup then tries the encrypted one again.
    public static let upstreamRetryInterval: TimeInterval = 30

    /// Whether the encrypted resolver was unreachable a moment ago, shared by every copy of
    /// one resolver. Without it, every lookup on a sign-in Wi-Fi would wait out a full
    /// timeout before falling back.
    private final class UpstreamHealth: Sendable {
        private let downUntil = Mutex<Date?>(nil)

        /// True while lookups should skip the encrypted resolver. When the wait is over it
        /// answers false once, for the lookup that tries again, and pushes the wait out so
        /// the others keep falling back until that one reports.
        func shouldSkip(at now: Date, retryAfter interval: TimeInterval) -> Bool {
            downUntil.withLock { until in
                guard let current = until else { return false }
                if current > now { return true }
                until = now.addingTimeInterval(interval)
                return false
            }
        }
        func failed(at now: Date, retryAfter interval: TimeInterval) {
            downUntil.withLock { $0 = now.addingTimeInterval(interval) }
        }
        func answered() { downUntil.withLock { $0 = nil } }
    }

    /// - Parameters:
    ///   - forwarder: the encrypted resolver, used whenever it can be reached.
    ///   - network: the resolver of the network the phone is on, when there is one. Used
    ///     while filtering is suspended, and for lookups the encrypted resolver can't take.
    ///     Without it a Wi-Fi that needs signing in to can't be joined: it only lets its
    ///     own resolver through until then.
    public init(
        rules: FilterRules,
        forwarder: any DNSForwarder,
        network: (any DNSForwarder)? = nil,
        now: @escaping @Sendable () -> Date,
        isFilteringSuspended: @escaping @Sendable () -> Bool,
        onBlocked: @escaping @Sendable (BlockCategory) -> Void
    ) {
        self.rules = rules
        self.forwarder = forwarder
        self.network = network
        self.now = now
        self.isFilteringSuspended = isFilteringSuspended
        self.onBlocked = onBlocked
    }

    /// The answer to send back, or nil when the message is too short to answer at all.
    ///
    /// - Unparsable message with a header: FORMERR. It's never forwarded, so a name the
    ///   filter can't read can't slip past it.
    /// - Blocked: answered here (A → 0.0.0.0, AAAA → ::, others NXDOMAIN, TTL 60).
    /// - Otherwise: the encrypted resolver's answer as-is. When it can't be reached, the
    ///   network's own resolver is asked instead, so blocking carries on and the phone stays
    ///   online. SERVFAIL when neither answers.
    /// - Filtering suspended: nothing is blocked and the network's own resolver is asked
    ///   first, exactly as if the filter weren't there.
    public func respond(to message: Data) async -> Data? {
        let query: DNSQuery
        do {
            query = try DNSQuery.parse(message)
        } catch {
            return DNSResponse.formatError(forUnparsable: message)
        }

        let suspended = isFilteringSuspended()
        if case .block(let category) = rules.verdict(for: query.normalizedName, filteringSuspended: suspended) {
            onBlocked(category)
            return DNSResponse.blocked(for: query)
        }

        guard inFlight.enter(limit: Self.maxInFlight) else { return DNSResponse.answer(for: query, code: .serverFailure) }
        defer { inFlight.leave() }
        return await forward(message, suspended: suspended) ?? DNSResponse.answer(for: query, code: .serverFailure)
    }

    /// The first answer from the resolvers in the order this lookup should try them.
    private func forward(_ message: Data, suspended: Bool) async -> Data? {
        guard let network else { return try? await forwarder.forward(message) }
        if suspended {
            if let answer = try? await network.forward(message) { return answer }
            return try? await forwarder.forward(message)
        }
        if upstream.shouldSkip(at: now(), retryAfter: Self.upstreamRetryInterval) {
            if let answer = try? await network.forward(message) { return answer }
        }
        do {
            let answer = try await forwarder.forward(message)
            upstream.answered()
            return answer
        } catch {
            upstream.failed(at: now(), retryAfter: Self.upstreamRetryInterval)
            return try? await network.forward(message)
        }
    }
}
