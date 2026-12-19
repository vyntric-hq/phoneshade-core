import Foundation

/// A button’s meaning. The model turns it into a run of the command.
public enum Action: Equatable, Sendable {
    case showPlan
    case start
    case tryAgain
    case findMyIsOff
    /// The person says Phone Shade on the iPhone has taken them through getting ready.
    case iPhoneIsReady
    case lockdownModeIsOff
    case keepCopyOnThisMac
    case useICloud
    case submitPassword
    /// The person doesn’t remember the backup password their iPhone already has.
    case forgotPassword
    /// Back from that to typing it.
    case enterPassword
    /// One screen back, or forward again, among those already passed. Nothing is undone.
    case back
    case forward
    case erase
    case homeScreenIsBack
    case removeCopy
    case quit
}

/// The four parts of setting up advanced protection, in order. The window shows which one the person is in.
public enum Stage: Int, CaseIterable, Equatable, Sendable {
    case backUp, protect, restore, finish

    public var label: String {
        switch self {
        case .backUp: "Back up"
        case .protect: "Protect"
        case .restore: "Restore"
        case .finish: "Finish"
        }
    }
}

/// Everything a screen says and offers, in the brand voice: second person,
/// present tense, short, calm, and written the way a person would say it. The
/// person never reads the words profile or supervised, and nothing here is
/// written to alarm. Mobile device management is named once, on the screen
/// where the person agrees to it, because that is what they are agreeing to.
///
/// Paragraphs, steps and notes may mark the exact words to look for on the
/// iPhone with `**…**`; the window sets those in a heavier weight.
public struct Content: Equatable, Sendable {
    public struct Button: Equatable, Sendable {
        public var label: String
        public var action: Action
    }

    public struct Cautions: Equatable, Sendable {
        public var heading: String
        public var items: [String]
    }

    public struct Reveal: Equatable, Sendable {
        public var label: String
        public var folder: String
    }

    public enum Progress: Equatable, Sendable { case none, waiting, fraction(Double) }
    public enum Field: Equatable, Sendable { case none, newPassword, password }

    /// Said wherever the person is left waiting before the erase, so they know the way out.
    static let stopAnyTime = "Nothing has been erased. If you stop, open **Advanced protection › Get this iPhone ready** in Phone Shade on your iPhone. Tap **Cancel setup** to switch your settings back on."

    /// Shown under the two fields while a new password and its repeat differ.
    public static let passwordsDiffer = "Those two don’t match yet."

    public var title: String
    public var paragraphs: [String] = []
    /// What the person gets, each a line with a tick: for the welcome.
    public var points: [String] = []
    /// Numbered steps: the plan, and what is left to do at the end.
    public var steps: [String] = []
    /// What the person has to accept before going on: set apart and at full size, above
    /// the box they tick.
    public var cautions: Cautions?
    /// A folder on this Mac the person can ask to see, offered beside the buttons.
    public var reveal: Reveal?
    /// Good to know, but not what the screen is about: set smaller, below a rule.
    public var notes: [String] = []
    /// Which part of the setup this screen belongs to; nil before it starts and at a stop.
    public var stage: Stage?
    public var primary: Button?
    public var secondary: Button?
    public var field: Field = .none
    /// When set, the primary button stays off until the person ticks this.
    public var agreement: String?
    public var progress: Progress = .none
    /// What the waiting ring is waiting for, said beside it.
    public var waitingFor: String?
    /// What is going on while the ring turns and there is no bar yet, shown beside it one
    /// line at a time, over and over.
    public var doing: [String] = []
    /// How far down the shade in the picture sits, 0 (up) to 1 (down).
    public var shade: Double = 0.15

    /// A path the way Finder’s Go to Folder takes it, with the home folder as `~`.
    static func shortPath(_ path: String) -> String { (path as NSString).abbreviatingWithTildeInPath }

