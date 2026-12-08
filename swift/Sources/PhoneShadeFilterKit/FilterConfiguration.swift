import Foundation

/// A filtering feature the server can switch on, as named in the catalog's `filter.feature`.
public enum FilterFeature: String, CaseIterable, Sendable {
    case trackers
    case encryptedResolver = "encrypted-resolver"
    case malicious
    case cryptomining
    case ads
    case telemetry
    case resolverBypass = "resolver-bypass"
    case socialTrackers = "social-trackers"
    case scams

    /// The list file this feature loads, or nil when it needs none. `encrypted-resolver` has
    /// no list: every forwarded lookup already goes to the resolver over HTTPS.
    public var listFileName: String? {
        switch self {
        case .encryptedResolver: nil
        default: "\(rawValue).bin"
        }
    }
}

/// What the managed DNS proxy payload's `ProviderConfiguration` asks for:
/// `{ "Features": [String], "Resolver": "https://dns.quad9.net/dns-query" }`.
///
/// Parsing never fails: the filter must keep the phone online even with a damaged
/// configuration. Anything unusable falls back to a safe default and is listed in `issues`
/// for the log.
public struct FilterConfiguration: Sendable, Equatable {
    public static let defaultResolver = URL(string: "https://dns.quad9.net/dns-query")!
    public static let allowListFileName = "allow.bin"

    public let features: Set<FilterFeature>
    public let resolver: URL
    /// Human-readable notes about what was ignored. Contains no queried names.
    public let issues: [String]

    public init(features: Set<FilterFeature>, resolver: URL = defaultResolver, issues: [String] = []) {
        self.features = features
        self.resolver = resolver
        self.issues = issues
    }

    public init(providerConfiguration: [String: Any]?) {
        var issues: [String] = []
        var features = Set<FilterFeature>()

        switch providerConfiguration?["Features"] {
        case let names as [String]:
            for name in names {
                if let feature = FilterFeature(rawValue: name) {
                    features.insert(feature)
                } else {
                    issues.append("Ignored unknown feature \"\(name)\".")
                }
            }
        case nil:
            issues.append("No Features in the configuration; filtering nothing.")
        default:
            issues.append("Features isn't a list of strings; filtering nothing.")
        }

        var resolver = Self.defaultResolver
        if let text = providerConfiguration?["Resolver"] as? String {
            if let url = URL(string: text), url.scheme?.lowercased() == "https", url.host?.isEmpty == false {
                resolver = url
            } else {
                issues.append("Resolver isn't an HTTPS URL; using the default.")
            }
        } else {
            issues.append("No Resolver in the configuration; using the default.")
        }

        self.init(features: features, resolver: resolver, issues: issues)
    }

    /// The list files to load for these features, in a stable order. The allow list is
    /// always included, separately, by `FilterRules`.
    public var blockListFileNames: [String] {
        FilterFeature.allCases.filter(features.contains).compactMap(\.listFileName)
    }
}

extension FilterConfiguration {
    /// Where the running configuration came from, logged so a device test shows which path worked.
    public enum Source: String, Sendable {
        case managed, confirmedByApp, startOptions
    }

    /// Picks the configuration in order of trust: the managed payload installed by the
    /// server, then the features the app last saw the server confirm, then the start options.
    public static func resolve(
        managed: [String: Any]?,
        confirmedFeatures: [String]?,
        options: [String: Any]?
    ) -> (FilterConfiguration, Source) {
        if let managed, managed["Features"] != nil {
            return (FilterConfiguration(providerConfiguration: managed), .managed)
        }
        if let confirmedFeatures {
            var fallback: [String: Any] = ["Features": confirmedFeatures]
            if let resolver = managed?["Resolver"] ?? options?["Resolver"] { fallback["Resolver"] = resolver }
            return (FilterConfiguration(providerConfiguration: fallback), .confirmedByApp)
        }
        return (FilterConfiguration(providerConfiguration: options), .startOptions)
    }
}

