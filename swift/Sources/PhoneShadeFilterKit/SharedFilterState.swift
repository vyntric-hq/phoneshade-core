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

    /// How many days of counts are kept: a week back, plus today.
    static let keptDays = 8

    /// Counts one blocked lookup of this kind against today. Days older than a week are dropped.
    public func recordBlocked(_ category: BlockCategory, now: Date, calendar: Calendar) {
        let today = Self.dayStamp(for: now, calendar: calendar)
        let oldest = Self.dayStamp(for: calendar.date(byAdding: .day, value: -(Self.keptDays - 1), to: now) ?? now, calendar: calendar)
        counterLock.withLock { _ in
            var days = readDays()
            days[today, default: [:]][category.rawValue, default: 0] += 1
            days = days.filter { $0.key >= oldest }
            if let data = try? JSONEncoder().encode(days) {
                defaults.set(data, forKey: Key.blockedDays)
            }
        }
    }

    /// Lookups blocked today, by kind. Kinds with none are left out.
    public func blockedToday(now: Date, calendar: Calendar) -> [BlockCategory: Int] {
        let counts = readDays()[Self.dayStamp(for: now, calendar: calendar)] ?? [:]
        return Dictionary(uniqueKeysWithValues: counts.compactMap { key, value in
            BlockCategory(rawValue: key).map { ($0, value) }
        })
    }

    /// Lookups blocked over the last seven days, today included.
    public func blockedThisWeek(now: Date, calendar: Calendar) -> Int {
        let days = readDays()
        return (0..<7).reduce(0) { total, back in
            guard let date = calendar.date(byAdding: .day, value: -back, to: now) else { return total }
            return total + (days[Self.dayStamp(for: date, calendar: calendar)]?.values.reduce(0, +) ?? 0)
        }
    }

    /// A damaged store reads as empty: counts are a nicety and never worth failing over.
    private func readDays() -> [String: [String: Int]] {
        guard let data = defaults.data(forKey: Key.blockedDays) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: Int]].self, from: data)) ?? [:]
    }

    /// "2026-12-07" in the given calendar's time zone.
    static func dayStamp(for date: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