    /// What is left to do on the iPhone once advanced protection is on, in the order it has to
    /// be done: Face ID before Stolen Device Protection, and Lockdown Mode last, because an
    /// iPhone in Lockdown Mode can't finish enrolling. `off` is nil for a setup begun before
    /// we asked what was switched off; that one gets the general reminders.
    /// Phone Shade on the iPhone knows what was switched off there and opens each setting,
    /// so nothing is listed here to be remembered. A run begun with an earlier version
    /// ticked its settings on this Mac instead; the iPhone has no record of those, so they
    /// are still named here.
    static func leftToDo(_ off: Screen.SwitchBackOn?) -> [String] {
        let tickedOnThisMac = off?.stolenDeviceProtection == true || off?.lockdownMode == true
        var steps = [
            "Open **Phone Shade** to finish.",
            tickedOnThisMac
                ? "Switch **Find My** back on when Phone Shade asks you to."
                : "Switch back on what you switched off for the setup, **Find My** first. Phone Shade takes you to each setting.",
            "Add your Wallet cards and Face ID again.",
        ]
        if off?.stolenDeviceProtection == true {
            steps.append("Switch Stolen Device Protection back on, in **Settings › Face ID & Passcode**.")
        }
        if off?.lockdownMode == true {
            steps.append("Once Phone Shade says it’s finished, switch Lockdown Mode back on, in **Settings › Privacy & Security**.")
        }
        return steps
    }

    /// The same reminders in one line, for the ending where advanced protection didn't stay on.
    static func stillOff(_ off: Screen.SwitchBackOn?) -> String {
        guard let off else {
            return "Find My is off for now. Add your Wallet cards and Face ID again. Switch Find My back on in **Settings › your name › Find My**. Once Face ID is set up, switch Stolen Device Protection back on if you use it."
        }
        var line = "Add your Wallet cards and Face ID again."
        if off.findMy { line += " Switch Find My back on in **Settings › your name › Find My**." }
        if off.stolenDeviceProtection {
            line += " Once Face ID is set up, switch Stolen Device Protection back on in **Settings › Face ID & Passcode**."
        } else if off.findMy {
            line += " If you switched Stolen Device Protection off, switch it back on once Face ID is set up."
        }
        if off.lockdownMode { line += " Switch Lockdown Mode back on too, in **Settings › Privacy & Security**." }
        // Switched off in Phone Shade on the iPhone, which kept the list. It only asks for
        // them back by itself once advanced protection is on, so here the person asks it.
        if !off.stolenDeviceProtection && !off.lockdownMode {
            line += " For anything else you switched off, open **Advanced protection** in Phone Shade on your iPhone, tap **Get this iPhone ready**, then **Cancel setup**. It takes you to each setting."
        }
        return line
    }

    /// `passed` is true for a screen the person has gone back to: its answer was given
    /// already, so its button only goes on again.
    public init(for screen: Screen, passed: Bool) {
        self.init(for: screen)
        guard passed, primary?.action == .start else { return }
        // Where the backup goes is settled from where the setup is, not from a page behind it.
        primary?.label = "Continue"
        secondary = nil
    }

