import Foundation
import Observation

/// Drives the window: runs the command, shows what it reports, and turns each
/// button into the next run. It never decides anything about the phone; it
/// passes on what the person said and lets the command judge.
@MainActor
@Observable
public final class SetupModel {
    /// What the window shows: where the command is, or a screen behind it the person has
    /// gone back to read.
    public var screen: Screen {
        let behind = passed
        let back = min(stepsBack, behind.count)
        return back == 0 ? live : behind[behind.count - back]
    }
    public var content: Content { Content(for: screen, passed: canGoForward) }
    public var canGoBack: Bool { stepsBack < passed.count }
    public var canGoForward: Bool { min(stepsBack, passed.count) > 0 }
    /// What to ask before the window closes, or nil to let it close.
    public var closeQuestion: CloseQuestion? { CloseQuestion(for: live) }
    /// True while the command is working on the phone or watching it with nobody needing to
    /// touch the Mac. The app keeps the Mac awake for as long: a Mac that dozes off partway
    /// leaves a phone waiting.
    public var keepsMacAwake: Bool {
        switch live {
        case .working, .restoreOnPhone, .backUpToICloud, .connect(.restarting): true
        default: false
        }
    }
    /// True once the person has asked to leave; the app closes its window.
    public private(set) var wantsToQuit = false

    private let runner: (any SetupRunning)?
    private let pause: @Sendable (Duration) async throws -> Void
    private var reducer = ScreenReducer()
    /// Where the command is. Going back never changes it, and never stops the command.
    private var live: Screen = .starting
    /// How many screens behind `live` the person is reading.
    private var stepsBack = 0
    private var running: Task<Void, Never>?

    // What the person has told this window. Held in memory only.
    private var password: String?
    private var passwordIsNew = false
    private var method: String?

    /// `pause` is how the model waits before looking again; tests pass one
    /// that returns at once.
    public init(runner: (any SetupRunning)?, pause: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.runner = runner
        self.pause = pause
    }

    /// Call when the window appears.
    public func begin() {
        guard runner != nil else {
            live = .stopped(.commandMissing)
            return
        }
        run()
    }

    /// Call when the window closes: stops the command, which records its place.
    public func stop() {
        running?.cancel()
        running = nil
    }

    /// A button was pressed. `typed` is the password field's contents.
    public func send(_ action: Action, typed: String = "") {
        switch action {
        case .back:
            if canGoBack { stepsBack = min(stepsBack, passed.count) + 1 }
            return
        case .forward:
            stepsBack = max(0, min(stepsBack, passed.count) - 1)
            return
        case .showPlan, .start, .iPhoneIsReady:
            // On a screen already passed, its button is the way forward again. It was
            // answered once; it is not asked of the command a second time.
            if canGoForward { return send(.forward) }
        default:
            break
        }
        // Anything else is an answer for the command, which is where the window goes.
        stepsBack = 0
        switch action {
        case .back, .forward:
            break
        case .forgotPassword:
            guard live == .password(.enter) || live == .password(.wrong(copySafe: false)) else { return }
            live = .password(.forgotten)
        case .enterPassword:
            guard live == .password(.forgotten) else { return }
            live = .password(.enter)
        case .showPlan:
            // Nothing for the command to do: the phone is ready and waiting.
            guard case .welcome = live else { return }
            live = reducer.leaveWelcome()
        case .start:
            reducer.start()
            run { $0.begin = true }
        case .tryAgain:
            run()
        case .findMyIsOff:
            run { $0.findMyIsOff = true }
        case .iPhoneIsReady:
            guard live == .askSettings else { return }
            // Nothing is ticked on the Mac any more: Phone Shade on the iPhone asked.
            run { $0.settingsOn = [] }
        case .lockdownModeIsOff:
            run { $0.lockdownModeIsOff = true }
        case .keepCopyOnThisMac:
            method = CopyPlace.thisMac.rawValue
            run()
        case .useICloud:
            method = CopyPlace.iCloud.rawValue
            password = nil
            run()
        case .submitPassword:
            guard !typed.isEmpty else { return }
            password = typed
            passwordIsNew = live == .password(.choose)
            run()
        case .erase:
            // The command erases only the phone named here, and only if it
            // is the one its saved progress belongs to.
            guard case .confirmErase = live, let id = reducer.phone?.id else { return }
            run { $0.erasePhone = id }
        case .homeScreenIsBack:
            run { $0.restoredOnPhone = true }
        case .removeCopy:
            run { $0.command = .removeCopies }
        case .quit:
            stop()
            wantsToQuit = true
        }
    }

