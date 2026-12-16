import Foundation

/// A button’s meaning. The model turns it into a run of the command.
public enum Action: Equatable, Sendable {
    case showPlan
    case start
    case tryAgain
    case findMyIsOff
    case keepCopyOnThisMac
    case useICloud
    case submitPassword
    case erase
    case homeScreenIsBack
    case removeCopy
    case quit
}

/// The four parts of advanced setup, in order. The window shows which one the person is in.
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
    /// A folder on this Mac the person can ask to see.
    public var reveal: Reveal?
    /// Good to know, but not what the screen is about: set smaller, below a rule.
    public var notes: [String] = []
    /// Which part of advanced setup this screen belongs to; nil before it starts and at a stop.
    public var stage: Stage?
    public var primary: Button?
    public var secondary: Button?
    public var field: Field = .none
    /// When set, the primary button stays off until the person ticks this.
    public var agreement: String?
    public var progress: Progress = .none
    /// How far down the shade in the picture sits, 0 (up) to 1 (down).
    public var shade: Double = 0.15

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
                paragraphs = ["Connect it to this Mac with its cable, then unlock it. This Mac takes it from there."]
            case .locked:
                title = "Unlock your iPhone"
                paragraphs = ["If it asks whether to trust this computer, tap **Trust** and type your passcode."]
            case .moreThanOne:
                title = "One iPhone at a time"
                paragraphs = ["Unplug the one you’re not setting up. Advanced setup works on the iPhone that stays connected."]
            case .differentPhone:
                title = "This isn’t the iPhone you started with"
                paragraphs = ["Advanced setup is partway through on another iPhone. Plug that one back in to pick up where you left off."]
            }

        case .blocked(let blocker):
            primary = Button(label: "Check again", action: .tryAgain)
            switch blocker {
            case .managedBySomeoneElse(let name):
                title = name.isEmpty ? "Someone else manages this iPhone" : "\(name) manages this iPhone"
                paragraphs = ["So Phone Shade leaves it exactly as it is. Advanced setup is for an iPhone that’s all yours."]
                primary = Button(label: "Quit", action: .quit)
            case .needsUpdate:
                title = "Your iPhone needs an update first"
                paragraphs = ["Advanced setup works with iOS 27 and later. On your iPhone, go to **Settings › General › Software Update**, then come back when it’s finished."]
            case .notSetUp:
                title = "Finish setting up your iPhone first"
                paragraphs = ["Advanced setup is for an iPhone you’re already using. Get to your Home Screen, then come back."]
            case .findMyOn:
                title = "Switch off Find My for now"
                paragraphs = [
                    "An iPhone can’t be erased while Find My is on. On your iPhone, go to **Settings › your name › Find My › Find My iPhone** and switch it off. Don’t worry about switching it back on: Phone Shade walks you through it at the end.",
                    "If your iPhone shows **Security Delay** and asks you to wait an hour, that’s Stolen Device Protection doing its job. Come back when the hour is up. This Mac remembers where you were.",
                ]
            case .findMyCannotBeChecked:
                title = "Is Find My switched off?"
                paragraphs = ["This Mac can’t tell from here. On your iPhone, look in **Settings › your name › Find My › Find My iPhone** and switch it off if it’s on."]
                primary = Button(label: "It’s off", action: .findMyIsOff)
            case .batteryLow:
                title = "Your iPhone needs a bit more charge"
                paragraphs = ["Leave it plugged in. Advanced setup starts by itself once the battery reaches 20%."]
                progress = .waiting
            case .iCloudBackupOff:
                title = "iCloud Backup is off on this iPhone"
                paragraphs = ["That’s fine. This Mac can keep the backup instead."]
                primary = Button(label: "Keep the backup on this Mac", action: .keepCopyOnThisMac)
            case .macStorageLow(let gigabytes):
                title = "This Mac is short on space"
                paragraphs = ["To hold a backup of your iPhone it needs about \(gigabytes) GB more. Free some up, then check again."]
            }

        case .welcome:
            title = "Your iPhone’s strongest privacy settings"
            paragraphs = [
                "Apple saves its strongest privacy settings for iPhones that were set up fresh with a mobile device management server. Advanced setup gets yours there, once, and opens up 40 more settings.",
                "It’s made for people with more riding on their iPhone than most: work that’s confidential, a life in the public eye, or simply a wish to leave less to chance. A few of the settings, and what each is for:",
            ]
            points = [
                "**Only App Store apps.** Every app on your iPhone has been through Apple’s review. An app sent by link or offered by a website has no way in, which is the usual route for tampered apps.",
                "**Your passwords stay put.** Saved passwords can’t be shared to another device, and Face ID confirms it’s you before one is filled in. Your accounts stay yours even when your unlocked iPhone is in someone else’s hands.",
                "**Only the person holding it controls it.** Remote control is off, on FaceTime calls and from a Mac. A caller who asks to take over your screen “to help” has nothing to ask for.",
                "**Phone Shade does more for you.** It switches Bluetooth off when you’re not using it, so your iPhone isn’t announcing itself to beacons in shops and on streets. Apple’s AI features become yours to turn off one by one, so you decide what they get to read.",
            ]
            notes = ["Your level decides how many of these are on. Maximum uses the most."]
            primary = Button(label: "See how it works", action: .showPlan)
            secondary = Button(label: "Not now", action: .quit)

        case .plan(let copy):
            title = "Your iPhone comes back the way you left it"
            paragraphs = ["Same photos, messages and apps, now with privacy settings a standard setup can’t switch on. This Mac does the work, in four steps."]
            steps = [
                copy == .thisMac
                    ? "**Back up.** This Mac makes a complete backup of your iPhone, then confirms it finished and opens with your password."
                    : "**Back up.** Your iPhone makes a fresh iCloud backup, and this Mac confirms it’s there.",
                "**Protect.** Your iPhone is erased and, as it starts fresh, prepared for Phone Shade’s mobile device management server. Apple keeps 40 of its strongest settings for an iPhone that starts this way, such as App Store apps only, passwords that stay on your iPhone, and remote control switched off.",
                copy == .thisMac
                    ? "**Restore.** Photos, messages, apps and settings all come back from the backup."
                    : "**Restore.** You pick that backup on your iPhone and everything comes back.",
                "**Finish.** Open Phone Shade on your iPhone and the new protections switch on.",
            ]
            cautions = Cautions(heading: "Worth knowing before you start", items: [
                "**Apple Wallet and Face ID** need setting up again afterwards.",
                "**Some banking apps** ask you to sign in again.",
                "**Find My** is switched off for the setup. You switch it back on at the end.",
                "**Have a cable and some time.** You need the USB-C cable that connects your iPhone to this Mac (Lightning for iPhone 14 and earlier). How long it takes depends on how full your iPhone is, and most of it runs without you.",
            ] + [
                "**You’re asked once more** before anything is erased.",
            ])
            if copy == .iCloud { secondary = Button(label: "Keep the backup on this Mac instead", action: .keepCopyOnThisMac) }
            primary = Button(label: "Start", action: .start)

        case .password(let need):
            primary = Button(label: "Continue", action: .submitPassword)
            switch need {
            case .choose:
                title = "Pick a password for the backup"
                paragraphs = ["With a password, the backup can include your saved passwords and Health data. You need it again later today, so make it one you’ll remember."]
                notes = ["Your iPhone asks for its passcode to allow this."]
                field = .newPassword
                stage = .backUp
            case .enter:
                title = "What’s your iPhone backup password?"
                paragraphs = ["It’s the one you chose the first time this iPhone was backed up to a computer."]
                field = .password
                secondary = Button(label: "Use iCloud instead", action: .useICloud)
            case .wrong(let copySafe):
                title = "That password didn’t open the backup"
                paragraphs = [copySafe ? "Have another go. Your things are safe in the backup on this Mac." : "Have another go. Nothing has been erased."]
                field = .password
                stage = copySafe ? .restore : .backUp
            }

        case .working(let work, let fraction):
            progress = fraction.map { .fraction($0) } ?? .waiting
            switch work {
            case .checking:
                title = "Checking your iPhone"
            case .copying:
                title = "Backing up your iPhone"
                paragraphs = ["Keep it plugged in. Your Mac is free for other things while this runs."]
                stage = .backUp
                shade = 0.3
            case .erasing:
                title = "Erasing your iPhone"
                paragraphs = ["Your backup is safe. Your iPhone restarts by itself, so keep it plugged in."]
                stage = .protect
                shade = 0.5
            case .settingUp:
                title = "Adding Phone Shade’s protections"
                paragraphs = ["This part is quick. Keep it plugged in."]
                stage = .protect
                shade = 0.65
            case .puttingBack:
                title = "Restoring your iPhone"
                paragraphs = ["Your iPhone restarts when it’s done. Keep it plugged in until then."]
                stage = .restore
                shade = 0.8
            case .finishing:
                title = "Checking everything is in place"
                paragraphs = ["Keep it plugged in a moment longer."]
                stage = .finish
                shade = 0.9
            }

        case .backUpToICloud:
            title = "Make a fresh iCloud backup"
            paragraphs = ["On your iPhone, go to **Settings › your name › iCloud › iCloud Backup** and tap **Back Up Now**. This Mac notices when it’s done."]
            progress = .waiting
            secondary = Button(label: "Keep the backup on this Mac instead", action: .keepCopyOnThisMac)
            stage = .backUp
            shade = 0.3

        case .confirmErase(let phoneName, let copy, let backupFolder):
            title = phoneName.isEmpty ? "Ready to protect your iPhone?" : "Ready to protect \(phoneName)?"
            paragraphs = [
                copy == .thisMac
                    ? "Your backup finished, and this Mac has confirmed it opens with your password. Anything new since then is added to it first."
                    : "Your iCloud backup is less than an hour old. This Mac confirmed it a moment ago.",
                "Phone Shade applies its settings through mobile device management, Apple’s own way of sending settings to an iPhone. We run the server. We don’t manage your iPhone: you’re in control, and you manage it through the Phone Shade app and website. You can leave whenever you like.",
                "Apple makes its strongest settings available only when an iPhone is erased and prepared for mobile device management as it starts up again. So your iPhone is erased once, and everything is restored from the backup straight afterwards.",
            ]
            if let backupFolder {
                reveal = Reveal(label: "Show the backup in Finder", folder: backupFolder)
            }
            cautions = Cautions(heading: "What doesn’t come back by itself", items: [
                "**Apple Wallet and Face ID.** You add your cards and set up Face ID again.",
                "**Banking and sign-in apps.** Some ask you to sign in or set up again.",
            ])
            notes = [
                backupFolder == nil
                    ? "Once it starts, let it run to the end."
                    : "It’s a standard iPhone backup. To restore it with Finder yourself, copy the folder inside it to **~/Library/Application Support/MobileSync/Backup**.",
            ]
            agreement = "I understand the above, including the erase, and want to go ahead."
            primary = Button(label: "Protect my iPhone", action: .erase)
            secondary = Button(label: "Not now", action: .quit)
            stage = .protect
            shade = 0.4

        case .signInOnPhone:
            title = "Sign in on your iPhone"
            paragraphs = ["It’s asking for your Apple Account password. Type it in there, then come back here."]
            primary = Button(label: "Continue", action: .tryAgain)
            stage = .protect
            shade = 0.6

        case .restoreOnPhone(let askPerson):
            title = "Over to your iPhone"
            paragraphs = [
                "Follow the screens on your iPhone. When it asks about your apps and data, choose **From iCloud Backup** and pick the newest one.",
                "Keep it plugged in. This Mac carries on once your Home Screen is back.",
            ]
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
                title = "That didn’t go through"
                paragraphs = ["Nothing on your iPhone has changed. Unlock it, check the cable, and try again."]
            case .eraseDidNotStart:
                title = "Your iPhone wasn’t erased"
                paragraphs = ["Nothing has changed. Unlock it and try again."]
            case .copyIsSafe(let copy):
                title = "That stopped partway"
                paragraphs = [
                    copy == .thisMac ? "Your things are safe in the backup on this Mac." : "Your things are safe in your iCloud backup.",
                    "Unlock your iPhone, check the cable, and try again. Advanced setup picks up where it stopped.",
                ]
                shade = 0.6
            }

        case .done(let ending, let copyOnThisMac):
            primary = Button(label: "Quit", action: .quit)
            switch ending {
            case .fullSetupOn:
                title = "Advanced setup is on"
                // Said here, where they are needed, and not left to be remembered from earlier.
                paragraphs = ["That was the big one, and your iPhone took it well. Three things left, all on your iPhone."]
                steps = [
                    "Open **Phone Shade** to finish.",
                    "Switch Find My back on when Phone Shade asks you to, as one of its finishing touches.",
                    "Add your Wallet cards and Face ID again.",
                ]
                stage = .finish
                shade = 1
            case .alreadyOn:
                title = "This iPhone already has advanced setup"
                paragraphs = ["There’s nothing to do here. Open Phone Shade on your iPhone."]
                shade = 1
            case .didNotStay:
                title = "Everything is back, but advanced setup didn’t stay on"
                paragraphs = [
                    "Putting your things back from the backup undid the setup.",
                    "Phone Shade keeps working the way it did. Tell us at [support@phoneshade.app](mailto:support@phoneshade.app) and we’ll look into it.",
                ]
                notes = ["Find My is off for now, and Wallet cards and Face ID need adding again. Switch Find My back on in **Settings › your name › Find My**."]
            }
            if copyOnThisMac {
                notes.append("The backup of your iPhone is still on this Mac.")
                secondary = Button(label: "Remove the backup", action: .removeCopy)
            }

        case .stopped(let stop):
            primary = Button(label: "Quit", action: .quit)
            switch stop {
            case .commandMissing:
                title = "Phone Shade Setup needs downloading again"
                paragraphs = ["Part of it is missing. Get a fresh copy from phoneshade.app."]
            case .alreadyRunning:
                title = "Advanced setup is already open"
                paragraphs = ["Carry on in the other window."]
            case .failed:
                title = "Something went wrong on this Mac"
                paragraphs = ["Quit Phone Shade Setup and open it again. It picks up where it left off."]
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
    public var detail = "Your iPhone is partway through, and its backup is safe. Open Phone Shade Setup again and it picks up where it stopped."
    /// The default answer.
    public var stay = "Keep going"
    public var close = "Close"

    /// Nil when closing needs no question: before the erase nothing on the
    /// phone has changed, and at a pause the command is not running.
    public init?(for screen: Screen) {
        guard case .working(let work, _) = screen else { return nil }
        switch work {
        case .checking, .copying, .finishing: return nil
        case .erasing, .settingUp, .puttingBack: break
        }
    }
}
