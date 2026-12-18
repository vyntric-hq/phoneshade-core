import Foundation

// Swift mirror of the built catalog in `packages/catalog/src/schema.ts` (`Catalog`,
// `CatalogEntry`, `Enforcement`, `Reversal`). Field names match the JSON exactly so the two
// stay easy to compare in review.

/// One of the three levels a person picks. Presets nest: Basic ⊂ Enhanced ⊂ Maximum.
public enum Preset: String, Codable, Sendable, CaseIterable, Identifiable {
    case basic, enhanced, maximum

    public var id: String { rawValue }
}

/// What the person will notice once a setting is applied. Basic only ever contains `none`.
public enum Impact: String, Codable, Sendable {
    case none, low, noticeable
}

/// Who can confirm a manual step was done.
public enum Verification: String, Codable, Sendable {
    /// The management server reads it from the phone.
    case server
    /// The Phone Shade app reads it on the phone.
    case app
    /// Only the person's own answer is the record (`"self"` in the JSON).
    case person = "self"
}

/// An arbitrary JSON value, for the few catalog fields typed `unknown` in the schema.
public enum JSONValue: Codable, Sendable, Equatable {
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])
    case null

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }
}

/// A restriction value: Apple's restrictions are booleans except a few numeric keys.
public enum RestrictionValue: Codable, Sendable, Equatable {
    case bool(Bool)
    case number(Double)

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else {
            self = .number(try container.decode(Double.self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        }
    }
}

/// A key in Apple's Restrictions payload, enforced by the Phone Shade settings profile.
public struct ProfileEnforcement: Codable, Sendable, Equatable {
    public enum ValueType: String, Codable, Sendable { case boolean, integer, real }

    public let payloadType: String
    public let key: String
    public let value: RestrictionValue
    public let valueType: ValueType
    public let appleDefault: JSONValue?
    public let introduced: String
    public let deprecated: String?
}

/// Where a setting sat in Settings on iOS versions below `beforeIOS`, when Apple has since
/// moved or renamed it.
public struct EarlierSettingsPath: Codable, Sendable, Equatable {
    public let beforeIOS: Int
    public let settingsPath: [String]

    /// The path for a phone on `iosMajor`: the earlier one with the lowest `beforeIOS`
    /// still above that version, otherwise `newest`.
    static func path(in earlier: [EarlierSettingsPath], newest: [String], iosMajor: Int) -> [String] {
        earlier.filter { iosMajor < $0.beforeIOS }.min { $0.beforeIOS < $1.beforeIOS }?.settingsPath ?? newest
    }
}

/// The iOS major versions that have a setting, when Apple added or removed it: `from` up
/// to, but not including, `before`.
public struct IOSRange: Codable, Sendable, Equatable {
    public let from: Int?
    public let before: Int?

    func contains(_ major: Int) -> Bool {
        (from.map { major >= $0 } ?? true) && (before.map { major < $0 } ?? true)
    }
}

/// A step only a person can do in Settings, walked through by the checklist.
public struct ManualStep: Codable, Sendable, Equatable {
    /// Screens or rows tapped under the Settings app, in the words iOS shows. As decoded
    /// this is the newest iOS; `Catalog.forIOS(major:)` swaps in the phone's own.
    public let settingsPath: [String]
    public let earlierSettingsPaths: [EarlierSettingsPath]
    /// Nil when every iOS version has this setting.
    public let ios: IOSRange?
    /// The state to set, in the words iOS shows.
    public let set: String
    /// The last instruction, when the step ends in something to do ("Confirm the delete.")
    /// rather than a value to pick.
    public let finish: String?
    public let verify: Verification
    public let readsFrom: String?
    /// Set on the few steps the app puts in front of the person as finishing touches; the
    /// rank orders them (1 first). Nil for everything in the optional "go further" list.
    public let touch: Int?

    /// "Settings › Privacy & Security › Analytics & Improvements".
    public var settingsPathText: String {
        (["Settings"] + settingsPath.map { Self.words(for: $0) }).joined(separator: " › ")
    }

    /// How the catalog writes a screen that is reached through Settings' own search.
    public static let searchStep = "Search: "

    /// One step of a path in words: "Search: Wi-Fi" reads "search for “Wi-Fi”".
    public static func words(for step: String) -> String {
        step.hasPrefix(searchStep) ? "search for “\(step.dropFirst(searchStep.count))”" : step
    }

    private enum CodingKeys: String, CodingKey {
        case settingsPath, earlierSettingsPaths, ios, set, finish, verify, readsFrom, touch
    }

    init(
        settingsPath: [String], earlierSettingsPaths: [EarlierSettingsPath], ios: IOSRange?, set: String,
        finish: String?, verify: Verification, readsFrom: String?, touch: Int?
    ) {
        self.finish = finish
        self.settingsPath = settingsPath
        self.earlierSettingsPaths = earlierSettingsPaths
        self.ios = ios
        self.set = set
        self.verify = verify
        self.readsFrom = readsFrom
        self.touch = touch
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            settingsPath: try container.decode([String].self, forKey: .settingsPath),
            // Absent in catalogs built before paths were kept per iOS version.
            earlierSettingsPaths: try container.decodeIfPresent([EarlierSettingsPath].self, forKey: .earlierSettingsPaths) ?? [],
            ios: try container.decodeIfPresent(IOSRange.self, forKey: .ios),
            set: try container.decode(String.self, forKey: .set),
            finish: try container.decodeIfPresent(String.self, forKey: .finish),
            verify: try container.decode(Verification.self, forKey: .verify),
            readsFrom: try container.decodeIfPresent(String.self, forKey: .readsFrom),
            touch: try container.decodeIfPresent(Int.self, forKey: .touch)
        )
    }

