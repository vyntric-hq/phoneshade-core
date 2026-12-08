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
        public static let blockedCount = "blockedCount"
        public static let blockedCountDay = "blockedCountDay"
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

    /// Counts one blocked lookup against today, starting over on a new day.
    public func recordBlocked(now: Date, calendar: Calendar) {
        let today = Self.dayStamp(for: now, calendar: calendar)
        counterLock.withLock { _ in
            let storedDay = defaults.string(forKey: Key.blockedCountDay)
            let current = storedDay == today ? defaults.integer(forKey: Key.blockedCount) : 0
            defaults.set(current + 1, forKey: Key.blockedCount)
            if storedDay != today { defaults.set(today, forKey: Key.blockedCountDay) }
        }
    }

    /// Lookups blocked today; zero when the stored count is from an earlier day.
    public func blockedToday(now: Date, calendar: Calendar) -> Int {
        guard defaults.string(forKey: Key.blockedCountDay) == Self.dayStamp(for: now, calendar: calendar) else {
            return 0
        }
        return defaults.integer(forKey: Key.blockedCount)
    }

    /// "2026-12-07" in the given calendar's time zone.
    static func dayStamp(for date: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
