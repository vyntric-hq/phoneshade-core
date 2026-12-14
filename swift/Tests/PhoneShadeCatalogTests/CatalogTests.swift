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

    @Test func writesAScreenReachedThroughSearchInWords() throws {
        let step = try #require(catalog.entry(forKey: "manual.siri.deleteHistory")?.manualStep)
        #expect(step.settingsPathText == "Settings › search for “Siri & Dictation History” › Delete Siri & Dictation History")
    }

    @Test func showsThePathEachIOSVersionHas() throws {
        let key = "manual.siri.suggestionNotifications"
        let older = try #require(catalog.forIOS(major: 26).entry(forKey: key))
        let newer = try #require(catalog.forIOS(major: 27).entry(forKey: key))
        #expect(older.manualStep?.settingsPath.first == "Apple Intelligence & Siri")
        #expect(newer.manualStep?.settingsPath.first == "Siri")
        // A version newer than any the catalog names reads the newest path.
        #expect(catalog.forIOS(major: 31).entry(forKey: key) == newer)
        // The way back moves with it.
        guard case .manual(let undoPath, _, _) = older.reversal else { Issue.record("expected a manual reversal"); return }
        #expect(undoPath == older.manualStep?.settingsPath)
        #expect(catalog.forIOS(major: 26).contentHash == catalog.contentHash)
    }

    @Test func readsCatalogsBuiltBeforePathsWerePerVersion() throws {
        var object = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(catalog)) as? [String: Any])
        let entries = try #require(object["entries"] as? [[String: Any]])
        object["entries"] = entries.map { entry -> [String: Any] in
            var entry = entry
            for part in ["enforcement", "reversal"] {
                guard var inner = entry[part] as? [String: Any] else { continue }
                inner["earlierSettingsPaths"] = nil
                entry[part] = inner
            }
            return entry
        }
        let old = try Catalog.decode(JSONSerialization.data(withJSONObject: object))
        // With no earlier paths to pick from, the newest path is all such a catalog knows.
        #expect(old.forIOS(major: 27) == catalog.forIOS(major: 27))
        #expect(old.forIOS(major: 26).entry(forKey: "manual.siri.suggestionNotifications")?.manualStep?.settingsPath.first == "Siri")
    }

    @Test func leavesOutASettingThePhonesIOSVersionDoesNotHave() {
        let older = catalog.forIOS(major: 26), newer = catalog.forIOS(major: 27)
        // Apple took this row away in iOS 27.
        #expect(older.entry(forKey: "manual.lockScreen.accessories") != nil)
        #expect(newer.entry(forKey: "manual.lockScreen.accessories") == nil)
        // And swapped the per-app Siri switch for a list of excluded apps.
        #expect(older.entry(forKey: "manual.siri.learnFromApps") != nil && older.entry(forKey: "manual.siri.excludedApps") == nil)
        #expect(newer.entry(forKey: "manual.siri.learnFromApps") == nil && newer.entry(forKey: "manual.siri.excludedApps") != nil)
        #expect(catalog.forIOS(major: 31).entry(forKey: "manual.siri.excludedApps") != nil)
        // A setting with no range is on every version.
        #expect(older.entry(forKey: "manual.analytics.improveSiri") != nil && newer.entry(forKey: "manual.analytics.improveSiri") != nil)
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
