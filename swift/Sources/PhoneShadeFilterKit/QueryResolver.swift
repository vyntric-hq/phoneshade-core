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

    public init(
        rules: FilterRules,
        forwarder: any DNSForwarder,
        isFilteringSuspended: @escaping @Sendable () -> Bool,
        onBlocked: @escaping @Sendable (BlockCategory) -> Void
    ) {
        self.rules = rules
        self.forwarder = forwarder
        self.isFilteringSuspended = isFilteringSuspended
        self.onBlocked = onBlocked
    }

    /// The answer to send back, or nil when the message is too short to answer at all.
    ///
    /// - Unparsable message with a header: FORMERR. It's never forwarded, so a name the
    ///   filter can't read can't slip past it.
    /// - Blocked: answered here (A → 0.0.0.0, AAAA → ::, others NXDOMAIN, TTL 60).
    /// - Otherwise: the resolver's answer as-is, or SERVFAIL when it can't be reached.
    public func respond(to message: Data) async -> Data? {
        let query: DNSQuery
        do {
            query = try DNSQuery.parse(message)
        } catch {
            return DNSResponse.formatError(forUnparsable: message)
        }

        if case .block(let category) = rules.verdict(for: query.normalizedName, filteringSuspended: isFilteringSuspended()) {
            onBlocked(category)
            return DNSResponse.blocked(for: query)
        }

        guard inFlight.enter(limit: Self.maxInFlight) else { return DNSResponse.answer(for: query, code: .serverFailure) }
        defer { inFlight.leave() }
        do {
            return try await forwarder.forward(message)
        } catch {
            return DNSResponse.answer(for: query, code: .serverFailure)
        }
    }
}
