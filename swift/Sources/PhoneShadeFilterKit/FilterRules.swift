import Foundation

/// What the filter does with one lookup.
public enum FilterVerdict: Sendable, Equatable {
    case block
    case forward
}

/// The loaded lists and the one rule that combines them: the allow list always wins, then
/// any feature list blocks, otherwise the lookup is forwarded.
public struct FilterRules: Sendable {
    public let allow: Blocklist?
    public let block: [Blocklist]

    public init(allow: Blocklist?, block: [Blocklist]) {
        self.allow = allow
        self.block = block
    }

    public static let empty = FilterRules(allow: nil, block: [])

    /// Decides one lookup. `name` is lowercase ASCII without a trailing dot.
    ///
    /// When filtering is suspended on this phone (rescue mode or the local Shades Up
    /// fallback), everything is forwarded.
    public func verdict(for name: [UInt8], filteringSuspended: Bool) -> FilterVerdict {
        if filteringSuspended { return .forward }
        if let allow, allow.matches(name) { return .forward }
        for list in block where list.matches(name) { return .block }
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
        func open(_ fileName: String) -> Blocklist? {
            let url = directory.appendingPathComponent(fileName, isDirectory: false)
            guard FileManager.default.fileExists(atPath: url.path) else {
                report("List \(fileName) is missing; skipped.")
                return nil
            }
            do {
                return try Blocklist.load(contentsOf: url)
            } catch {
                report("List \(fileName) couldn't be read (\(error)); skipped.")
                return nil
            }
        }
        let allow = open(FilterConfiguration.allowListFileName)
        let block = configuration.blockListFileNames.compactMap(open)
        return FilterRules(allow: allow, block: block)
    }
}

extension FilterRules {
    /// The folder of list files shipped in this package's resources, if it was bundled.
    public static var bundledListsDirectory: URL? {
        Bundle.module.url(forResource: "lists", withExtension: nil)
    }
}
