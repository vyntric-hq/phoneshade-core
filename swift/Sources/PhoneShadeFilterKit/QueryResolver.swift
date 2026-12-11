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

    /// - Parameters:
    ///   - forwarder: the encrypted resolver, the only one asked while filtering is on.
    ///   - network: the resolver of the network the phone is on, when there is one. Asked
    ///     only while filtering is suspended, so the phone then behaves as if the filter
    ///     weren't there. A Wi-Fi that needs signing in to only lets its own resolver through.
    public init(
        rules: FilterRules,
        forwarder: any DNSForwarder,
        network: (any DNSForwarder)? = nil,
        isFilteringSuspended: @escaping @Sendable () -> Bool,
        onBlocked: @escaping @Sendable (BlockCategory) -> Void
    ) {
        self.rules = rules
        self.forwarder = forwarder
        self.network = network
        self.isFilteringSuspended = isFilteringSuspended
        self.onBlocked = onBlocked
    }

    /// The answer to send back, or nil when the message is too short to answer at all.
    ///
    /// - Unparsable message with a header: FORMERR. It's never forwarded, so a name the
    ///   filter can't read can't slip past it.
    /// - Blocked: answered here (A → 0.0.0.0, AAAA → ::, others NXDOMAIN, TTL 60).
    /// - Otherwise: the encrypted resolver's answer as-is, or SERVFAIL when it can't be
    ///   reached. Lookups never quietly go anywhere else while filtering is on.
    /// - Filtering suspended: nothing is blocked and the network's own resolver is asked,
    ///   exactly as if the filter weren't there. The encrypted resolver is asked only when
    ///   the network's can't answer, so the phone isn't left offline.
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

    /// The answer from the resolver this lookup should use.
    private func forward(_ message: Data, suspended: Bool) async -> Data? {
        if suspended, let network, let answer = try? await network.forward(message) { return answer }
        return try? await forwarder.forward(message)
    }
}
