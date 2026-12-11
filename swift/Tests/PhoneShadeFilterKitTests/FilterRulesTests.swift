import Foundation
import Testing
@testable import PhoneShadeFilterKit

@Suite("Deciding a lookup")
struct FilterRulesTests {
    let rules: FilterRules

    init() throws {
        rules = FilterRules(
            allow: try Blocklist(data: Fixture.blocklist(["login.tracker.example", "keep.example"])),
            block: [
                try Blocklist(data: Fixture.blocklist(["tracker.example"])),
                try Blocklist(data: Fixture.blocklist(["ads.example", "keep.example"])),
            ]
        )
    }

    private func verdict(_ name: String, suspended: Bool = false) -> FilterVerdict {
        rules.verdict(for: Array(name.utf8), filteringSuspended: suspended)
    }

    @Test func blocksWhatAnyListBlocks() {
        #expect(verdict("cdn.tracker.example") .isBlock)
        #expect(verdict("ads.example") .isBlock)
    }

    @Test func forwardsWhatNoListBlocks() {
        #expect(verdict("news.example") == .forward)
    }

    @Test func allowListAlwaysWins() {
        #expect(verdict("login.tracker.example") == .forward)
        #expect(verdict("sso.login.tracker.example") == .forward)
        #expect(verdict("keep.example") == .forward)
        // The allow entry doesn't spill over to its parent.
        #expect(verdict("tracker.example") .isBlock)
    }

    @Test func suspendedFilteringForwardsEverything() {
        #expect(verdict("cdn.tracker.example", suspended: true) == .forward)
    }

    @Test func noListsForwardEverything() {
        #expect(FilterRules.empty.verdict(for: Array("tracker.example".utf8), filteringSuspended: false) == .forward)
    }

    @Test func loadsAllowAndFeatureListsAndSkipsMissingOnes() throws {
        let directory = try Fixture.temporaryDirectory()
        try Fixture.blocklist(["ok.tracker.example"]).write(to: directory.appendingPathComponent("allow.bin"))
        try Fixture.blocklist(["tracker.example"]).write(to: directory.appendingPathComponent("trackers.bin"))
        try Data("not a list".utf8).write(to: directory.appendingPathComponent("ads.bin"))

        var reports: [String] = []
        let loaded = FilterRules.load(
            configuration: FilterConfiguration(features: [.trackers, .ads, .scams, .encryptedResolver]),
            from: directory,
            report: { reports.append($0) }
        )

        #expect(loaded.allow != nil)
        #expect(loaded.block.count == 1)
        #expect(loaded.verdict(for: Array("x.tracker.example".utf8), filteringSuspended: false) .isBlock)
        #expect(loaded.verdict(for: Array("ok.tracker.example".utf8), filteringSuspended: false) == .forward)
        #expect(reports.contains { $0.contains("scams.bin is missing") })
        #expect(reports.contains { $0.contains("ads.bin couldn't be read") })
        #expect(reports.count == 2)
    }

    @Test func loadsWithoutAnAllowList() throws {
        let directory = try Fixture.temporaryDirectory()
        var reports: [String] = []
        let loaded = FilterRules.load(
            configuration: FilterConfiguration(features: []), from: directory, report: { reports.append($0) })
        #expect(loaded.allow == nil)
        #expect(loaded.block.isEmpty)
        #expect(reports == ["List allow.bin is missing; skipped."])
    }
}

@Suite("Reading the filter configuration")
struct FilterConfigurationTests {
    @Test func readsFeaturesAndResolver() {
        let config = FilterConfiguration(providerConfiguration: [
            "Features": ["trackers", "encrypted-resolver", "resolver-bypass", "social-trackers"],
            "Resolver": "https://dns.quad9.net/dns-query",
        ])
        #expect(config.features == [.trackers, .encryptedResolver, .resolverBypass, .socialTrackers])
        #expect(config.resolver == URL(string: "https://dns.quad9.net/dns-query"))
        #expect(config.issues.isEmpty)
        #expect(config.blockListFileNames == ["trackers.bin", "resolver-bypass.bin", "social-trackers.bin"])
    }