    func forIOS(major: Int) -> ManualStep {
        ManualStep(
            settingsPath: EarlierSettingsPath.path(in: earlierSettingsPaths, newest: settingsPath, iosMajor: major),
            earlierSettingsPaths: [], ios: ios, set: set, finish: finish, verify: verify, readsFrom: readsFrom, touch: touch)
    }
}

/// How an entry is put in place on the phone.
public enum Enforcement: Codable, Sendable, Equatable {
    case profile(ProfileEnforcement)
    case filter(feature: String)
    case manual(ManualStep)

    private enum CodingKeys: String, CodingKey { case kind, feature }
    private enum Kind: String, Codable { case profile, filter, manual }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(Kind.self, forKey: .kind) {
        case .profile: self = .profile(try ProfileEnforcement(from: decoder))
        case .filter: self = .filter(feature: try container.decode(String.self, forKey: .feature))
        case .manual: self = .manual(try ManualStep(from: decoder))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .profile(let profile):
            try container.encode(Kind.profile, forKey: .kind)
            try profile.encode(to: encoder)
        case .filter(let feature):
            try container.encode(Kind.filter, forKey: .kind)
            try container.encode(feature, forKey: .feature)
        case .manual(let step):
            try container.encode(Kind.manual, forKey: .kind)
            try step.encode(to: encoder)
        }
    }
}

/// How an entry is undone.
public enum Reversal: Codable, Sendable, Equatable {
    case automatic(how: String)
    case manual(settingsPath: [String], earlierSettingsPaths: [EarlierSettingsPath] = [], set: String)

    private enum CodingKeys: String, CodingKey { case kind, how, settingsPath, earlierSettingsPaths, set }
    private enum Kind: String, Codable { case automatic, manual }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(Kind.self, forKey: .kind) {
        case .automatic:
            self = .automatic(how: try container.decode(String.self, forKey: .how))
        case .manual:
            self = .manual(
                settingsPath: try container.decode([String].self, forKey: .settingsPath),
                earlierSettingsPaths: try container.decodeIfPresent([EarlierSettingsPath].self, forKey: .earlierSettingsPaths) ?? [],
                set: try container.decode(String.self, forKey: .set)
            )
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .automatic(let how):
            try container.encode(Kind.automatic, forKey: .kind)
            try container.encode(how, forKey: .how)
        case .manual(let settingsPath, let earlier, let set):
            try container.encode(Kind.manual, forKey: .kind)
            try container.encode(settingsPath, forKey: .settingsPath)
            try container.encode(earlier, forKey: .earlierSettingsPaths)
            try container.encode(set, forKey: .set)
        }
    }

    func forIOS(major: Int) -> Reversal {
        guard case .manual(let newest, let earlier, let set) = self else { return self }
        return .manual(settingsPath: EarlierSettingsPath.path(in: earlier, newest: newest, iosMajor: major), set: set)
    }
}

public struct CatalogEntry: Codable, Sendable, Equatable, Identifiable {
    public let key: String
    public let area: String
    public let name: String
    /// One plain sentence for the person.
    public let explanation: String
    /// Why someone would want it: what happens without the setting. Absent in catalogs from
    /// before it was added.
    public let why: String?
    public let presets: [Preset]
    public let impact: Impact
    public let customizable: Bool
    public let appleProtection: Bool
    /// Can't be fully undone; the app asks for confirmation first.
    public let irreversible: Bool
    public let quickControl: String?
    public let needsSupervision: Bool
    public let enforcement: Enforcement
    public let reversal: Reversal

    public var id: String { key }

    /// The manual step, when this entry is a checklist item.
    public var manualStep: ManualStep? {
        if case .manual(let step) = enforcement { return step }
        return nil
    }

    /// Nil when a phone on this iOS version doesn't have the setting at all.
    func forIOS(major: Int) -> CatalogEntry? {
        guard case .manual(let step) = enforcement else { return self }
        guard step.ios?.contains(major) ?? true else { return nil }
        return CatalogEntry(
            key: key, area: area, name: name, explanation: explanation, why: why, presets: presets, impact: impact,
            customizable: customizable, appleProtection: appleProtection, irreversible: irreversible,
            quickControl: quickControl, needsSupervision: needsSupervision,
            enforcement: .manual(step.forIOS(major: major)), reversal: reversal.forIOS(major: major))
    }
}

public struct CatalogArea: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
}

public struct CatalogExclusion: Codable, Sendable, Equatable {
    public let key: String
    public let reason: String
    public let forbidden: Bool
}

public struct AppleSchemaSource: Codable, Sendable, Equatable {
    public let source: String
    public let commit: String
}
