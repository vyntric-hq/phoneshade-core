import Foundation
import Testing
@testable import PhoneShadeCatalog

@Suite("The bundled catalog")
struct CatalogTests {
    let catalog = Catalog.bundled

    @Test func decodesTheShippedFile() throws {
        let loaded = try Catalog.loadBundled()
        #expect(loaded.schemaVersion == 1)
        #expect(loaded.contentHash.count == 64)
        #expect(!loaded.entries.isEmpty)
        #expect(!loaded.areas.isEmpty)
    }

    @Test func everyEntryBelongsToAKnownArea() {
        for entry in catalog.entries {
            #expect(catalog.area(id: entry.area) != nil, "\(entry.key)")
        }
    }

    @Test func looksUpByKey() throws {
        let entry = try #require(catalog.entry(forKey: "filter.trackers"))
        #expect(entry.enforcement == .filter(feature: "trackers"))
        #expect(catalog.entry(forKey: "no.such.key") == nil)
    }

    @Test func presetsNest() {
        let basic = Set(catalog.entries(in: .basic).map(\.key))
        let enhanced = Set(catalog.entries(in: .enhanced).map(\.key))
        let maximum = Set(catalog.entries(in: .maximum).map(\.key))
        #expect(!basic.isEmpty)
        #expect(basic.isSubset(of: enhanced))
        #expect(enhanced.isSubset(of: maximum))
    }

    @Test(arguments: Preset.allCases)
    func checklistIsTheManualStepsOfAPreset(preset: Preset) {
        let checklist = catalog.checklist(for: preset)
        #expect(!checklist.isEmpty)
        for entry in checklist {
            #expect(entry.presets.contains(preset))
            #expect(entry.manualStep != nil)
        }
        let expected = catalog.entries.filter { $0.presets.contains(preset) && $0.manualStep != nil }.map(\.key)
        #expect(checklist.map(\.key) == expected, "catalog order is kept")
    }

    @Test func rendersSettingsPaths() throws {
        let step = try #require(catalog.entry(forKey: "manual.analytics.improveSiri")?.manualStep)
        #expect(step.settingsPathText == "Settings › Privacy & Security › Analytics & Improvements › Improve Siri & Dictation")
        #expect(step.set == "Off")
        #expect(step.verify == .person)
    }

    @Test func decodesEveryEnforcementAndReversalKind() {
        let kinds = Set(catalog.entries.map { entry -> String in
            switch entry.enforcement {
            case .profile: "profile"
            case .filter: "filter"
            case .manual: "manual"
            }
        })
        #expect(kinds == ["profile", "filter", "manual"])
        #expect(catalog.entries.contains { if case .automatic = $0.reversal { true } else { false } })
        #expect(catalog.entries.contains { if case .manual = $0.reversal { true } else { false } })
    }

    @Test func roundTripsThroughJSON() throws {
        let encoded = try JSONEncoder().encode(catalog)
        #expect(try Catalog.decode(encoded) == catalog)
    }

    @Test func rejectsUnknownSchemaVersions() throws {
        var object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(catalog)) as? [String: Any])
        object["schemaVersion"] = 2
        let data = try JSONSerialization.data(withJSONObject: object)
        #expect(throws: DecodingError.self) { try Catalog.decode(data) }
    }
}
