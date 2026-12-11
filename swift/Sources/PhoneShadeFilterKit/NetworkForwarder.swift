import Foundation
import Network
import Synchronization

public enum NetworkDNSError: Error, Equatable, Sendable {
    /// The network hasn't handed out a resolver (or the phone isn't on one).
    case noServers
    case timedOut
    case unreachable
    /// Shorter than a DNS header, or answering a different query ID.
    case malformedAnswer
}

/// Asks the resolver of the network the phone is on, the way the phone would with no filter:
/// plain DNS over UDP, again over TCP when the answer didn't fit.
///
/// This is what lets a Wi-Fi with a sign-in page work. Such a network answers lookups itself
/// and lets nothing else out until you've signed in, so the encrypted resolver can't be
/// reached there. The addresses are read on every lookup, because they change with the network.
public struct NetworkForwarder: DNSForwarder {
    public static let defaultTimeout: TimeInterval = 3
    /// How many of the network's resolvers one lookup tries, in the order given.
    public static let maxServers = 2

    private let servers: @Sendable () -> [String]
    private let port: NWEndpoint.Port
    private let timeout: TimeInterval

    public init(
        port: UInt16 = 53,
        timeout: TimeInterval = NetworkForwarder.defaultTimeout,
        servers: @escaping @Sendable () -> [String]
    ) {
        self.servers = servers
        self.port = NWEndpoint.Port(rawValue: port) ?? 53
        self.timeout = timeout
    }

    public func forward(_ query: Data) async throws -> Data {
        let hosts = servers().prefix(Self.maxServers)
        guard !hosts.isEmpty else { throw NetworkDNSError.noServers }
        guard query.count >= DNSQuery.headerLength else { throw NetworkDNSError.malformedAnswer }

        var failure = NetworkDNSError.unreachable
        for host in hosts {
            do {
                let answer = try await exchange(query, with: host, over: .udp)
                guard Self.isTruncated(answer) else { return answer }
                return try await exchange(query, with: host, over: .tcp)
            } catch let error as NetworkDNSError {
                failure = error
            } catch {
                failure = .unreachable
            }
        }
        throw failure
    }

    /// The TC flag: the answer was cut to fit a datagram and should be asked for over TCP.
    static func isTruncated(_ answer: Data) -> Bool {
        answer[answer.startIndex + 2] & 0x02 != 0
    }

    private enum Transport { case udp, tcp }

    private func exchange(_ query: Data, with host: String, over transport: Transport) async throws -> Data {
        let payload: Data
        switch transport {
        case .udp:
            payload = query
        case .tcp:
            guard let framed = DNSStreamFramer.frame(query) else { throw NetworkDNSError.malformedAnswer }
            payload = framed
        }
        let connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: transport == .udp ? .udp : .tcp)
        let exchange = Exchange(connection: connection, framed: transport == .tcp)
        let answer = try await withTaskCancellationHandler {
            try await exchange.run(sending: payload, timeout: timeout)
        } onCancel: {
            exchange.finish(.failure(.timedOut))
        }
        guard answer.count >= DNSQuery.headerLength, answer.prefix(2).elementsEqual(query.prefix(2)) else {
            throw NetworkDNSError.malformedAnswer
        }
        return answer
    }
}

/// One question and its answer on one connection. Finishes exactly once (answer, failure or
/// time running out) and always closes the connection.
private final class Exchange: Sendable {
    private let connection: NWConnection
    private let framed: Bool
    private let queue = DispatchQueue(label: "app.phoneshade.filter.network-lookup")
    private let waiting = Mutex<CheckedContinuation<Data, any Error>?>(nil)
    private let outcome = Mutex<Result<Data, NetworkDNSError>?>(nil)

    init(connection: NWConnection, framed: Bool) {
        self.connection = connection
        self.framed = framed
    }

    func run(sending payload: Data, timeout: TimeInterval) async throws -> Data {
        try await withCheckedThrowingContinuation { continuation in
            waiting.withLock { $0 = continuation }
            // Finished before it began (the task was already cancelled): whoever takes the
            // continuation out resumes it, so it's resumed once either way.
            if let early = outcome.withLock({ $0 }) {
                takeContinuation()?.resume(with: early.mapError { $0 as any Error })
                return
            }
            connection.stateUpdateHandler = { [self] state in
                switch state {
                case .ready:
                    connection.send(content: payload, completion: .contentProcessed { [self] error in
                        if error != nil { finish(.failure(.unreachable)) }
                    })
                    if framed { receiveFramed(DNSStreamFramer()) } else { receiveDatagram() }
                case .failed, .waiting:
                    finish(.failure(.unreachable))
                default:
                    break
                }
            }
            queue.asyncAfter(deadline: .now() + timeout) { [self] in finish(.failure(.timedOut)) }
            connection.start(queue: queue)
        }
    }

    func finish(_ result: Result<Data, NetworkDNSError>) {
        let first = outcome.withLock { current in
            guard current == nil else { return false }
            current = result
            return true
        }
        guard first else { return }
        connection.cancel()
        takeContinuation()?.resume(with: result.mapError { $0 as any Error })
    }

    private func takeContinuation() -> CheckedContinuation<Data, any Error>? {
        waiting.withLock { waiting in
            defer { waiting = nil }
            return waiting
        }
    }

    private func receiveDatagram() {
        connection.receiveMessage { [self] data, _, _, error in
            if let data, !data.isEmpty {
                finish(.success(data))
            } else {
                finish(.failure(error == nil ? .malformedAnswer : .unreachable))
            }
        }
    }

    /// Reads until one whole length-prefixed message has arrived.
    private func receiveFramed(_ framer: DNSStreamFramer) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: DNSStreamFramer.maxMessageLength + 2) { [self] data, _, isComplete, error in
            var framer = framer
            if let data, let message = framer.append(data).first {
                finish(.success(message))
            } else if error != nil || isComplete {
                finish(.failure(.unreachable))
            } else {
                receiveFramed(framer)
            }
        }
    }
}