    @Test func mapsEveryFeatureToItsListFile() {
        let config = FilterConfiguration(features: Set(FilterFeature.allCases))
        #expect(config.blockListFileNames == [
            "trackers.bin", "malicious.bin", "cryptomining.bin", "ads.bin", "telemetry.bin",
            "resolver-bypass.bin", "social-trackers.bin", "scams.bin",
        ])
    }

    @Test func ignoresUnknownFeatures() {
        let config = FilterConfiguration(providerConfiguration: [
            "Features": ["trackers", "everything"], "Resolver": "https://dns.quad9.net/dns-query",
        ])
        #expect(config.features == [.trackers])
        #expect(config.issues == ["Ignored unknown feature \"everything\"."])
    }

    @Test func fallsBackWhenTheResolverIsntHTTPS() {
        for resolver in ["http://dns.example/dns-query", "dns.quad9.net", "https://", ""] {
            let config = FilterConfiguration(providerConfiguration: ["Features": [], "Resolver": resolver])
            #expect(config.resolver == FilterConfiguration.defaultResolver, "\(resolver)")
            #expect(config.issues.count == 1)
        }
    }

    @Test func missingOrDamagedConfigurationFiltersNothingButStaysOnline() {
        let missing = FilterConfiguration(providerConfiguration: nil)
        #expect(missing.features.isEmpty)
        #expect(missing.resolver == FilterConfiguration.defaultResolver)
        #expect(missing.issues.count == 2)

        let wrongType = FilterConfiguration(providerConfiguration: ["Features": "trackers", "Resolver": 5])
        #expect(wrongType.features.isEmpty)
        #expect(wrongType.resolver == FilterConfiguration.defaultResolver)
    }
}

@Suite("The local off switch")
struct LocalOffSwitchTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func filtersWhenNothingIsSet() {
        #expect(!FilterOverride().suspendsFiltering(at: now))
    }

    @Test func offLocallySuspendsUntilTurnedBackOn() {
        #expect(FilterOverride(offLocally: true).suspendsFiltering(at: now))
        #expect(FilterOverride(offUntil: now.addingTimeInterval(-60), offLocally: true).suspendsFiltering(at: now))
    }

    @Test func offUntilSuspendsOnlyBeforeItsTime() {
        #expect(FilterOverride(offUntil: now.addingTimeInterval(60)).suspendsFiltering(at: now))
        #expect(!FilterOverride(offUntil: now).suspendsFiltering(at: now))
        #expect(!FilterOverride(offUntil: now.addingTimeInterval(-1)).suspendsFiltering(at: now))
    }

    @Test func sharedStateRoundTripsThroughDefaults() throws {
        let suite = "psfk-test-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let state = SharedFilterState(defaults: defaults)

        #expect(state.override == FilterOverride())
        state.setOffLocally(true)
        state.setOffUntil(now)
        #expect(state.override == FilterOverride(offUntil: now, offLocally: true))
        state.setOffLocally(false)
        state.setOffUntil(nil)
        #expect(state.override == FilterOverride())
        #expect(defaults.object(forKey: SharedFilterState.Key.filterOffUntil) == nil)
    }

    @Test func countsByKindStartOverEachDayAndAddUpOverAnyStretchUpToAYear() throws {
        let suite = "psfk-test-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let state = SharedFilterState(defaults: defaults)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "America/New_York"))

        // 2027-01-15 08:00 UTC is 03:00 in New York.
        let morning = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(state.blockedToday(now: morning, calendar: calendar).isEmpty)
        state.recordBlocked(.ads, now: morning, calendar: calendar)
        state.recordBlocked(.ads, now: morning, calendar: calendar)
        state.recordBlocked(.scams, now: morning, calendar: calendar)
        #expect(state.blockedToday(now: morning, calendar: calendar) == [.ads: 2, .scams: 1])

        let nextDay = morning.addingTimeInterval(24 * 3600)
        #expect(state.blockedToday(now: nextDay, calendar: calendar).isEmpty)
        state.recordBlocked(.trackers, now: nextDay, calendar: calendar)
        #expect(state.blockedToday(now: nextDay, calendar: calendar) == [.trackers: 1])
        #expect(state.blocked(overLast: 7, now: nextDay, calendar: calendar) == [.ads: 2, .scams: 1, .trackers: 1])

        // Each stretch reaches back that many days from today, today included.
        let weekLater = morning.addingTimeInterval(7 * 24 * 3600)
        #expect(state.blocked(overLast: 7, now: weekLater, calendar: calendar) == [.trackers: 1])
        #expect(state.blocked(overLast: 30, now: weekLater, calendar: calendar) == [.ads: 2, .scams: 1, .trackers: 1])
        #expect(state.blocked(overLast: 0, now: weekLater, calendar: calendar).isEmpty)

        // A year is kept and no more: older days are dropped from storage.
        let yearLater = morning.addingTimeInterval(365 * 24 * 3600)
        state.recordBlocked(.ads, now: yearLater, calendar: calendar)
        #expect(state.blocked(overLast: 365, now: yearLater, calendar: calendar) == [.ads: 1, .trackers: 1])
        #expect(state.blocked(overLast: 5000, now: yearLater, calendar: calendar) == [.ads: 3, .scams: 1, .trackers: 1])
        let muchLater = morning.addingTimeInterval(800 * 24 * 3600)
        state.recordBlocked(.ads, now: muchLater, calendar: calendar)
        let stored = try #require(defaults.data(forKey: SharedFilterState.Key.blockedDays))
        let days = try JSONDecoder().decode([String: [String: Int]].self, from: stored)
        #expect(days.keys.sorted() == [SharedFilterState.dayStamp(for: muchLater, calendar: calendar)])
        let history = try #require(defaults.data(forKey: SharedFilterState.Key.blockedHistory))
        #expect(try JSONDecoder().decode([String: [String: Int]].self, from: history).isEmpty)
    }

    @Test func aDamagedStoreReadsAsEmpty() throws {
        let suite = "psfk-test-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(Data("not json".utf8), forKey: SharedFilterState.Key.blockedDays)
        let state = SharedFilterState(defaults: defaults)
        #expect(state.blockedToday(now: now, calendar: Calendar(identifier: .gregorian)).isEmpty)
        state.recordBlocked(.ads, now: now, calendar: Calendar(identifier: .gregorian))
        #expect(state.blockedToday(now: now, calendar: Calendar(identifier: .gregorian)) == [.ads: 1])
    }

    @Test func concurrentBlocksAreAllCounted() async throws {
        let suite = "psfk-test-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let state = SharedFilterState(defaults: defaults)
        let now = self.now
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<200 {
                group.addTask { state.recordBlocked(.trackers, now: now, calendar: Calendar(identifier: .gregorian)) }
            }
        }
        #expect(state.blockedToday(now: now, calendar: Calendar(identifier: .gregorian)) == [.trackers: 200])
    }

    @Test func eachListBlocksAsItsKind() throws {
        let rules = FilterRules(
            allow: nil,
            block: [try Blocklist(data: Fixture.blocklist(["ads.example"])), try Blocklist(data: Fixture.blocklist(["scam.example"]))],
            categories: [.ads, .scams]
        )
        #expect(rules.verdict(for: Array("x.ads.example".utf8), filteringSuspended: false) == .block(.ads))
        #expect(rules.verdict(for: Array("scam.example".utf8), filteringSuspended: false) == .block(.scams))
    }
}

