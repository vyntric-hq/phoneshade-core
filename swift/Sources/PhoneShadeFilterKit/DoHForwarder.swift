import Foundation

/// Sends a raw DNS query upstream and returns the raw answer.
public protocol DNSForwarder: Sendable {
    func forward(_ query: Data) async throws -> Data
}

public enum DoHError: Error, Equatable, Sendable {
    case badStatus(Int)
    case wrongContentType(String?)
    /// Shorter than a DNS header, or answering a different query ID.
    case malformedAnswer
    case transport(URLError.Code)
}

/// DNS over HTTPS (RFC 8484): POST the query as `application/dns-message` and return the
/// answer bytes as-is. One shared session, five-second timeout, no cache, no cookies.
public struct DoHForwarder: DNSForwarder {
    public static let mediaType = "application/dns-message"
    public static let timeout: TimeInterval = 5

    public let resolver: URL
    private let session: URLSession

    public init(resolver: URL, session: URLSession) {
        self.resolver = resolver
        self.session = session
    }

    /// The session to share across every flow: ephemeral (nothing written to disk), no
    /// caching or cookies, and it fails fast rather than waiting for a network to appear.
    public static func makeSession(configuration: URLSessionConfiguration = .ephemeral) -> URLSession {
        configuration.timeoutIntervalForRequest = timeout
        configuration.timeoutIntervalForResource = timeout
        configuration.waitsForConnectivity = false
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        return URLSession(configuration: configuration)
    }

    public func forward(_ query: Data) async throws -> Data {
        var request = URLRequest(url: resolver, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: Self.timeout)
        request.httpMethod = "POST"
        request.setValue(Self.mediaType, forHTTPHeaderField: "Content-Type")
        request.setValue(Self.mediaType, forHTTPHeaderField: "Accept")
        request.httpBody = query

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError {
            throw DoHError.transport(error.code)
        }

        guard let http = response as? HTTPURLResponse else { throw DoHError.badStatus(-1) }
        guard http.statusCode == 200 else { throw DoHError.badStatus(http.statusCode) }
        let contentType = http.value(forHTTPHeaderField: "Content-Type")
        guard contentType?.lowercased().hasPrefix(Self.mediaType) == true else {
            throw DoHError.wrongContentType(contentType)
        }
        guard data.count >= DNSQuery.headerLength, query.count >= 2,
              data.prefix(2).elementsEqual(query.prefix(2))
        else { throw DoHError.malformedAnswer }
        return data
    }
}
