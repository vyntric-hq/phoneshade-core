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

/// The four parts of full setup, in order. The window shows which one the person is in.
public enum Stage: Int, CaseIterable, Equatable, Sendable {
    case copy, erase, putBack, finish

    public var label: String {
        switch self {
        case .copy: "Copy"
        case .erase: "Erase"
        case .putBack: "Put back"
        case .finish: "Finish"
        }
    }
}

/// Everything a screen says and offers, in the brand voice: second person,
/// present tense, short, calm, and written the way a person would say it. The
/// person never reads the words profile, MDM or supervised, and nothing here
/// is written to alarm.
///
/// Paragraphs, steps and notes may mark the exact words to look for on the
/// iPhone with `**…**`; the window sets those in a heavier weight.
public struct Content: Equatable, Sendable {
    public struct Button: Equatable, Sendable {
        public var label: String
        public var action: Action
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
    /// Good to know, but not what the screen is about: set smaller, below a rule.
    public var notes: [String] = []
    /// Which part of full setup this screen belongs to; nil before it starts and at a stop.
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
                paragraphs = ["Unplug the one you’re not setting up. Full setup works on the iPhone that stays connected."]
            case .differentPhone:
                title = "This isn’t the iPhone you started with"
                paragraphs = ["Full setup is partway through on another iPhone. Plug that one back in to pick up where you left off."]
            }

        case .blocked(let blocker):
            primary = Button(label: "Check again", action: .tryAgain)
            switch blocker {
            case .managedBySomeoneElse(let name):
                title = name.isEmpty ? "Someone else manages this iPhone" : "\(name) manages this iPhone"
                paragraphs = ["So Phone Shade leaves it exactly as it is. Full setup is for an iPhone that’s all yours."]
                primary = Button(label: "Quit", action: .quit)
            case .needsUpdate:
                title = "Your iPhone needs an update first"
                paragraphs = ["Full setup works with iOS 27 and later. On your iPhone, go to **Settings › General › Software Update**, then come back when it’s finished."]
            case .notSetUp:
                title = "Finish setting up your iPhone first"
                paragraphs = ["Full setup is for an iPhone you’re already using. Get to your Home Screen, then come back."]
            case .findMyOn:
                title = "Switch off Find My for now"
                paragraphs = [
                    "Full setup can’t start while it’s on. On your iPhone, go to **Settings › your name › Find My › Find My iPhone** and switch it off. You can switch it back on at the end.",
                ]
                notes = ["If your iPhone asks you to wait an hour, that’s Apple being careful. Come back when the hour is up. This Mac remembers where you were."]
            case .findMyCannotBeChecked:
                title = "Is Find My switched off?"
                paragraphs = ["This Mac can’t tell from here. On your iPhone, look in **Settings › your name › Find My › Find My iPhone** and switch it off if it’s on."]
                primary = Button(label: "It’s off", action: .findMyIsOff)
            case .batteryLow:
                title = "Your iPhone needs a bit more charge"
                paragraphs = ["Leave it plugged in. Full setup starts by itself once the battery reaches 20%."]
                progress = .waiting
            case .iCloudBackupOff:
                title = "iCloud Backup is off on this iPhone"
                paragraphs = ["That’s fine. This Mac can keep the copy of your iPhone instead."]
                primary = Button(label: "Keep the copy on this Mac", action: .keepCopyOnThisMac)
            case .macStorageLow(let gigabytes):
                title = "This Mac is short on space"
                paragraphs = ["To hold a copy of your iPhone it needs about \(gigabytes) GB more. Free some up, then check again."]
            }

        case .welcome:
            title = "Let Phone Shade use everything iPhone allows"
            paragraphs = ["iPhone keeps its strongest privacy settings for phones set up from a computer. Full setup does that for yours. Depending on your level:"]
            points = [
                "Apps come only from the App Store.",
                "Nobody can take over your iPhone on FaceTime.",
                "Your saved passwords can’t be sent to another device.",
                "Phone Shade can switch Bluetooth off and on for you.",
            ]
            notes = ["Getting there takes one big step: your iPhone is copied, erased, and put back with your photos, messages, apps and settings. Wallet cards, Face ID and a few banking sign-ins need adding again afterwards."]
            primary = Button(label: "See how it works", action: .showPlan)
            secondary = Button(label: "Not now", action: .quit)

        case .plan(let copy):
            title = "Here’s the plan"
            switch copy {
            case .thisMac:
                steps = [
                    "This Mac makes a full copy of your iPhone.",
                    "Your iPhone is erased and set up fresh, which is what lets Phone Shade reach the extra settings.",
                    "Everything comes back: photos, messages, apps and settings.",
                    "You open Phone Shade on your iPhone to finish.",
                ]
                notes = ["A full iPhone can take a few hours. You’re asked once more before anything is erased."]
            case .iCloud:
                steps = [
                    "Your iPhone makes a fresh iCloud backup.",
                    "Your iPhone is erased and set up fresh, which is what lets Phone Shade reach the extra settings.",
                    "You pick that backup on your iPhone and everything comes back.",
                    "You open Phone Shade on your iPhone to finish.",
                ]
                notes = ["You’re asked once more before anything is erased."]
                secondary = Button(label: "Keep the copy on this Mac instead", action: .keepCopyOnThisMac)
            }
            notes += [
                "Afterwards, Settings says that Phone Shade looks after this iPhone. That’s expected, and you can still remove Phone Shade whenever you like.",
                "One thing does change: Find My still shows where your iPhone is, but it no longer stops someone else from erasing and reusing it.",
            ]
            primary = Button(label: "Start", action: .start)

