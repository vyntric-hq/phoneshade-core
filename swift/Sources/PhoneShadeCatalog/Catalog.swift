import Foundation

/// The built catalog: every setting Phone Shade can change, in plain words.
///
/// Read-only after decoding. Lookups by key are O(1); by preset they keep catalog order,
/// which is the order the areas and entries are written in, so screens list things the same
/// way the website and server do.
public struct Catalog: Sendable, Equatable {
    public let schemaVersion: Int
    /// sha256 of the sources; identifies the catalog version without a clock.
    public let contentHash: String
    public let appleSchema: AppleSchemaSource
    public let areas: [CatalogArea]
    public let entries: [CatalogEntry]
    public let exclusions: [CatalogExclusion]

    private let indexByKey: [String: Int]

    public init(
        schemaVersion: Int,
        contentHash: String,
        appleSchema: AppleSchemaSource,
        areas: [CatalogArea],
        entries: [CatalogEntry],
        exclusions: [CatalogExclusion]
    ) {
        self.schemaVersion = schemaVersion
        self.contentHash = contentHash
        self.appleSchema = appleSchema
        self.areas = areas
        self.entries = entries
        self.exclusions = exclusions
        // First occurrence wins; the catalog build already rejects duplicate keys.
        var index: [String: Int] = [:]
        for (position, entry) in entries.enumerated() where index[entry.key] == nil {
            index[entry.key] = position
        }
        self.indexByKey = index
    }

    public func entry(forKey key: String) -> CatalogEntry? {
        indexByKey[key].map { entries[$0] }
    }

    /// Every entry a preset includes, in catalog order.
    public func entries(in preset: Preset) -> [CatalogEntry] {
        entries.filter { $0.presets.contains(preset) }
    }

    /// The guided steps a person does by hand for a preset, in catalog order.
    public func checklist(for preset: Preset) -> [CatalogEntry] {
        entries.filter { $0.presets.contains(preset) && $0.manualStep != nil }
    }

    /// The few manual steps put in front of the person for a preset, most important first.
    public func finishingTouches(for preset: Preset) -> [CatalogEntry] {
        checklist(for: preset)
            .compactMap { entry in entry.manualStep?.touch.map { (entry, $0) } }
            .sorted { $0.1 < $1.1 }
            .map(\.0)
    }

    /// The catalog as a phone on this iOS major version should read it: every Settings path
    /// is the one that version shows, and a setting that version doesn't have is left out.
    /// Everything else, the content hash included, is the same.
    public func forIOS(major: Int) -> Catalog {
        Catalog(
            schemaVersion: schemaVersion, contentHash: contentHash, appleSchema: appleSchema, areas: areas,
            entries: entries.compactMap { $0.forIOS(major: major) }, exclusions: exclusions)
    }

    public func area(id: String) -> CatalogArea? {
        areas.first { $0.id == id }
    }
}

extension Catalog: Codable {
    private enum CodingKeys: String, CodingKey {
        case schemaVersion, contentHash, appleSchema, areas, entries, exclusions
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let schemaVersion = try container.decode(Int.self, forKey: .schemaVersion)
        guard schemaVersion == 1 else {
            throw DecodingError.dataCorruptedError(
                forKey: .schemaVersion, in: container,
                debugDescription: "Unsupported catalog schemaVersion \(schemaVersion)")
        }
        self.init(
            schemaVersion: schemaVersion,
            contentHash: try container.decode(String.self, forKey: .contentHash),
            appleSchema: try container.decode(AppleSchemaSource.self, forKey: .appleSchema),
            areas: try container.decode([CatalogArea].self, forKey: .areas),
            entries: try container.decode([CatalogEntry].self, forKey: .entries),
            exclusions: try container.decode([CatalogExclusion].self, forKey: .exclusions)
        )
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(schemaVersion, forKey: .schemaVersion)
        try container.encode(contentHash, forKey: .contentHash)
        try container.encode(appleSchema, forKey: .appleSchema)
        try container.encode(areas, forKey: .areas)
        try container.encode(entries, forKey: .entries)
        try container.encode(exclusions, forKey: .exclusions)
    }
}

extension Catalog {
    public enum LoadError: Error, Equatable {
        case resourceMissing
    }

    /// Decodes a catalog from its JSON bytes.
    public static func decode(_ data: Data) throws -> Catalog {
        try JSONDecoder().decode(Catalog.self, from: data)
    }

    /// Loads the `catalog.json` shipped inside this package.
    public static func loadBundled() throws -> Catalog {
        guard let url = Bundle.module.url(forResource: "catalog", withExtension: "json") else {
            throw LoadError.resourceMissing
        }
        return try decode(Data(contentsOf: url))
    }

    /// The catalog shipped with this build. A catalog that fails to decode is a build defect
    /// (the package tests decode it), so this traps rather than limping on with no catalog.
    public static let bundled: Catalog = {
        do {
            return try loadBundled()
        } catch {
            preconditionFailure("Bundled catalog.json failed to load: \(error)")
        }
    }()
}
