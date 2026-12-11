import Foundation
import Network
import Synchronization
import Testing
@testable import PhoneShadeFilterKit

final class Seen: Sendable {
    private let values = Mutex<[String]>([])
    var all: [String] { values.withLock { $0 } }
    func add(_ value: String) { values.withLock { $0.append(value) } }
}

/// A resolver on this Mac's loopback address, standing in for a Wi-Fi's own.
final class LoopbackResolver: Sendable {
    enum Behaviour: Sendable { case answer, truncateOverUDP, silent }

    let port: UInt16
    private let udp: NWListener
    private let tcp: NWListener
    private let queue = DispatchQueue(label: "loopback-resolver")
    private let seen = Seen()

    /// Which transports were asked, in order.
    var transports: [String] { seen.all }

    init(_ behaviour: Behaviour) async throws {
        let udp = try NWListener(using: .udp, on: .any)
        self.udp = udp
        let seen = self.seen
        let queue = self.queue
        udp.newConnectionHandler = { connection in
            connection.start(queue: queue)
            connection.receiveMessage { data, _, _, _ in
                guard let data else { return }
                seen.add("udp")
                guard behaviour != .silent else { return }
                var answer = data
                answer[2] |= 0x80
                if behaviour == .truncateOverUDP { answer[2] |= 0x02 }
                connection.send(content: answer, completion: .idempotent)
            }
        }
        let ready = AsyncStream<Void>.makeStream()
        udp.stateUpdateHandler = { if case .ready = $0 { ready.continuation.finish() } }
        udp.start(queue: queue)
        for await _ in ready.stream {}
        port = try #require(udp.port).rawValue

        let tcp = try NWListener(using: .tcp, on: try #require(NWEndpoint.Port(rawValue: port)))
        self.tcp = tcp
        tcp.newConnectionHandler = { connection in
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 2, maximumLength: 65_537) { data, _, _, _ in
                var framer = DNSStreamFramer()
                guard let data, var answer = framer.append(data).first else { return }
                seen.add("tcp")
                answer[2] |= 0x80
                // Padding a datagram couldn't have carried.
                answer.append(Data(repeating: 0, count: 2_000))
                connection.send(content: DNSStreamFramer.frame(answer), completion: .idempotent)
            }
        }
        let tcpReady = AsyncStream<Void>.makeStream()
        tcp.stateUpdateHandler = { if case .ready = $0 { tcpReady.continuation.finish() } }
        tcp.start(queue: queue)
        for await _ in tcpReady.stream {}
    }

    deinit {
        udp.cancel()
        tcp.cancel()
    }
}

@Suite("Asking the network's own resolver")
struct NetworkForwarderTests {
    @Test func aLookupIsAnsweredByTheNetworksResolver() async throws {
        let server = try await LoopbackResolver(.answer)
        let forwarder = NetworkForwarder(port: server.port) { ["127.0.0.1"] }
        let query = Fixture.query("portal.example", id: 41)
        let answer = try await forwarder.forward(query)
        #expect(Fixture.uint16(answer, at: 0) == 41)
        #expect(answer[2] & 0x80 != 0)
        #expect(server.transports == ["udp"])
    }

    @Test func anAnswerThatDidNotFitIsAskedForAgainOverTCP() async throws {
        let server = try await LoopbackResolver(.truncateOverUDP)
        let forwarder = NetworkForwarder(port: server.port) { ["127.0.0.1"] }
        let query = Fixture.query("big.example")
        let answer = try await forwarder.forward(query)
        #expect(server.transports == ["udp", "tcp"])
        #expect(answer.count == query.count + 2_000)
        #expect(answer[2] & 0x02 == 0)
    }

    @Test func withNoResolverFromTheNetworkItFailsAtOnce() async throws {
        let forwarder = NetworkForwarder { [] }
        await #expect(throws: NetworkDNSError.noServers) {
            try await forwarder.forward(Fixture.query("news.example"))
        }
    }

    @Test func aResolverThatNeverAnswersTimesOut() async throws {
        let server = try await LoopbackResolver(.silent)
        let forwarder = NetworkForwarder(port: server.port, timeout: 0.3) { ["127.0.0.1"] }
        let started = Date()
        await #expect(throws: NetworkDNSError.timedOut) {
            try await forwarder.forward(Fixture.query("news.example"))
        }
        #expect(Date().timeIntervalSince(started) < 2)
    }

    @Test func theSecondResolverIsTriedWhenTheFirstDoesNotAnswer() async throws {
        let server = try await LoopbackResolver(.answer)
        // 192.0.2.1 is an address reserved for examples: nothing answers there.
        let forwarder = NetworkForwarder(port: server.port, timeout: 0.3) { ["192.0.2.1", "127.0.0.1"] }
        let answer = try await forwarder.forward(Fixture.query("news.example", id: 3))
        #expect(Fixture.uint16(answer, at: 0) == 3)
    }

    @Test func cancellingTheLookupStopsItPromptly() async throws {
        let server = try await LoopbackResolver(.silent)
        let forwarder = NetworkForwarder(port: server.port, timeout: 30) { ["127.0.0.1"] }
        let task = Task { try await forwarder.forward(Fixture.query("news.example")) }
        try await Task.sleep(for: .milliseconds(100))
        task.cancel()
        let started = Date()
        _ = await task.result
        #expect(Date().timeIntervalSince(started) < 2)
    }
}
