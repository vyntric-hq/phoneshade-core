import Foundation
import Observation

/// Drives the window: runs the command, shows what it reports, and turns each
/// button into the next run. It never decides anything about the phone; it
/// passes on what the person said and lets the command judge.
@MainActor
@Observable
public final class SetupModel {
    public private(set) var screen: Screen = .starting
    public var content: Content { Content(for: screen) }
    /// What to ask before the window closes, or nil to let it close.
    public var closeQuestion: CloseQuestion? { CloseQuestion(for: screen) }
    /// True once the person has asked to leave; the app closes its window.
    public private(set) var wantsToQuit = false

    private let runner: (any SetupRunning)?
    private let pause: @Sendable (Duration) async throws -> Void
    private var reducer = ScreenReducer()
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
            screen = .stopped(.commandMissing)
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
        case .showPlan:
            // Nothing for the command to do: the phone is ready and waiting.
            guard case .welcome = screen else { return }
            screen = reducer.leaveWelcome()
        case .start:
            reducer.start()
            run { $0.begin = true }
        case .tryAgain:
            run()
        case .findMyIsOff:
            run { $0.findMyIsOff = true }
        case .iPhoneIsReady:
            guard screen == .askSettings else { return }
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
            passwordIsNew = screen == .password(.choose)
            run()
        case .erase:
            // The command erases only the phone named here, and only if it
            // is the one its saved progress belongs to.
            guard case .confirmErase = screen, let id = reducer.phone?.id else { return }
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
        switch screen {
        case .welcome, .plan: true
        default: false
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
                    if event.type == "copies_removed", case .done(let ending, _, let switchBackOn) = self.screen {
                        self.screen = .done(ending, backupFolder: nil, switchBackOn: switchBackOn)
                    }
                    if let next = self.reducer.screen(after: event) {
                        self.screen = next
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
                self.screen = .stopped(.failed(error.localizedDescription))
                return
            }
            guard let self, !Task.isCancelled else { return }
            if !sawEnd && !removing {
                // The command exited without saying why.
                self.screen = .stopped(.failed("no result"))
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
