import Foundation
import Synchronization

/// The local off switch: filtering steps aside on this phone when either is set.
///
/// - `offUntil`: the local Shades Up fallback, set to the same end time as the server pause.
/// - `offLocally`: rescue mode's "Turn off filtering on this phone", until turned back on.
public struct FilterOverride: Sendable, Equatable {
    public var offUntil: Date?
    public var offLocally: Bool

    public init(offUntil: Date? = nil, offLocally: Bool = false) {
        self.offUntil = offUntil
        self.offLocally = offLocally
    }

    public func suspendsFiltering(at now: Date) -> Bool {
        if offLocally { return true }
        if let offUntil, offUntil > now { return true }
        return false
    }
}

/// The few values the app and the filter extension share through the app group.
///
/// Holds counts and switches only. Queried names are never written here or anywhere else.
public final class SharedFilterState: Sendable {
    public static let appGroupID = "group.app.phoneshade.ios"

    public enum Key {
        public static let filterOffUntil = "filterOffUntil"
        public static let filterOffLocally = "filterOffLocally"
        /// `{"2026-12-08": {"ads": 812, …}, …}`: the last eight days, counts only.
        public static let blockedDays = "blockedDays"
        /// The same shape, for days older than a week, up to a year. Written about once a day.
        public static let blockedHistory = "blockedHistory"
        public static let confirmedFeatures = "confirmedFeatures"
    }

    // UserDefaults is thread-safe per call; the lock makes the counter's read-modify-write
    // atomic across the extension's concurrent flows. Only the extension writes the counter.
    nonisolated(unsafe) private let defaults: UserDefaults
    private let counterLock = Mutex(())

    public init(defaults: UserDefaults) {
        self.defaults = defaults
    }

    /// The app group's store, or nil when the group isn't provisioned (a signing problem).
    public static func appGroup() -> SharedFilterState? {
        UserDefaults(suiteName: appGroupID).map(SharedFilterState.init(defaults:))
    }

    public var override: FilterOverride {
        FilterOverride(
            offUntil: defaults.object(forKey: Key.filterOffUntil) as? Date,
            offLocally: defaults.bool(forKey: Key.filterOffLocally)
        )
    }

    public func setOffLocally(_ off: Bool) {
        defaults.set(off, forKey: Key.filterOffLocally)
    }

    /// The filter features the server last confirmed for this phone, written by the app.
    /// The extension uses them only when it can't read the managed configuration itself.
    public var confirmedFeatures: [String]? {
        defaults.stringArray(forKey: Key.confirmedFeatures)
    }

    public func setConfirmedFeatures(_ features: [String]?) {
        if let features {
            defaults.set(features.sorted(), forKey: Key.confirmedFeatures)
        } else {
            defaults.removeObject(forKey: Key.confirmedFeatures)
        }
    }

    /// Sets or clears the local Shades Up fallback.
    public func setOffUntil(_ date: Date?) {
        if let date {
            defaults.set(date, forKey: Key.filterOffUntil)
        } else {
            defaults.removeObject(forKey: Key.filterOffUntil)
        }
    }

    /// How many days of counts are kept: a year back, plus today.
    static let keptDays = 366
    /// How many of those stay in the store that every blocked lookup rewrites. Older days
    /// move to the history, which is written only when a day rolls out of this one.
    static let recentDays = 8

    /// Counts one blocked lookup of this kind against today. Days older than a year are dropped.
    public func recordBlocked(_ category: BlockCategory, now: Date, calendar: Calendar) {
        let today = Self.dayStamp(for: now, calendar: calendar)
        let stamp = { (back: Int) in Self.dayStamp(for: calendar.date(byAdding: .day, value: -back, to: now) ?? now, calendar: calendar) }
        let oldestRecent = stamp(Self.recentDays - 1)
        let oldestKept = stamp(Self.keptDays - 1)
        counterLock.withLock { _ in
            var recent = read(Key.blockedDays)
            recent[today, default: [:]][category.rawValue, default: 0] += 1
            let aged = recent.filter { $0.key < oldestRecent }
            if !aged.isEmpty {
                // Added, not replaced: if the clock was set back, a day can age out twice.
                var history = read(Key.blockedHistory).merging(aged) { kept, moved in
                    kept.merging(moved) { $0 + $1 }
                }
                history = history.filter { $0.key >= oldestKept }
                write(history, Key.blockedHistory)
                recent = recent.filter { $0.key >= oldestRecent }
            }
            write(recent, Key.blockedDays)
        }
    }

    /// Lookups blocked over the last `days` days, today included, by kind. Kinds with none
    /// are left out. Nothing older than a year is kept, so a longer stretch reads as a year.
    public func blocked(overLast days: Int, now: Date, calendar: Calendar) -> [BlockCategory: Int] {
        // Recent first: a day moving to the history is written there before it leaves the
        // recent store, so reading in this order never misses it.
        let recent = read(Key.blockedDays)
        let stored = read(Key.blockedHistory).merging(recent) { _, recent in recent }
        var totals: [BlockCategory: Int] = [:]
        for back in 0..<max(0, min(days, Self.keptDays)) {
            guard let date = calendar.date(byAdding: .day, value: -back, to: now),
                  let counts = stored[Self.dayStamp(for: date, calendar: calendar)] else { continue }
            for (key, value) in counts where value > 0 {
                if let category = BlockCategory(rawValue: key) { totals[category, default: 0] += value }
            }
        }
        return totals
    }

    /// Lookups blocked today, by kind.
    public func blockedToday(now: Date, calendar: Calendar) -> [BlockCategory: Int] {
        blocked(overLast: 1, now: now, calendar: calendar)
    }

    /// A damaged store reads as empty: counts are a nicety and never worth failing over.
    private func read(_ key: String) -> [String: [String: Int]] {
        guard let data = defaults.data(forKey: key) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: Int]].self, from: data)) ?? [:]
    }

    private func write(_ days: [String: [String: Int]], _ key: String) {
        if let data = try? JSONEncoder().encode(days) { defaults.set(data, forKey: key) }
    }

    static func dayStamp(for date: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
