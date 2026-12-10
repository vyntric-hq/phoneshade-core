import Foundation

/// A button's meaning. The model turns it into a run of the command.
public enum Action: Equatable, Sendable {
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

/// Everything a screen says and offers, in the brand voice: second person,
/// present tense, short, calm. The person never reads the words profile, MDM
/// or supervised, and nothing here is written to alarm.
public struct Content: Equatable, Sendable {
    public struct Button: Equatable, Sendable {
        public var label: String
        public var action: Action
    }

    public enum Progress: Equatable, Sendable { case none, waiting, fraction(Double) }
    public enum Field: Equatable, Sendable { case none, newPassword, password }

    public var title: String
    public var paragraphs: [String] = []
    /// Numbered steps, for the "what happens" screen.
    public var steps: [String] = []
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
            title = "Looking for your iPhone."
            progress = .waiting

        case .connect(let issue):
            progress = .waiting
            switch issue {
            case .notConnected:
                title = "Connect your iPhone."
                paragraphs = ["Plug it into this Mac with its cable, then unlock it."]
            case .locked:
                title = "Unlock your iPhone."
                paragraphs = ["If it asks whether to trust this computer, tap Trust and enter your passcode."]
            case .moreThanOne:
                title = "One iPhone at a time."
                paragraphs = ["Unplug the other one. Full setup works on the iPhone you leave connected."]
            case .differentPhone:
                title = "This is a different iPhone."
                paragraphs = ["Full setup is part-way through on another iPhone. Connect that one to carry on."]
            }

        case .blocked(let blocker):
            primary = Button(label: "Check again", action: .tryAgain)
            switch blocker {
            case .managedBySomeoneElse(let name):
                title = name.isEmpty ? "This iPhone is managed by someone else." : "This iPhone is managed by \(name)."
                paragraphs = ["Phone Shade leaves it as it is. Full setup is for your own iPhone."]
                primary = Button(label: "Quit", action: .quit)
            case .needsUpdate:
                title = "Update your iPhone first."
                paragraphs = ["Full setup needs iOS 27 or later. On your iPhone, open Settings, tap General, then Software Update.", "Come back when the update is done."]
            case .notSetUp:
                title = "Finish setting up your iPhone first."
                paragraphs = ["Full setup starts from an iPhone that is already in use."]
            case .findMyOn:
                title = "Turn off Find My for now."
                paragraphs = [
                    "On your iPhone, open Settings, tap your name, then Find My, then Find My iPhone, and switch it off.",
                    "If your iPhone asks you to wait an hour, that is Apple's own safeguard. Come back after the hour. This Mac remembers where you were.",
                ]
            case .findMyCannotBeChecked:
                title = "Is Find My off?"
                paragraphs = ["This Mac can't check from here. On your iPhone, open Settings, tap your name, then Find My, then Find My iPhone, and switch it off."]
                primary = Button(label: "Find My is off", action: .findMyIsOff)
            case .batteryLow:
                title = "Your iPhone needs a little more charge."
                paragraphs = ["Leave it plugged in. Full setup starts at 20%."]
                progress = .waiting
            case .iCloudBackupOff:
                title = "iCloud Backup is off."
                paragraphs = ["Full setup can keep the copy of your iPhone on this Mac instead."]
                primary = Button(label: "Keep the copy on this Mac", action: .keepCopyOnThisMac)
            case .macStorageLow(let gigabytes):
                title = "This Mac needs more room."
                paragraphs = ["A copy of your iPhone needs about \(gigabytes) GB more free space here."]
            }

        case .plan(let copy):
            title = "Here's what happens."
            switch copy {
            case .thisMac:
                steps = [
                    "This Mac makes a full copy of your iPhone.",
                    "Your iPhone is erased and set up fresh. That is what lets Phone Shade change the extra settings.",
                    "Everything is put back: photos, messages, apps and settings.",
                    "You open Phone Shade on your iPhone to finish.",
                ]
                paragraphs = ["A full iPhone can take a few hours. You are asked once more before anything is erased."]
            case .iCloud:
                steps = [
                    "Your iPhone makes a fresh iCloud backup.",
                    "Your iPhone is erased and set up fresh. That is what lets Phone Shade change the extra settings.",
                    "You choose your iCloud backup on your iPhone and everything comes back.",
                    "You open Phone Shade on your iPhone to finish.",
                ]
                paragraphs = ["You are asked once more before anything is erased."]
                secondary = Button(label: "Keep the copy on this Mac instead", action: .keepCopyOnThisMac)
            }
            paragraphs += [
                "Afterwards, Settings shows a line saying Phone Shade looks after this iPhone. That is expected, and you can still remove Phone Shade whenever you like.",
                "One thing changes: Find My still shows where your iPhone is, but it no longer keeps someone else from erasing and reusing it.",
            ]
            primary = Button(label: "Start", action: .start)

        case .password(let need):
            primary = Button(label: "Continue", action: .submitPassword)
            switch need {
            case .choose:
                title = "Choose a password for the copy."
                paragraphs = ["It lets the copy include your saved passwords and Health data. You need it again today, so pick one you will remember.", "Your iPhone asks for its passcode to allow this."]
                field = .newPassword
            case .enter:
                title = "Enter your iPhone backup password."
                paragraphs = ["You chose it the first time this iPhone was backed up to a computer."]
                field = .password
                secondary = Button(label: "Use iCloud instead", action: .useICloud)
            case .wrong(let copySafe):
                title = "That password doesn't open the copy."
                paragraphs = [copySafe ? "Try again. Your things are safe on this Mac." : "Try again. Nothing has been erased."]
                field = .password
            }

