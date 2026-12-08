import Foundation
import Synchronization
import Testing
@testable import PhoneShadeFilterKit

/// Intercepts the HTTPS request at the URL loading boundary.
final class StubResolverProtocol: URLProtocol, @unchecked Sendable {
    struct Reply: Sendable {
        var status = 200
        var contentType: String? = "application/dns-message"
        var body: @Sendable (Data) -> Data = { $0 }
    }

    static let reply = Mutex(Reply())
    static let lastRequest = Mutex<(URLRequest, Data)?>(nil)

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let body = request.httpBody ?? request.httpBodyStream.map(Self.readAll) ?? Data()
        Self.lastRequest.withLock { $0 = (request, body) }
        let reply = Self.reply.withLock { $0 }
        var headers: [String: String] = [:]
        if let contentType = reply.contentType { headers["Content-Type"] = contentType }
        let response = HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply.body(body))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readAll(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let read = stream.read(&buffer, maxLength: buffer.count)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }
}

@Suite("Forwarding over HTTPS", .serialized)
struct DoHForwarderTests {
    let forwarder: DoHForwarder

    init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubResolverProtocol.self]
        forwarder = DoHForwarder(resolver: FilterConfiguration.defaultResolver, session: DoHForwarder.makeSession(configuration: configuration))
        StubResolverProtocol.reply.withLock { $0 = .init() }
    }

    @Test func postsTheRawQueryAsADNSMessage() async throws {
        let query = Fixture.query("news.example", id: 0x4242)
        let answer = try await forwarder.forward(query)
        #expect(answer == query)

        let (request, body) = try #require(StubResolverProtocol.lastRequest.withLock { $0 })
        #expect(request.httpMethod == "POST")
        #expect(request.url == FilterConfiguration.defaultResolver)
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/dns-message")
        #expect(request.value(forHTTPHeaderField: "Accept") == "application/dns-message")
        #expect(request.timeoutInterval == 5)
        #expect(body == query)
    }

    @Test func rejectsErrorStatuses() async {
        StubResolverProtocol.reply.withLock { $0.status = 503 }
        await #expect(throws: DoHError.badStatus(503)) { try await forwarder.forward(Fixture.query("a.example")) }
    }

    @Test func rejectsOtherContentTypes() async {
        StubResolverProtocol.reply.withLock { $0.contentType = "text/html" }
        await #expect(throws: DoHError.wrongContentType("text/html")) { try await forwarder.forward(Fixture.query("a.example")) }
    }

    @Test func rejectsAnswersToADifferentQuery() async {
        StubResolverProtocol.reply.withLock {
            $0.body = { query in var answer = query; answer[0] ^= 0xFF; return answer }
        }
        await #expect(throws: DoHError.malformedAnswer) { try await forwarder.forward(Fixture.query("a.example")) }
    }

    @Test func rejectsTruncatedAnswers() async {
        StubResolverProtocol.reply.withLock { $0.body = { $0.prefix(6) } }
        await #expect(throws: DoHError.malformedAnswer) { try await forwarder.forward(Fixture.query("a.example")) }
    }

    @Test func sharedSessionIsConfiguredForPrivacyAndSpeed() {
        let session = DoHForwarder.makeSession()
        #expect(session.configuration.timeoutIntervalForRequest == 5)
        #expect(session.configuration.urlCache == nil)
        #expect(session.configuration.httpCookieStorage == nil)
        #expect(session.configuration.waitsForConnectivity == false)
    }
}