    /// True on the two screens the window opens on.
    private var isOpening: Bool {
        switch live {
        case .welcome, .plan: true
        default: false
        }
    }

    /// The screens behind `live` that can be read again, oldest first: what advanced
    /// protection is, how it goes, and getting the iPhone ready. Empty once the iPhone has
    /// been erased, where the only way is on.
    private var passed: [Screen] {
        guard !reducer.pastErase else { return [] }
        let copy = reducer.copy
        switch live {
        case .starting, .welcome, .stopped, .done, .signInOnPhone, .restoreOnPhone, .working(.erasing, _), .working(.settingUp, _),
             .working(.puttingBack, _), .working(.restarting, _), .working(.finishing, _), .problem(.copyIsSafe):
            return []
        case .plan:
            return [.welcome(copy)]
        case .askSettings:
            return [.welcome(copy), .plan(copy)]
        case .connect, .problem, .working(.checking, _), .blocked(.managedBySomeoneElse), .blocked(.needsUpdate), .blocked(.notSetUp),
             .blocked(.iCloudBackupOff), .blocked(.macStorageLow):
            // These can come before the person has read anything. Only what they have
            // been shown in this window is behind them.
            guard reducer.started else { return [] }
            fallthrough
        default:
            // Getting ready is behind only once the command has the person's answer.
            return [.welcome(copy), .plan(copy)] + (reducer.switchBackOn != nil ? [.askSettings] : [])
        }
    }

    private func run(_ adjust: (inout Invocation) -> Void = { _ in }) {
        guard let runner else { return }
        var invocation = Invocation()
        invocation.method = method
        invocation.password = password
        invocation.passwordIsNew = passwordIsNew
        adjust(&invocation)
        let removing = invocation.command == .removeCopies

        running?.cancel()
        running = Task { [weak self] in
            var retryAfter: Int?
            var sawEnd = false
            do {
                for try await event in runner.run(invocation) {
                    guard let self, !Task.isCancelled else { return }
                    if event.type == "copies_removed", case .done(let ending, _, let switchBackOn) = self.live {
                        self.live = .done(ending, backupFolder: nil, switchBackOn: switchBackOn)
                    }
                    if let next = self.reducer.screen(after: event) {
                        self.live = next
                    }
                    if event.type == "paused" {
                        retryAfter = event.pause?.retryAfterSeconds
                        // A new password is set on the phone once; after
                        // that it is simply the password.
                        if event.pause?.reason != "backup_not_protected" { self.passwordIsNew = false }
                    }
                    sawEnd = sawEnd || ["paused", "finished", "error", "copies_removed"].contains(event.type)
                }
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.live = .stopped(.failed(error.localizedDescription))
                return
            }
            guard let self, !Task.isCancelled else { return }
            if !sawEnd && !removing {
                // The command exited without saying why.
                self.live = .stopped(.failed("no result"))
                return
            }
            // The command is waiting on something it can see for itself:
            // look again after the time it asked for.
            // Not while the person is still reading the opening: nothing moves on until Start.
            if let retryAfter, retryAfter > 0, !self.isOpening {
                do { try await self.pause(.seconds(retryAfter)) } catch { return }
                guard !Task.isCancelled else { return }
                self.run()
            }
        }
    }
}