        case .password(let need):
            primary = Button(label: "Continue", action: .submitPassword)
            switch need {
            case .choose:
                title = "Pick a password for the copy"
                paragraphs = ["With a password, the copy can include your saved passwords and Health data. You need it again later today, so make it one you’ll remember."]
                notes = ["Your iPhone asks for its passcode to allow this."]
                field = .newPassword
                stage = .copy
            case .enter:
                title = "What’s your iPhone backup password?"
                paragraphs = ["It’s the one you chose the first time this iPhone was backed up to a computer."]
                field = .password
                secondary = Button(label: "Use iCloud instead", action: .useICloud)
            case .wrong(let copySafe):
                title = "That password didn’t open the copy"
                paragraphs = [copySafe ? "Have another go. Your things are safe on this Mac." : "Have another go. Nothing has been erased."]
                field = .password
                stage = copySafe ? .putBack : .copy
            }

        case .working(let work, let fraction):
            progress = fraction.map { .fraction($0) } ?? .waiting
            switch work {
            case .checking:
                title = "Checking your iPhone"
            case .copying:
                title = "Copying your iPhone"
                paragraphs = ["Keep it plugged in. Your Mac is free for other things while this runs."]
                stage = .copy
                shade = 0.3
            case .erasing:
                title = "Erasing your iPhone"
                paragraphs = ["It restarts by itself. Keep it plugged in."]
                stage = .erase
                shade = 0.5
            case .settingUp:
                title = "Setting up your iPhone"
                paragraphs = ["This part is quick. Keep it plugged in."]
                stage = .erase
                shade = 0.65
            case .puttingBack:
                title = "Putting everything back"
                paragraphs = ["Your iPhone restarts when it’s done. Keep it plugged in until then."]
                stage = .putBack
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
            secondary = Button(label: "Keep the copy on this Mac instead", action: .keepCopyOnThisMac)
            stage = .copy
            shade = 0.3

        case .confirmErase(let phoneName, let copy):
            title = phoneName.isEmpty ? "Ready to erase your iPhone?" : "Ready to erase \(phoneName)?"
            paragraphs = [
                copy == .thisMac
                    ? "The copy on this Mac is complete and checked. Anything new on your iPhone since then is added to it first."
                    : "Your iCloud backup is less than an hour old. This Mac checked a moment ago.",
                "Then your iPhone is erased, set up fresh, and everything is put back. Once it starts, let it run to the end.",
            ]
            notes = ["Wallet cards and Face ID aren’t part of any copy, so you add those again afterwards. Some banking apps ask you to sign in again."]
            agreement = "Erase my iPhone and put everything back"
            primary = Button(label: "Erase and set up", action: .erase)
            secondary = Button(label: "Not now", action: .quit)
            stage = .erase
            shade = 0.4

        case .signInOnPhone:
            title = "Sign in on your iPhone"
            paragraphs = ["It’s asking for your Apple Account password. Type it in there, then come back here."]
            primary = Button(label: "Continue", action: .tryAgain)
            stage = .erase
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
            stage = .putBack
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
                    copy == .thisMac ? "Your things are safe in the copy on this Mac." : "Your things are safe in your iCloud backup.",
                    "Unlock your iPhone, check the cable, and try again. Full setup picks up where it stopped.",
                ]
                shade = 0.6
            }

        case .done(let ending, let copyOnThisMac):
            primary = Button(label: "Quit", action: .quit)
            switch ending {
            case .fullSetupOn:
                title = "Full setup is on"
                // Said here, where they are needed, and not left to be remembered from earlier.
                paragraphs = ["Three things left, all on your iPhone."]
                steps = [
                    "Open **Phone Shade** to finish.",
                    "Switch Find My back on in **Settings › your name › Find My**.",
                    "Add your Wallet cards and Face ID again.",
                ]
                stage = .finish
                shade = 1
            case .alreadyOn:
                title = "This iPhone already has full setup"
                paragraphs = ["There’s nothing to do here. Open Phone Shade on your iPhone."]
                shade = 1
            case .didNotStay:
                title = "Everything is back, but full setup didn’t stay on"
                paragraphs = [
                    "Your iPhone is just as it was before you started. Putting your things back undid the setup.",
                    "Phone Shade keeps working the way it did. Tell us at [support@phoneshade.app](mailto:support@phoneshade.app) and we’ll look into it.",
                ]
                notes = ["Find My is off for now, and Wallet cards and Face ID need adding again. Switch Find My back on in **Settings › your name › Find My**."]
            }
            if copyOnThisMac {
                notes.append("The copy of your iPhone is still on this Mac.")
                secondary = Button(label: "Remove the copy", action: .removeCopy)
            }

        case .stopped(let stop):
            primary = Button(label: "Quit", action: .quit)
            switch stop {
            case .commandMissing:
                title = "Phone Shade Setup needs downloading again"
                paragraphs = ["Part of it is missing. Get a fresh copy from phoneshade.app."]
            case .alreadyRunning:
                title = "Full setup is already open"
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
    public var detail = "Your iPhone is partway through, and its copy is safe. Open Phone Shade Setup again and it picks up where it stopped."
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