    public init(for screen: Screen) {
        switch screen {
        case .starting:
            title = "Looking for your iPhone"
            progress = .waiting

        case .connect(let issue):
            progress = .waiting
            switch issue {
            case .notConnected:
                title = "Plug in your iPhone"
                paragraphs = ["Connect it to this Mac with its cable, then unlock it. We’ll take it from there."]
            case .locked:
                title = "Unlock your iPhone"
                paragraphs = ["If it asks whether to trust this computer, tap **Trust** and type your passcode."]
            case .restarting:
                title = "Waiting for your iPhone"
                paragraphs = ["It’s restarting. Keep it plugged in and leave it on its Hello screen. If it asks whether to trust this computer, tap **Trust**."]
                stage = .protect
                shade = 0.5
            case .moreThanOne:
                title = "One iPhone at a time"
                paragraphs = ["Unplug the one you’re not setting up. We’ll work on the iPhone that stays connected."]
            case .differentPhone:
                title = "This isn’t the iPhone you started with"
                paragraphs = ["Setup is partway through on another iPhone. Plug that one back in to pick up where you left off."]
            }

        case .blocked(let blocker):
            primary = Button(label: "Check again", action: .tryAgain)
            switch blocker {
            case .managedBySomeoneElse(let name):
                title = name.isEmpty ? "Someone else manages this iPhone" : "\(name) manages this iPhone"
                paragraphs = ["So Phone Shade leaves it exactly as it is. Advanced protection is for an iPhone nobody else manages."]
                primary = Button(label: "Quit", action: .quit)
            case .needsUpdate:
                title = "Your iPhone needs an update first"
                paragraphs = ["Advanced protection needs iOS 27 or later. On your iPhone, go to **Settings › General › Software Update**, then come back when it’s finished."]
            case .notSetUp:
                title = "Finish setting up your iPhone first"
                paragraphs = ["Advanced protection is for an iPhone you’re already using. Get to your Home Screen, then come back."]
            case .lockdownModeOn:
                title = "Switch off Lockdown Mode for now"
                paragraphs = [
                    "Apple doesn’t let an iPhone in Lockdown Mode be set up for mobile device management. On your iPhone, go to **Settings › Privacy & Security › Lockdown Mode** and tap **Turn Off Lockdown Mode**. Your iPhone restarts.",
                    "Unlock it, then come back. Leave Lockdown Mode off until Phone Shade on your iPhone says it’s finished. We’ll remind you to switch it back on.",
                ]
                primary = Button(label: "It’s off", action: .lockdownModeIsOff)
            case .findMyOn(let stolenDeviceProtection):
                title = "Switch off Find My for now"
                if stolenDeviceProtection {
                    paragraphs = ["An iPhone can’t be erased while Find My is on, and Find My won’t switch off while Stolen Device Protection is on. So, on your iPhone:"]
                    steps = [
                        "Go to **Settings › Face ID & Passcode › Stolen Device Protection** and switch it off. Your iPhone may show **Security Delay** and make you wait an hour first.",
                        "Go to **Settings › your name › Find My › Find My iPhone** and switch it off.",
                    ]
                    notes = ["Waiting out the hour? Come back when it’s up. We’ll remember where you were, and remind you to switch both back on at the end.", "Can’t open **Face ID & Passcode** or your name in Settings? Screen Time has them locked. In **Settings › Screen Time › Content & Privacy Restrictions**, allow changes to the passcode and to accounts. Set them back when setup has finished."]
                } else {
                    paragraphs = ["Find My needs to be off for the erase. Open **Get this iPhone ready** in Phone Shade or follow these steps."]
                    steps = [
                        "Open **Settings › your name › Find My › Find My iPhone**.",
                        "Switch off **Find My iPhone**. Enter your Apple Account password on your iPhone.",
                        "If the switch is locked, turn off **Stolen Device Protection** in **Settings › Face ID & Passcode** first. A **Security Delay** can take an hour."
                    ]
                    notes = ["Can’t open **Face ID & Passcode** or your name in Settings? Screen Time has them locked. In **Settings › Screen Time › Content & Privacy Restrictions**, allow changes to the passcode and to accounts. Set them back when setup has finished."]
                }
            case .findMyCannotBeChecked:
                title = "Is Find My switched off?"
                paragraphs = ["We can’t tell from here. On your iPhone, look in **Settings › your name › Find My › Find My iPhone** and switch it off if it’s on.", "If it won’t switch off, switch off **Settings › Face ID & Passcode › Stolen Device Protection** first. Your iPhone may start a one-hour **Security Delay** for that."]
                notes = ["Can’t open **Face ID & Passcode** or your name in Settings? Screen Time has them locked. In **Settings › Screen Time › Content & Privacy Restrictions**, allow changes to the passcode and to accounts. Set them back when setup has finished."]
                primary = Button(label: "It’s off", action: .findMyIsOff)
            case .batteryLow:
                title = "Your iPhone needs a bit more charge"
                paragraphs = ["Leave it plugged in. Setup starts by itself once the battery reaches 20%."]
                progress = .waiting
            case .iCloudBackupOff:
                title = "iCloud Backup is off on this iPhone"
                paragraphs = ["On your iPhone, go to **Settings › your name › iCloud › iCloud Backup** and switch on **Back Up This iPhone**. Then check again."]
                secondary = Button(label: "Keep the backup on this Mac instead", action: .keepCopyOnThisMac)
            case .macStorageLow(let gigabytes):
                title = "This Mac is short on space"
                paragraphs = ["A backup of your iPhone needs about \(gigabytes) GB more space on this Mac. Free some up, then check again."]
            }

        case .welcome:
            title = "Advanced protection for your iPhone"
            paragraphs = ["Choose which features can use your passwords and share your screen. Your level sets the starting point."]
            points = [
                "**Enhanced and Maximum** require Face ID before filling passwords and turn off remote control during FaceTime calls.",
                "**Maximum** also turns off password sharing and iPhone Mirroring.",
                "**Your choice.** Switch off individual Apple Intelligence features, such as Mail summaries.",
            ]
            cautions = Cautions(heading: "Before you decide", items: [
                "You need **Pro or a free trial**. Basic adds no extra settings by default.",
                "We back up your iPhone, erase it with your permission and restore your backup. You’ll be without your phone for part of setup.",
            ])
            notes = ["Before you start, [preview your settings](https://phoneshade.app/advanced-protection)"]
            primary = Button(label: "Review setup", action: .showPlan)
            secondary = Button(label: "Not now", action: .quit)

        case .plan(let copy):
            title = copy == .thisMac ? "Back up on this Mac" : "Back up to iCloud"
            paragraphs = [copy == .thisMac
                ? "Have your Apple Account password ready. A local restore usually takes 10 to 30 minutes, plus backup and restart time."
                : "Have your Apple Account password ready. You’ll need iCloud storage and Wi-Fi. Restore time depends on your connection."]
            steps = [
                copy == .thisMac
                    ? "**Back up.** We save a password-protected backup on this Mac."
                    : "**Back up.** Start an iCloud backup on your iPhone. We confirm when it finishes.",
                "**Erase.** With your permission, we erase your iPhone to prepare it for mobile device management (MDM).",
                copy == .thisMac
                    ? "**Restore.** We restore your backup from this Mac."
                    : "**Restore.** On your iPhone, choose your iCloud backup.",
                "**Finish.** Open Phone Shade on your iPhone to enable your settings.",
            ]
            cautions = Cautions(heading: "Keep your iPhone connected by cable", items: [
                "**Find My, Stolen Device Protection and Lockdown Mode** need to be off during setup. A Security Delay can add an hour.",
                "Afterwards, set up **Face ID** and add your **Wallet** cards again. Some banking apps ask you to sign in again.",
            ])
            if copy == .iCloud { secondary = Button(label: "Keep the backup on this Mac instead", action: .keepCopyOnThisMac) }
            primary = Button(label: "Check my iPhone", action: .start)

        case .askSettings:
            title = "Get your iPhone ready first"
            paragraphs = ["Lockdown Mode, Stolen Device Protection and Find My have to be off while we set up your iPhone. Phone Shade on your iPhone takes you to each one, and reminds you to switch them back on afterwards."]
            steps = [
                "Open **Phone Shade** on your iPhone and tap the person button at the top.",
                "Tap **Advanced protection**, then **Get this iPhone ready**.",
                "Follow it until it says **Ready for your Mac**, then come back here.",
            ]
            primary = Button(label: "Check my iPhone", action: .iPhoneIsReady)

        case .password(let need):
            primary = Button(label: "Continue", action: .submitPassword)
            switch need {
            case .choose:
                title = "Pick a password for the backup"
                paragraphs = ["This password protects your saved logins and Health data in the backup. Save it somewhere you can use while your iPhone is unavailable. You’ll need it to restore the backup."]
                notes = ["Your iPhone asks for its passcode to allow this."]
                field = .newPassword
                stage = .backUp
            case .enter:
                title = "Your iPhone already has a backup password"
                paragraphs = [
                    "You chose it the first time this iPhone was backed up to a computer, here or in Finder. Your iPhone uses that one password for every backup, so we need it to make this one.",
                    "It isn’t your passcode or your Apple Account password, and it never leaves this Mac.",
                ]
                field = .password
                secondary = Button(label: "Forgot your backup password?", action: .forgotPassword)
                stage = .backUp
            case .forgotten:
                title = "Back up to iCloud instead"
                paragraphs = [
                    "That’s common, and it’s fine. Without the password we can’t keep the backup on this Mac, so your iPhone backs up to iCloud and restores from there.",
                    "Nothing starts until you tap **Back Up Now** on your iPhone. The next screen shows you where.",
                ]
                notes = ["Your iCloud storage needs room for the backup."]
                primary = Button(label: "Use iCloud", action: .useICloud)
                secondary = Button(label: "Type the password", action: .enterPassword)
                stage = .backUp
            case .wrong(let copySafe):
                title = "That password didn’t open the backup"
                paragraphs = [copySafe ? "Use the backup password to continue restoring from this Mac." : "Try your backup password again or choose iCloud. Nothing has been erased."]
                field = .password
                if !copySafe { secondary = Button(label: "Forgot your backup password?", action: .forgotPassword) }
                stage = copySafe ? .restore : .backUp
            }

        case .working(let work, let fraction):
            progress = fraction.map { .fraction($0) } ?? .waiting
            switch work {
            case .checking:
                title = "Checking your iPhone"
                doing = ["Reading your iPhone’s settings", "Checking Find My", "Checking the battery", "Making sure there’s room for a backup"]
            case .copying:
                title = "Backing up your iPhone"
                paragraphs = ["Keep it plugged in and your Mac open. You can use your Mac for other things while this runs."]
                notes = [Self.stopAnyTime]
                doing = ["Asking your iPhone to start the backup", "Your iPhone is getting its files ready", "Checking what’s changed since the last backup", "This part can take a few minutes", "The progress bar appears when the backup starts"]
                stage = .backUp
                secondary = Button(label: "Stop setup", action: .quit)
                shade = 0.3
            case .erasing:
                title = "Resetting your iPhone"
                paragraphs = ["Your backup is safe. Your iPhone restarts on its own. Keep it plugged in and your Mac open."]
                waitingFor = "When your iPhone says Hello, leave it there."
                stage = .protect
                shade = 0.5
            case .settingUp:
                title = "Preparing your iPhone"
                paragraphs = ["This part is quick. Keep it plugged in."]
                doing = ["Activating your iPhone", "Linking it to mobile device management", "Keep your iPhone connected"]
                stage = .protect
                shade = 0.65
            case .puttingBack:
                title = "Restoring your iPhone"
                paragraphs = [
                    "Most restores take 10 to 30 minutes. Keep it plugged in and your Mac open.",
                    "For the first few minutes there’s no bar here. Your iPhone says **Restore in Progress** the whole time, and that’s how you know it’s working.",
                ]
                doing = ["Your iPhone is getting ready", "It says Restore in Progress on its screen", "No bar yet. That’s normal for a few minutes", "The progress bar appears once files start moving"]
                stage = .restore
                shade = 0.8
            case .restarting:
                title = "Your iPhone is restarting"
                paragraphs = [
                    "Your iPhone shows the Apple logo and a progress bar while it finishes.",
                    "That takes around 10 minutes. Keep it plugged in and your Mac open, and leave its setup screens alone until we say so.",
                ]
                doing = ["Your iPhone shows the Apple logo and a bar", "It’s finishing the restore", "We’ll carry on when it’s back", "Nothing for you to do yet"]
                stage = .restore
                shade = 0.85
            case .finishing:
                title = "Checking everything is in place"
                paragraphs = ["Keep it plugged in a moment longer, and leave its setup screens alone."]
                doing = ["Checking your iPhone’s settings", "Checking that setup finished", "Nearly there"]
                stage = .finish
                shade = 0.9
            }

        case .backUpToICloud:
            title = "Start an iCloud backup on your iPhone"
            paragraphs = ["We can’t start this one from here. On your iPhone:"]
            steps = [
                "Open **Settings** and tap your name.",
                "Tap **iCloud**, then **iCloud Backup**.",
                "Tap **Back Up Now**.",
            ]
            waitingFor = "We’ll carry on when the backup is done."
            notes = [Self.stopAnyTime]
            progress = .waiting
            secondary = Button(label: "Keep the backup on this Mac instead", action: .keepCopyOnThisMac)
            stage = .backUp
            shade = 0.3

        case .confirmErase(let phoneName, let copy, let backupFolder, let backedUpAt):
            title = "Erase and restore your iPhone?"
            // Named in the words and not the title, so a long name never costs the screen a line.
            let phone = phoneName.isEmpty ? "your iPhone" : "**\(phoneName)**"
            paragraphs = [
                copy == .thisMac
                    ? "**Backup on this Mac** · \(phone)\nWe verified that your password opens the backup. We’ll update it before the erase."
                    // The time is said, so a backup the person didn't just start is no surprise.
                    : backedUpAt.map { "\(phoneName.isEmpty ? "Your iPhone" : phone) finished an iCloud backup at **\($0.formatted(date: .omitted, time: .shortened))**. We checked with your iPhone a moment ago." }
                        ?? "The iCloud backup of \(phone) is less than an hour old. We confirmed it a moment ago.",
                "We erase your iPhone to prepare it for mobile device management (MDM). You choose the settings in Phone Shade.",
                copy == .thisMac ? "We’ll restore your backup. Keep your iPhone connected and your Mac open." : "After the restart, choose this backup on your iPhone to restore it.",
            ]
            if let backupFolder {
                reveal = Reveal(label: "Show in Finder", folder: backupFolder)
            }
            cautions = Cautions(heading: "After the restore", items: [
                "**Apple Wallet and Face ID.** You add your cards and set up Face ID again.",
                "**Banking and sign-in apps.** Some ask you to sign in or set up again.",
            ])
            if backupFolder == nil { notes = ["Once it starts, let it run to the end."] }
            agreement = "I agree to erase my iPhone and restore it from this backup."
            primary = Button(label: "Erase and restore iPhone", action: .erase)
            secondary = Button(label: "Not now", action: .quit)
            stage = .protect
            shade = 0.4

        case .signInOnPhone:
            title = "Sign in on your iPhone"
            paragraphs = ["Your iPhone is asking for your Apple Account password. Type it in on your iPhone, then come back here."]
            primary = Button(label: "Continue", action: .tryAgain)
            stage = .protect
            shade = 0.6

        case .restoreOnPhone(let askPerson, let phoneName, let backedUpAt):
            title = "Over to your iPhone"
            paragraphs = [
                "On your iPhone, choose **From iCloud Backup** when asked about your apps and data. Select the backup you made for this setup.",
                "Keep it plugged in. We’ll carry on once your Home Screen is back.",
            ]
            if let backedUpAt {
                cautions = Cautions(heading: phoneName.isEmpty ? "Your iCloud backup" : phoneName, items: [backedUpAt.formatted(date: .abbreviated, time: .shortened)])
            }
            if askPerson {
                primary = Button(label: "My Home Screen is back", action: .homeScreenIsBack)
            } else {
                progress = .waiting
            }
            stage = .restore
            shade = 0.8

        case .problem(let problem):
            primary = Button(label: "Try again", action: .tryAgain)
            switch problem {
            case .nothingChanged:
                title = "We couldn’t finish this step"
                paragraphs = ["Unlock your iPhone and check the cable. Try this step again."]
            case .eraseDidNotStart:
                title = "Your iPhone wasn’t erased"
                paragraphs = ["Nothing has changed. Unlock it and try again."]
            case .copyIsSafe(let copy, let work):
                switch work {
                case .settingUp:
                    title = "Setup paused during preparation"
                    stage = .protect
                case .puttingBack:
                    title = "Restore paused"
                    stage = .restore
                case .finishing:
                    title = "Setup paused during the final check"
                    stage = .finish
                case .erasing:
                    title = "Setup paused at the erase step"
                    stage = .protect
                default:
                    title = "Setup paused after backup"
                }
                paragraphs = [
                    copy == .thisMac ? "Your things are safe in the backup on this Mac." : "Your things are safe in your iCloud backup.",
                    "Keep your iPhone plugged in and try again. Setup picks up where it stopped.",
                    "Still stuck after a couple of tries? Write to [support@phoneshade.app](mailto:support@phoneshade.app) and we’ll help you get everything back.",
                ]
                shade = 0.6
            }

        case .done(let ending, let backupFolder, let switchBackOn):
            primary = Button(label: "Quit", action: .quit)
            switch ending {
            case .fullSetupOn:
                title = "Finish on your iPhone"
                // Said here, where they are needed, and not left to be remembered from earlier.
                steps = Self.leftToDo(switchBackOn)
                let count = ["Three", "Four", "Five"][steps.count - 3]
                paragraphs = ["Your backup is restored. \(count) steps remain before you’re finished."]
                stage = .finish
                shade = 1
            case .alreadyOn:
                title = "Your iPhone is ready for Phone Shade"
                paragraphs = ["There’s nothing to do here. Open Phone Shade on your iPhone."]
                shade = 1
            case .didNotStay:
                title = "Advanced protection needs attention"
                paragraphs = [
                    "After the restore, your iPhone couldn’t use advanced protection.",
                    "Check your level in Phone Shade on your iPhone. Contact us at [support@phoneshade.app](mailto:support@phoneshade.app) and we’ll look into it.",
                ]
                cautions = Cautions(heading: "Switch your settings back on", items: [Self.stillOff(switchBackOn)])
            }
            if let backupFolder {
                notes.append("Keep your backup on this Mac until you’ve checked your apps and finished setup on your iPhone.")
                reveal = Reveal(label: "Show in Finder", folder: backupFolder)
                secondary = Button(label: "Remove the backup", action: .removeCopy)
            }

        case .stopped(let stop):
            primary = Button(label: "Quit", action: .quit)
            switch stop {
            case .commandMissing:
                title = "Phone Shade Setup needs to be downloaded again"
                paragraphs = ["Part of it is missing. Get a fresh copy from phoneshade.app."]
            case .alreadyRunning:
                title = "Phone Shade Setup is already open"
                paragraphs = ["Carry on in the other window."]
            case .failed:
                title = "Something went wrong on this Mac"
                paragraphs = ["Quit Phone Shade Setup and open it again. We’ll pick up where we left off."]
            }
        }
    }
}

/// What the window asks before it closes while the phone is part-way through.
/// Closing stops the command, which records its place; the next launch looks
/// at the phone and carries on. So the question is calm and either answer is
/// safe.
public struct CloseQuestion: Equatable, Sendable {
    public var title = "Close Phone Shade Setup now?"
    public var detail = "Your iPhone is partway through, and its backup is safe. Open Phone Shade Setup again and we’ll pick up where we stopped."
    /// The default answer.
    public var stay = "Keep going"
    public var close = "Close"

    /// Nil when closing needs no question: before the erase nothing on the
    /// phone has changed, and at a pause the command is not running.
    public init?(for screen: Screen) {
        guard case .working(let work, _) = screen else { return nil }
        switch work {
        case .checking, .copying, .finishing: return nil
        case .erasing, .settingUp, .puttingBack, .restarting: break
        }
    }
}
