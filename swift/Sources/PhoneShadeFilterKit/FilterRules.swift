import Foundation

/// What the filter does with one lookup.
public enum FilterVerdict: Sendable, Equatable {
    /// Blocked by a list of this kind.
    case block(BlockCategory)
    case forward

    public var isBlock: Bool {
        if case .block = self { return true }
        return false
    }
}

/// The loaded lists and the one rule that combines them: the allow list always wins, then
/// the first feature list that matches blocks (and names the kind), otherwise the lookup is
/// forwarded.
public struct FilterRules: Sendable {
    public let allow: Blocklist?
    public let block: [Blocklist]
    /// What each list in `block` counts as, index for index.
    public let categories: [BlockCategory]

    /// `categories` defaults to trackers for every list.
    public init(allow: Blocklist?, block: [Blocklist], categories: [BlockCategory]? = nil) {
        precondition(categories == nil || categories?.count == block.count, "one category per list")
        self.allow = allow
        self.block = block
        self.categories = categories ?? Array(repeating: .trackers, count: block.count)
    }

    public static let empty = FilterRules(allow: nil, block: [])

    /// Decides one lookup. `name` is lowercase ASCII without a trailing dot.
    ///
    /// When filtering is suspended on this phone (rescue mode or the local Shades Up
    /// fallback), everything is forwarded.
    public func verdict(for name: [UInt8], filteringSuspended: Bool) -> FilterVerdict {
        if filteringSuspended { return .forward }
        if let allow, allow.matches(name) { return .forward }
        for (index, list) in block.enumerated() where list.matches(name) { return .block(categories[index]) }
        return .forward
    }

    /// Loads the allow list and each feature's list from `directory`.
    ///
    /// A missing or damaged file is skipped and reported through `report`, never fatal: a
    /// filter with fewer lists still keeps the phone online. Reports name files, never lookups.
    public static func load(
        configuration: FilterConfiguration,
        from directory: URL,
        report: (String) -> Void
    ) -> FilterRules {
        load(configuration: configuration, from: [directory], report: report)
    }

    /// The same, looking in several folders in order: updated lists first, then the ones the
    /// app shipped with. Each file comes from the first folder that has a readable copy, so
    /// a damaged update costs one list its freshness, not its protection.
    public static func load(
        configuration: FilterConfiguration,
        from directories: [URL],
        report: (String) -> Void
    ) -> FilterRules {
        func open(_ fileName: String) -> Blocklist? {
            var found = false
            for directory in directories {
                let url = directory.appendingPathComponent(fileName, isDirectory: false)
                guard FileManager.default.fileExists(atPath: url.path) else { continue }
                found = true
                do {
                    return try Blocklist.load(contentsOf: url)
                } catch {
                    report("List \(fileName) couldn't be read (\(error)); \(directory == directories.last ? "skipped" : "trying the next copy").")
                }
            }
            if !found { report("List \(fileName) is missing; skipped.") }
            return nil
        }
        let allow = open(FilterConfiguration.allowListFileName)
        let loaded = configuration.blockLists.compactMap { list in open(list.fileName).map { ($0, list.category) } }
        return FilterRules(allow: allow, block: loaded.map(\.0), categories: loaded.map(\.1))
    }
}

extension FilterRules {
    /// The folder of list files shipped in this package's resources, if it was bundled.
    public static var bundledListsDirectory: URL? {
        Bundle.module.url(forResource: "lists", withExtension: nil)
    }

    /// When the shipped lists were built, from the manifest written beside them.
    public static let bundledListsBuiltAt: Date? = {
        struct Manifest: Decodable { var builtAt: String }
        guard let url = Bundle.module.url(forResource: "lists-manifest", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let manifest = try? JSONDecoder().decode(Manifest.self, from: data)
        else { return nil }
        return try? Date(manifest.builtAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }()
}