@Suite("The lists shipped in this package")
struct BundledListsTests {
    /// Runs once the generated lists are present, so a format mismatch between the list
    /// generator and this reader fails here rather than on a phone.
    @Test(.enabled(if: FilterRules.bundledListsDirectory.map {
        FileManager.default.fileExists(atPath: $0.appendingPathComponent(FilterConfiguration.allowListFileName).path)
    } ?? false))
    func everyShippedListLoads() throws {
        let directory = try #require(FilterRules.bundledListsDirectory)
        var reports: [String] = []
        let rules = FilterRules.load(
            configuration: FilterConfiguration(features: Set(FilterFeature.allCases)),
            from: directory,
            report: { reports.append($0) }
        )
        #expect(reports.isEmpty, "\(reports)")
        #expect(rules.allow != nil)
        #expect(rules.block.count == FilterFeature.allCases.count - 1)
        for list in rules.block { #expect(list.count > 0) }
        #expect(Set(rules.categories) == Set(BlockCategory.allCases))
    }
}

@Suite struct ConfigurationSourceTests {
    @Test func managedWinsThenAppConfirmedThenOptions() {
        let managed: [String: Any] = ["Features": ["ads"]]
        #expect(FilterConfiguration.resolve(managed: managed, confirmedFeatures: ["trackers"], options: nil).1 == .managed)
        let (fromApp, source) = FilterConfiguration.resolve(managed: nil, confirmedFeatures: ["trackers", "scams"], options: nil)
        #expect(source == .confirmedByApp)
        #expect(fromApp.features == [.trackers, .scams])
        #expect(FilterConfiguration.resolve(managed: nil, confirmedFeatures: nil, options: nil).1 == .startOptions)
    }
}
