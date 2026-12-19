import Foundation

/// Where the copy of the phone is kept.
public enum CopyPlace: String, Equatable, Sendable { case thisMac = "local", iCloud = "icloud" }

/// What the window is showing. One case per thing the person can be looking at.
public enum Screen: Equatable, Sendable {
    case starting
    case connect(ConnectIssue)
    case blocked(Blocker)
    /// What advanced protection is for, shown once before the plan.
    case welcome(CopyPlace)
    case plan(CopyPlace)
    case password(PasswordNeed)
    case working(Work, fraction: Double?)
    /// The two settings we can't read from here: the person says which are on.
    case askSettings
    case backUpToICloud
    /// `backupFolder` is where the backup sits on this Mac, when it is kept here.
    /// `backedUpAt` is when iCloud finished the backup the erase relies on, when it is kept there.
    case confirmErase(phoneName: String, copy: CopyPlace, backupFolder: String?, backedUpAt: Date? = nil)
    case signInOnPhone
    case restoreOnPhone(askPerson: Bool, phoneName: String = "", backedUpAt: Date? = nil)
    case problem(Problem)
    /// `backupFolder` is where the backup still sits on this Mac, when it was kept here.
    /// `switchBackOn` is what came off the phone for the setup; nil when the person was never asked.
    case done(Ending, backupFolder: String?, switchBackOn: SwitchBackOn? = nil)
    case stopped(Stop)

    /// `restarting`: the erase has been asked for, and the phone is off the cable or has not
    /// yet answered. There is nothing to unlock on a phone showing Hello.
    public enum ConnectIssue: Equatable, Sendable { case notConnected, locked, restarting, moreThanOne, differentPhone }

    public enum Blocker: Equatable, Sendable {
        case managedBySomeoneElse(String)
        case needsUpdate
        case notSetUp
        case lockdownModeOn
        /// `stolenDeviceProtection`: the person said it is on, and it has to come off first.
        case findMyOn(stolenDeviceProtection: Bool = false)
        case findMyCannotBeChecked
        case batteryLow
        case iCloudBackupOff
        case macStorageLow(gigabytes: Int)
    }

    public enum PasswordNeed: Equatable, Sendable {
        case choose
        case enter
        /// The person doesn’t remember it: what they can do instead.
        case forgotten
        /// `copySafe` is true once the phone has been erased.
        case wrong(copySafe: Bool)
    }

    /// `finishing` is the last look at the phone once everything is back.
    /// `restarting`: the backup is on the phone again and the phone is restarting to put it in place.
    public enum Work: String, Equatable, Sendable { case checking, copying, erasing, settingUp, puttingBack, restarting, finishing }

    public enum Problem: Equatable, Sendable {
        /// Nothing on the phone has changed.
        case nothingChanged
        case eraseDidNotStart
        /// The phone is erased; its copy is intact.
        case copyIsSafe(CopyPlace, during: Work? = nil)
    }

    /// What the person switched off for the setup and is reminded to switch back on.
    public struct SwitchBackOn: Equatable, Sendable {
        public var findMy = false
        public var stolenDeviceProtection = false
        public var lockdownMode = false

        public init(findMy: Bool = false, stolenDeviceProtection: Bool = false, lockdownMode: Bool = false) {
            self.findMy = findMy; self.stolenDeviceProtection = stolenDeviceProtection; self.lockdownMode = lockdownMode
        }
    }

    public enum Ending: Equatable, Sendable { case fullSetupOn, alreadyOn, didNotStay }

    public enum Stop: Equatable, Sendable { case commandMissing, alreadyRunning, failed(String) }
}

/// Turns the command's events into screens. It holds only what it needs to
/// word the next screen; every decision about the phone stays in the command.
public struct ScreenReducer: Equatable, Sendable {
    public private(set) var phone: SetupEvent.Phone?
    public private(set) var copy: CopyPlace = .thisMac
    /// True once the person has gone on from the welcome; it is not shown twice.
    public private(set) var welcomed = false
    /// True once the person has pressed Start in this window. Until then the window opens on
    /// what advanced protection is and how it goes, even when an earlier run was started and the
    /// command already has something to ask of the phone.
    public private(set) var started = false
    /// Where the backup on this Mac is, once there is one.
    public private(set) var backupFolder: String?
    /// When iCloud finished the backup the command has confirmed.
    public private(set) var cloudBackupAt: Date?
    /// What came off the phone for the setup, once the person has said.
    public private(set) var switchBackOn: Screen.SwitchBackOn?
    /// True once the command has got as far as the empty phone. From there the window only
    /// goes forward: there is nothing behind it to look back at.
    public private(set) var pastErase = false

    public init() {}

    /// The person has read what advanced protection is for and asked how it works.
    public mutating func leaveWelcome() -> Screen {
        welcomed = true
        return .plan(copy)
    }

    /// The person has read how it works and pressed Start.
    public mutating func start() { started = true }

    /// What the window opens on: what advanced protection is for, then how it works.
    private var opening: Screen { welcomed ? .plan(copy) : .welcome(copy) }