        case .working(let work, let fraction):
            progress = fraction.map { .fraction($0) } ?? .waiting
            switch work {
            case .checking:
                title = "Checking your iPhone."
            case .copying:
                title = "Copying your iPhone."
                paragraphs = ["Keep it plugged in. You can use your Mac for other things."]
                shade = 0.3
            case .erasing:
                title = "Erasing your iPhone."
                paragraphs = ["It restarts by itself. Keep it plugged in."]
                shade = 0.5
            case .settingUp:
                title = "Setting up your iPhone."
                paragraphs = ["Keep it plugged in."]
                shade = 0.65
            case .puttingBack:
                title = "Putting everything back."
                paragraphs = ["Your iPhone restarts when it's done. Keep it plugged in."]
                shade = 0.8
            }

        case .backUpToICloud:
            title = "Back up your iPhone to iCloud."
            paragraphs = ["On your iPhone, open Settings, tap your name, then iCloud, then iCloud Backup, then Back Up Now.", "This Mac sees when it's done."]
            progress = .waiting
            secondary = Button(label: "Keep the copy on this Mac instead", action: .keepCopyOnThisMac)
            shade = 0.3

        case .confirmErase(let phoneName, let copy):
            title = phoneName.isEmpty ? "Ready to erase your iPhone?" : "Ready to erase \(phoneName)?"
            paragraphs = [
                copy == .thisMac
                    ? "The copy on this Mac is complete and checked. Anything new on your iPhone since then is added to it first."
                    : "Your iCloud backup is less than an hour old. This Mac checked a moment ago.",
                "Then your iPhone is erased and set up fresh, and everything is put back. Once it starts, let it finish.",
                "Cards in Wallet and Face ID are not part of any copy. You add them again afterwards, and some banking apps ask you to sign in again.",
            ]
            agreement = "Erase my iPhone and put everything back."
            primary = Button(label: "Erase and set up", action: .erase)
            secondary = Button(label: "Not now", action: .quit)
            shade = 0.4

        case .signInOnPhone:
            title = "Sign in on your iPhone."
            paragraphs = ["Your iPhone is asking for your Apple Account password. Enter it there, then come back here."]
            primary = Button(label: "Continue", action: .tryAgain)
            shade = 0.6

        case .restoreOnPhone(let askPerson):
            title = "Now finish on your iPhone."
            paragraphs = [
                "Follow the screens on your iPhone. When it asks about your apps and data, choose From iCloud Backup and pick the newest one.",
                "Keep it plugged in. This Mac carries on when your Home Screen is back.",
            ]
            if askPerson {
                primary = Button(label: "My Home Screen is back", action: .homeScreenIsBack)
            } else {
                progress = .waiting
            }
            shade = 0.8

        case .problem(let problem):
            primary = Button(label: "Try again", action: .tryAgain)
            switch problem {
            case .nothingChanged:
                title = "That didn't work."
                paragraphs = ["Nothing on your iPhone has changed. Unlock it, check the cable, and try again."]
            case .eraseDidNotStart:
                title = "Your iPhone wasn't erased."
                paragraphs = ["Nothing has changed. Unlock it and try again."]
            case .copyIsSafe(let copy):
                title = "That didn't finish."
                paragraphs = [
                    copy == .thisMac ? "Your things are safe in the copy on this Mac." : "Your things are safe in your iCloud backup.",
                    "Unlock your iPhone, check the cable, and try again. Full setup carries on from where it stopped.",
                ]
                shade = 0.6
            }

        case .done(let ending, let copyOnThisMac):
            primary = Button(label: "Quit", action: .quit)
            switch ending {
            case .fullSetupOn:
                title = "Full setup is on."
                paragraphs = ["Open Phone Shade on your iPhone to finish.", "You can turn Find My back on now."]
                shade = 1
            case .alreadyOn:
                title = "This iPhone already has full setup."
                paragraphs = ["Open Phone Shade on your iPhone."]
                shade = 1
            case .didNotStay:
                title = "Everything is back. Full setup didn't stay on."
                paragraphs = [
                    "Your iPhone is as it was before you started. Putting your things back undid the setup.",
                    "Phone Shade keeps working the way it did. Tell us this happened at support@phoneshade.app and we'll look into it.",
                ]
            }
            if copyOnThisMac {
                paragraphs.append("The copy of your iPhone is still on this Mac.")
                secondary = Button(label: "Remove the copy", action: .removeCopy)
            }

        case .stopped(let stop):
            primary = Button(label: "Quit", action: .quit)
            switch stop {
            case .commandMissing:
                title = "Phone Shade Setup needs reinstalling."
                paragraphs = ["A part of it is missing. Download it again from phoneshade.app."]
            case .alreadyRunning:
                title = "Full setup is already open."
                paragraphs = ["Carry on in the other window."]
            case .failed:
                title = "Something went wrong on this Mac."
                paragraphs = ["Phone Shade Setup has stopped. Quit and open it again. It carries on from where it was."]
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
    public var detail = "Your iPhone is part-way through, and its copy is safe. Open Phone Shade Setup again and it carries on from where it stopped."
    /// The default answer.
    public var stay = "Keep going"
    public var close = "Close"

    /// Nil when closing needs no question: before the erase nothing on the
    /// phone has changed, and at a pause the command is not running.
    public init?(for screen: Screen) {
        guard case .working(let work, _) = screen else { return nil }
        switch work {
        case .checking, .copying: return nil
        case .erasing, .settingUp, .puttingBack: break
        }
    }
}