    /// The screen to show after `event`, or nil to leave the current one.
    public mutating func screen(after event: SetupEvent) -> Screen? {
        if let phone = event.phone { self.phone = phone }
        if let method = event.method, let place = CopyPlace(rawValue: method) { copy = place }
        if let backup = event.backup {
            backupFolder = backup.local?.dir
            cloudBackupAt = backup.cloudBackupDate
        }
        if let off = event.switchedOff {
            switchBackOn = .init(findMy: off.findMy ?? false, stolenDeviceProtection: off.stolenDeviceProtection ?? false,
                                 lockdownMode: off.lockdownMode ?? false)
        }
        if event.type == "finished" || event.pause?.phoneMayBeErased == true
            || ["supervise", "restore", "verify", "done"].contains(event.pause?.step ?? event.step ?? "") {
            pastErase = true
        }
        switch event.type {
        case "step_started", "progress":
            // An iCloud backup is made on the iPhone, by the person. Nothing is being copied
            // from here, so the window says what to tap and does not claim to be backing up.
            if event.step == "backup", copy == .iCloud { return .backUpToICloud }
            return event.step.flatMap(Self.work).map { .working($0, fraction: event.type == "progress" ? event.fraction : nil) }
        case "phone_restarting":
            pastErase = true
            return .working(.restarting, fraction: nil)
        case "paused":
            return event.pause.map(screen(for:))
        case "finished":
            let ending: Screen.Ending = switch event.outcome {
            case "supervised": .fullSetupOn
            case "already_supervised": .alreadyOn
            default: .didNotStay
            }
            return .done(ending, backupFolder: event.backup?.method == CopyPlace.thisMac.rawValue ? event.backup?.local?.dir : nil,
                         switchBackOn: switchBackOn)
        case "copies_removed":
            return nil
        case "error":
            return .stopped(event.busy == true ? .alreadyRunning : .failed(event.message ?? ""))
        default:
            return nil
        }
    }

    private static func work(for step: String) -> Screen.Work? {
        switch step {
        case "connect", "check": .checking
        case "verify": .finishing
        case "backup": .copying
        case "erase": .erasing
        case "supervise": .settingUp
        case "restore": .puttingBack
        default: nil
        }
    }

    private func screen(for pause: SetupEvent.Pause) -> Screen {
        // From "supervise" on, the phone is empty and its copy is what matters. It may be
        // empty sooner: the command says so from the moment it asks for the erase, and
        // from then on the window never says that nothing has changed.
        let erased = pause.phoneMayBeErased == true || ["supervise", "restore", "verify"].contains(pause.step)
        // What the person has to do to their phone waits until they have pressed Start here.
        if !started, ["ask_phone_settings", "lockdown_mode_on", "find_my_on", "find_my_unknown", "battery_low"].contains(pause.reason) { return opening }
        switch pause.reason {
        case "phone_not_connected": return .connect(pause.step == "erase" && erased ? .restarting : .notConnected)
        case "phone_not_trusted": return .connect(pause.step == "erase" && erased ? .restarting : .locked)
        case "more_than_one_phone": return .connect(.moreThanOne)
        case "wrong_phone": return .connect(.differentPhone)
        case "managed_by_someone_else": return .blocked(.managedBySomeoneElse(pause.detail ?? ""))
        case "ios_too_old": return .blocked(.needsUpdate)
        case "phone_not_set_up": return .blocked(.notSetUp)
        case "ask_phone_settings": return .askSettings
        case "lockdown_mode_on": return .blocked(.lockdownModeOn)
        case "find_my_on": return .blocked(.findMyOn(stolenDeviceProtection: switchBackOn?.stolenDeviceProtection ?? false))
        case "find_my_unknown": return .blocked(.findMyCannotBeChecked)
        case "battery_low": return .blocked(.batteryLow)
        case "icloud_backup_off": return .blocked(.iCloudBackupOff)
        case "computer_storage_low":
            let bytes = Double(pause.needBytes ?? 0)
            return .blocked(.macStorageLow(gigabytes: max(1, Int((bytes / 1_000_000_000).rounded(.up)))))
        case "ready_to_begin": return opening
        case "backup_not_protected": return .password(.choose)
        case "backup_password_needed": return .password(.enter)
        case "backup_password_wrong": return .password(.wrong(copySafe: erased))
        case "icloud_backup_stale": return .backUpToICloud
        case "confirm_erase": return .confirmErase(phoneName: phone?.name ?? "", copy: copy, backupFolder: copy == .thisMac ? backupFolder : nil,
                                                         backedUpAt: copy == .iCloud ? cloudBackupAt : nil)
        case "activation_locked": return .signInOnPhone
        case "restore_on_phone": return .restoreOnPhone(askPerson: pause.detail == "unknown", phoneName: phone?.name ?? "", backedUpAt: cloudBackupAt)
        case "erase_did_not_start": return .problem(.eraseDidNotStart)
        default:
            let work = Self.work(for: pause.step)
            return .problem(erased ? .copyIsSafe(copy, during: work) : .nothingChanged)
        }
    }
}
