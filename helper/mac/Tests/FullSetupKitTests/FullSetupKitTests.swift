import Foundation
import Testing

@testable import FullSetupKit

/// Plays back scripted runs and records what was asked for.
final class ScriptedRunner: SetupRunning, @unchecked Sendable {
    private let lock = NSLock()
    private var scripts: [[SetupEvent]]
    private var asked: [Invocation] = []

    init(_ scripts: [[SetupEvent]]) { self.scripts = scripts }

    var invocations: [Invocation] { lock.withLock { asked } }

    func run(_ invocation: Invocation) -> AsyncThrowingStream<SetupEvent, Error> {
        let events: [SetupEvent] = lock.withLock {
            asked.append(invocation)
            return scripts.isEmpty ? [] : scripts.removeFirst()
        }
        return AsyncThrowingStream { continuation in
            events.forEach { continuation.yield($0) }
            continuation.finish()
        }
    }
}

private let phone = SetupEvent.Phone(id: "PHONE-1", name: "Sam's iPhone")

private func paused(_ reason: String, step: String = "check", retry: Int? = nil, detail: String? = nil, method: String? = nil) -> [SetupEvent] {
    [
        SetupEvent(type: "phone", phone: phone),
        SetupEvent(type: "paused", step: step, method: method, pause: .init(reason: reason, step: step, detail: detail, retryAfterSeconds: retry)),
    ]
}

@MainActor
private func settle(_ model: SetupModel, until done: @MainActor () -> Bool) async {
    for _ in 0..<2000 where !done() { await Task.yield() }
}

@Test func decodesTheCommandsOwnLines() throws {
    // Lines as printed by `phoneshade-setup run --device fake`.
    let lines = [
        #"{"v":1,"type":"phone","at":"2026-12-08T16:47:29.4-05:00","step":"check","phone":{"id":"FAKE-PHONE-0001","name":"Sam's iPhone","model":"iPhone17,1","os_version":"27.1","activated":true,"setup_finished":"yes","supervised":false,"find_my":"no","battery_percent":80,"used_bytes":68719476736,"local_backup_encrypted":"no","cloud_backup_on":"no"}}"#,
        #"{"v":1,"type":"progress","at":"2026-12-08T16:47:30-05:00","step":"backup","fraction":0.4}"#,
        #"{"v":1,"type":"paused","at":"2026-12-08T16:47:31-05:00","step":"check","method":"local","pause":{"reason":"computer_storage_low","step":"check","need_bytes":30125828505}}"#,
        #"{"v":1,"type":"finished","at":"2026-12-08T16:47:32-05:00","step":"done","method":"local","outcome":"supervised","backup":{"method":"local","local":{"dir":"/x","phone":"FAKE-PHONE-0001"},"confirmed_at":"2026-12-08T16:47:31-05:00"}}"#,
        #"{"busy":true,"message":"the helper is already running","type":"error","v":1}"#,
    ]
    let events = try lines.map { try JSONDecoder().decode(SetupEvent.self, from: Data($0.utf8)) }
    var reducer = ScreenReducer()
    let screens = events.map { reducer.screen(after: $0) }
    #expect(reducer.phone?.id == "FAKE-PHONE-0001")
    #expect(screens[0] == nil)
    #expect(screens[1] == .working(.copying, fraction: 0.4))
    #expect(screens[2] == .blocked(.macStorageLow(gigabytes: 31)))
    #expect(screens[3] == .done(.fullSetupOn, backupFolder: "/x"))
    #expect(screens[4] == .stopped(.alreadyRunning))
}

@Test func afterTheEraseProblemsSayTheCopyIsSafe() {
    var reducer = ScreenReducer()
    _ = reducer.screen(after: SetupEvent(type: "step_started", step: "backup", method: "icloud"))
    func pause(_ reason: String, _ step: String) -> Screen? {
        reducer.screen(after: SetupEvent(type: "paused", pause: .init(reason: reason, step: step)))
    }
    #expect(pause("step_failed", "backup") == .problem(.nothingChanged))
    #expect(pause("timed_out", "erase") == .problem(.nothingChanged))
    #expect(pause("erase_did_not_start", "erase") == .problem(.eraseDidNotStart))
    #expect(pause("step_failed", "supervise") == .problem(.copyIsSafe(.iCloud, during: .settingUp)))
    #expect(pause("timed_out", "restore") == .problem(.copyIsSafe(.iCloud, during: .puttingBack)))
    #expect(pause("backup_password_wrong", "backup") == .password(.wrong(copySafe: false)))
    #expect(pause("backup_password_wrong", "restore") == .password(.wrong(copySafe: true)))
    #expect(pause("some_reason_from_a_newer_command", "check") == .problem(.nothingChanged))
}

/// The first real erase left an empty iPhone and a window that said nothing had changed:
/// reading the erased phone failed while the command was still on its erase step.
@Test func onceTheEraseIsAskedForTheWindowNeverSaysNothingChanged() throws {
    var reducer = ScreenReducer()
    _ = reducer.screen(after: SetupEvent(type: "step_started", step: "backup", method: "local"))
    func pause(_ reason: String) -> Screen? {
        reducer.screen(after: SetupEvent(type: "paused", pause: .init(reason: reason, step: "erase", phoneMayBeErased: true)))
    }
    for reason in ["step_failed", "timed_out", "interrupted", "some_reason_from_a_newer_command"] {
        #expect(pause(reason) == .problem(.copyIsSafe(.thisMac, during: .erasing)), "\(reason)")
    }
    #expect(reducer.pastErase)
    // An iPhone showing Hello has nothing to unlock.
    #expect(pause("phone_not_trusted") == .connect(.restarting))
    #expect(pause("phone_not_connected") == .connect(.restarting))
    let line = #"{"v":1,"type":"paused","step":"erase","pause":{"reason":"step_failed","step":"erase","phone_may_be_erased":true}}"#
    #expect(try JSONDecoder().decode(SetupEvent.self, from: Data(line.utf8)).pause?.phoneMayBeErased == true)
    for screen in [Screen.problem(.copyIsSafe(.thisMac)), .problem(.copyIsSafe(.iCloud)), .connect(.restarting)] {
        let words = Content(for: screen).paragraphs.joined(separator: " ")
        #expect(!words.contains("Nothing"))
        #expect(!words.contains("Unlock"))
    }
}

@Test func theScreenThatResetsTheIPhoneDoesNotDwellOnErasing() {
    let content = Content(for: .working(.erasing, fraction: nil))
    let words = ([content.title] + content.paragraphs + content.doing).joined(separator: " ").lowercased()
    #expect(!words.contains("eras"))
    #expect(words.contains("backup is safe"))
}

@MainActor
@Test func theMacIsKeptAwakeOnlyWhileSetupIsWorking() async {
    struct Working: SetupRunning {
        func run(_ invocation: Invocation) -> AsyncThrowingStream<SetupEvent, Error> {
            AsyncThrowingStream { $0.yield(SetupEvent(type: "step_started", step: "backup", method: "local")) }
        }
    }
    let working = SetupModel(runner: Working(), pause: { _ in })
    #expect(!working.keepsMacAwake)
    working.begin()
    await settle(working) { working.keepsMacAwake }
    #expect(working.keepsMacAwake)
    working.stop()

    struct Asking: SetupRunning {
        func run(_ invocation: Invocation) -> AsyncThrowingStream<SetupEvent, Error> {
            AsyncThrowingStream {
                $0.yield(SetupEvent(type: "paused", pause: .init(reason: "confirm_erase", step: "erase")))
                $0.finish()
            }
        }
    }
    let asking = SetupModel(runner: Asking(), pause: { _ in })
    asking.begin()
    await settle(asking) { if case .confirmErase = asking.screen { true } else { false } }
    #expect(!asking.keepsMacAwake, "a question waiting for the person does not hold the Mac awake")
}

@Test func supervisionLostIsShownAsItIs() {
    var reducer = ScreenReducer()
    let screen = reducer.screen(after: SetupEvent(type: "finished", outcome: "supervision_lost", backup: .init(method: "local", folder: "/backups/one")))
    #expect(screen == .done(.didNotStay, backupFolder: "/backups/one"))
    let content = Content(for: screen!)
    #expect(content.title == "Advanced protection needs attention")
    #expect(content.secondary?.action == .removeCopy)
    #expect(content.shade < 0.5, "the shade must not show advanced protection as on")
}

@Test func thePasswordNeverAppearsInArguments() {
    var invocation = Invocation()
    invocation.password = "s3cret"
    invocation.passwordIsNew = true
    invocation.begin = true
    #expect(invocation.arguments == ["run", "--begin", "--password-stdin", "--set-password"])
    #expect(invocation.standardInput == "s3cret\n")
    #expect(!invocation.arguments.contains { $0.contains("s3cret") })
    #expect(!Invocation().arguments.contains("--erase-phone"))
}

private let everyScreen: [Screen] = [
    .starting, .connect(.notConnected), .connect(.locked), .connect(.restarting), .connect(.moreThanOne), .connect(.differentPhone),
    .blocked(.managedBySomeoneElse("Acme")), .blocked(.managedBySomeoneElse("")), .blocked(.needsUpdate), .blocked(.notSetUp),
    .askSettings, .blocked(.lockdownModeOn), .blocked(.findMyOn()), .blocked(.findMyOn(stolenDeviceProtection: true)), .blocked(.findMyCannotBeChecked), .blocked(.batteryLow), .blocked(.iCloudBackupOff), .blocked(.macStorageLow(gigabytes: 12)),
    .welcome(.thisMac), .plan(.thisMac), .plan(.iCloud), .password(.choose), .password(.enter), .password(.forgotten), .password(.wrong(copySafe: false)), .password(.wrong(copySafe: true)),
    .working(.checking, fraction: nil), .working(.copying, fraction: 0.3), .working(.erasing, fraction: nil), .working(.settingUp, fraction: nil), .working(.puttingBack, fraction: 0.9), .working(.puttingBack, fraction: nil), .working(.restarting, fraction: nil), .working(.finishing, fraction: nil),
    .backUpToICloud, .confirmErase(phoneName: "Sam's iPhone", copy: .thisMac, backupFolder: "/x"), .confirmErase(phoneName: "", copy: .iCloud, backupFolder: nil),
    .signInOnPhone, .restoreOnPhone(askPerson: true), .restoreOnPhone(askPerson: false),
    .problem(.nothingChanged), .problem(.eraseDidNotStart), .problem(.copyIsSafe(.thisMac)), .problem(.copyIsSafe(.iCloud)),
    .done(.fullSetupOn, backupFolder: "/x"), .done(.fullSetupOn, backupFolder: nil, switchBackOn: .init(findMy: true, stolenDeviceProtection: true, lockdownMode: true)),
    .done(.didNotStay, backupFolder: nil, switchBackOn: .init(lockdownMode: true)), .done(.alreadyOn, backupFolder: nil), .done(.didNotStay, backupFolder: nil),
    .stopped(.commandMissing), .stopped(.alreadyRunning), .stopped(.failed("x")),
]

// Brand brief, voice rules 2, 3 and 5.
private let bannedWords = ["profile", "supervis", "dns", "hacker", "attacker", "exposed", "at risk", "warning", "danger", "great job", "all set", "!"]

@Test func everyScreenSpeaksInTheBrandVoice() {
    // The banned words, and sentence case.
    for screen in everyScreen {
        let content = Content(for: screen)
        let cautions: [String] = content.cautions?.items ?? []
        let words: [String] = [content.title] + content.paragraphs + content.points + content.steps + content.notes + cautions + [content.waitingFor].compactMap { $0 } + content.doing
            + [content.primary?.label, content.secondary?.label, content.agreement].compactMap { $0 }
        #expect(!content.title.isEmpty)
        for marked in words {
            // The marks around words set heavier are not part of what is read.
            let text = marked.replacingOccurrences(of: "**", with: "")
            let lower = text.lowercased()
            for word in bannedWords { #expect(!lower.contains(word), "\(screen): “\(text)” contains “\(word)”") }
            let startsWithProductName = text.hasPrefix("iCloud") || text.hasPrefix("iPhone")
            #expect(text.first?.isUppercase == true || startsWithProductName, "\(screen): “\(text)” should start with a capital")
            #expect(text != text.uppercased(), "\(screen): “\(text)” is all capitals")
        }
        // A screen is never a dead end: it is waiting, or it offers a way on.
        #expect(content.primary != nil || content.progress != .none, "\(screen) offers nothing")
    }
}

@Test func closingAsksOnlyWhileThePhoneIsPartWayThrough() {
    let asks: [Screen] = [.working(.erasing, fraction: nil), .working(.settingUp, fraction: nil), .working(.puttingBack, fraction: 0.9), .working(.puttingBack, fraction: nil), .working(.restarting, fraction: nil)]
    for screen in everyScreen {
        #expect((CloseQuestion(for: screen) != nil) == asks.contains(screen), "\(screen)")
    }
}

@Test func theCloseQuestionSpeaksInTheBrandVoiceAndSaysNothingIsLost() throws {
    let question = try #require(CloseQuestion(for: .working(.erasing, fraction: nil)))
    for text in [question.title, question.detail, question.stay, question.close] {
        let lower = text.lowercased()
        for word in bannedWords { #expect(!lower.contains(word), "“\(text)” contains “\(word)”") }
        #expect(text.first?.isUppercase == true && text != text.uppercased())
    }
    #expect(question.detail.contains("backup is safe"))
    #expect(question.detail.contains("pick up where we stopped"))
    #expect(question.stay != question.close)
}

@MainActor
@Test func theModelAsksBeforeClosingWhileTheEraseRunsAndNotAtAPause() async {
    /// Reports that the erase has started and then, like the command, says nothing more for a while.
    struct Erasing: SetupRunning {
        func run(_ invocation: Invocation) -> AsyncThrowingStream<SetupEvent, Error> {
            AsyncThrowingStream { $0.yield(SetupEvent(type: "step_started", step: "erase")) }
        }
    }
    let erasing = SetupModel(runner: Erasing(), pause: { _ in })
    #expect(erasing.closeQuestion == nil)
    erasing.begin()
    await settle(erasing) { erasing.screen == .working(.erasing, fraction: nil) }
    #expect(erasing.closeQuestion != nil)
    erasing.stop()

    let paused = SetupModel(runner: ScriptedRunner([paused("step_failed", step: "restore")]), pause: { _ in })
    paused.begin()
    await settle(paused) { paused.screen == .problem(.copyIsSafe(.thisMac, during: .puttingBack)) }
    #expect(paused.screen == .problem(.copyIsSafe(.thisMac, during: .puttingBack)))
    #expect(paused.closeQuestion == nil, "at a pause the command is not running")
}

@Test func theProtectScreenSaysWhatIsAgreedToAndNeedsATick() {
    let content = Content(for: .confirmErase(phoneName: "Sam's iPhone", copy: .thisMac, backupFolder: "/backups/one"))
    #expect(content.primary?.action == .erase)
    let said = content.paragraphs.joined(separator: " ")
    #expect(said.contains("Sam's iPhone"), "the phone about to be erased is named")
    #expect(said.contains("verified that your password opens"))
    // The person is told the backup is brought up to date before the erase.
    #expect(said.contains("update it before the erase"))
    // What joining is, who stays in charge, and that it erases the phone.
    #expect(said.contains("mobile device management"))
    #expect(said.contains("You choose the settings"))
    #expect(said.contains("We erase your iPhone") && content.primary?.label == "Erase and restore iPhone")
    // What has to be set up again is set apart, above the box.
    let cautions: String = (content.cautions?.items ?? []).joined(separator: " ")
    #expect(cautions.contains("Wallet"))
    #expect(cautions.contains("Banking"))
    let agreement: String = content.agreement ?? ""
    #expect(agreement.contains("I agree to erase my iPhone") && agreement.contains("restore it from this backup"))
    #expect(content.reveal?.folder == "/backups/one")
    let cloud = Content(for: .confirmErase(phoneName: "", copy: .iCloud, backupFolder: nil))
    #expect(cloud.reveal == nil, "an iCloud backup has no folder on this Mac")
}

@Test func theBackupFolderComesFromTheCommand() throws {
    var reducer = ScreenReducer()
    let line = #"{"v":1,"type":"paused","step":"erase","method":"local","pause":{"reason":"confirm_erase","step":"erase"},"backup":{"method":"local","local":{"dir":"/backups/one","phone":"P"}}}"#
    let event = try JSONDecoder().decode(SetupEvent.self, from: Data(line.utf8))
    #expect(reducer.screen(after: event) == .confirmErase(phoneName: "", copy: .thisMac, backupFolder: "/backups/one"))
}

@MainActor
@Test func eraseIsRequestedOnlyFromTheEraseScreenAndNamesThePhone() async {
    let runner = ScriptedRunner([
        paused("ready_to_begin", method: "local"),
        paused("confirm_erase", step: "erase", method: "local"),
        [SetupEvent(type: "finished", outcome: "supervised", backup: .init(method: "local", folder: "/backups/one"))],
        [SetupEvent(type: "copies_removed")],
    ])
    let model = SetupModel(runner: runner, pause: { _ in })
    model.begin()
    // What it is for comes first, once; the plan follows without another run of the command.
    await settle(model) { model.screen == .welcome(.thisMac) }
    #expect(model.screen == .welcome(.thisMac))
    model.send(.showPlan)
    #expect(model.screen == .plan(.thisMac))
    #expect(runner.invocations.count == 1)

    // Pressing nothing sends nothing; an erase asked for from the wrong screen is dropped.
    model.send(.erase)
    #expect(runner.invocations.count == 1)

    model.send(.start)
    await settle(model) { model.screen == .confirmErase(phoneName: "Sam's iPhone", copy: .thisMac, backupFolder: nil) }
    #expect(runner.invocations.map(\.erasePhone) == [nil, nil])
    #expect(runner.invocations[1].begin)

    model.send(.erase)
    await settle(model) { model.screen == .done(.fullSetupOn, backupFolder: "/backups/one") }
    #expect(runner.invocations[2].erasePhone == "PHONE-1")
    #expect(model.content.steps.first == "Open **Phone Shade** to finish.")
    #expect(model.content.steps.contains { $0.contains("Find My") }, "the end says to switch Find My back on, without relying on memory")

    // The backup that is still here is named, with a way to see it and a way to remove it.
    #expect(model.content.notes.contains { $0.contains("Keep your backup") && !$0.contains("/backups/one") })
    #expect(model.content.reveal?.folder == "/backups/one")
    #expect(model.content.secondary?.action == .removeCopy)

    model.send(.removeCopy)
    await settle(model) { model.screen == .done(.fullSetupOn, backupFolder: nil) }
    #expect(model.screen == .done(.fullSetupOn, backupFolder: nil))
    #expect(model.content.reveal == nil && model.content.secondary == nil)
    #expect(runner.invocations[3].arguments == ["remove-copies"])
}

@MainActor
@Test func aSetupStartedBeforeStillOpensOnWhatItIsAndAsksAboutFindMyOnlyAfterStart() async {
    // The command remembers an earlier Start, so its first word is about Find My.
    let runner = ScriptedRunner([
        paused("find_my_on"),
        paused("find_my_on"),
        paused("battery_low", retry: 60),
    ])
    let model = SetupModel(runner: runner, pause: { _ in })
    model.begin()
    await settle(model) { model.screen == .welcome(.thisMac) }
    #expect(model.screen == .welcome(.thisMac))
    model.send(.showPlan)
    #expect(model.screen == .plan(.thisMac))
    #expect(runner.invocations.count == 1, "nothing runs while the person reads")

    model.send(.start)
    await settle(model) { model.screen == .blocked(.findMyOn()) }
    #expect(model.screen == .blocked(.findMyOn()))
    #expect(runner.invocations[1].begin)

    // Before Start, a wait the command asks for is not retried behind the opening screens.
    let waiting = ScriptedRunner([paused("battery_low", retry: 60), paused("confirm_erase", step: "erase")])
    let reading = SetupModel(runner: waiting, pause: { _ in })
    reading.begin()
    await settle(reading) { reading.screen == .welcome(.thisMac) }
    await settle(reading) { waiting.invocations.count > 1 }
    #expect(reading.screen == .welcome(.thisMac))
    #expect(waiting.invocations.count == 1)
}

@MainActor
@Test func waitsTheCommandAsksForAreRetriedWithoutEverRepeatingAnAnswer() async {
    let runner = ScriptedRunner([
        paused("phone_not_connected", step: "connect", retry: 3),
        paused("ready_to_begin"),
        paused("find_my_unknown"),
        paused("backup_not_protected", step: "backup"),
        paused("phone_not_connected", step: "backup", retry: 3),
        paused("confirm_erase", step: "erase"),
    ])
    let model = SetupModel(runner: runner, pause: { _ in })
    model.begin()
    await settle(model) { model.screen == .welcome(.thisMac) }
    #expect(runner.invocations.count == 2, "the unplugged pause was retried by itself")
    model.send(.showPlan)
    model.send(.start)
    await settle(model) { model.screen == .blocked(.findMyCannotBeChecked) }
    #expect(model.screen == .blocked(.findMyCannotBeChecked))

    model.send(.findMyIsOff)
    await settle(model) { model.screen == .password(.choose) }
    #expect(runner.invocations[3].findMyIsOff)

    model.send(.submitPassword, typed: "")
    #expect(runner.invocations.count == 4, "an empty password is not sent")
    model.send(.submitPassword, typed: "new pass")
    await settle(model) { model.screen == .confirmErase(phoneName: "Sam's iPhone", copy: .thisMac, backupFolder: nil) }
    #expect(runner.invocations[4].passwordIsNew && runner.invocations[4].password == "new pass")
    // The automatic retry carries the password, no longer as new, and never an erase.
    #expect(runner.invocations[5].password == "new pass")
    #expect(!runner.invocations[5].passwordIsNew)
    #expect(!runner.invocations[5].findMyIsOff)
    #expect(runner.invocations.allSatisfy { $0.erasePhone == nil })
}

@MainActor
@Test func aMissingOrSilentCommandIsShownAsAStop() async {
    let missing = SetupModel(runner: nil)
    missing.begin()
    #expect(missing.screen == .stopped(.commandMissing))

    let silent = SetupModel(runner: ScriptedRunner([[]]), pause: { _ in })
    silent.begin()
    await settle(silent) { if case .stopped = silent.screen { true } else { false } }
    #expect(silent.screen == .stopped(.failed("no result")))

    struct Broken: SetupRunning {
        func run(_ invocation: Invocation) -> AsyncThrowingStream<SetupEvent, Error> {
            AsyncThrowingStream { $0.finish(throwing: CocoaError(.fileNoSuchFile)) }
        }
    }
    let broken = SetupModel(runner: Broken(), pause: { _ in })
    broken.begin()
    await settle(broken) { if case .stopped = broken.screen { true } else { false } }
    #expect({ if case .stopped(.failed) = broken.screen { true } else { false } }())
}

/// Runs the real command (built from ../core) against its pretend phone.
/// Set PHONESHADE_SETUP_CLI to its path; `helper/build.sh` does.
@MainActor
@Test(.enabled(if: ProcessInfo.processInfo.environment["PHONESHADE_SETUP_CLI"] != nil))
func fullSetupThroughTheRealCommand() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("phoneshade-setup-test-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cli = URL(fileURLWithPath: ProcessInfo.processInfo.environment["PHONESHADE_SETUP_CLI"]!)
    let runner = ProcessRunner(command: cli, extraArguments: ["--device", "fake", "--state-dir", dir.path])
    let model = SetupModel(runner: runner)

    func wait(for screen: Screen) async throws {
        for _ in 0..<600 where model.screen != screen { try await Task.sleep(for: .milliseconds(100)) }
        #expect(model.screen == screen)
    }
    model.begin()
    try await wait(for: .welcome(.thisMac))
    model.send(.showPlan)
    #expect(model.screen == .plan(.thisMac))
    model.send(.start)
    try await wait(for: .askSettings)
    model.send(.iPhoneIsReady)
    try await wait(for: .password(.choose))
    model.send(.submitPassword, typed: "a password")
    // The real command says where on this Mac the backup is.
    func atTheProtectScreen() -> Bool {
        if case .confirmErase("Sam's iPhone", .thisMac, let folder?, _) = model.screen { return folder.hasPrefix(dir.path) }
        return false
    }
    for _ in 0..<600 where !atTheProtectScreen() { try await Task.sleep(for: .milliseconds(100)) }
    #expect(atTheProtectScreen())
    model.send(.erase)
    func doneWithTheBackupHere() -> Bool {
        if case .done(.fullSetupOn, let folder?, _) = model.screen { return folder.hasPrefix(dir.path) }
        return false
    }
    for _ in 0..<600 where !doneWithTheBackupHere() { try await Task.sleep(for: .milliseconds(100)) }
    #expect(doneWithTheBackupHere())
    model.send(.removeCopy)
    // The real command remembers the answer to the end.
    try await wait(for: .done(.fullSetupOn, backupFolder: nil, switchBackOn: .init()))
}

@Test func aRunStoppedBeforeItStartsLeavesNoCommandRunning() async throws {
    let script = FileManager.default.temporaryDirectory.appendingPathComponent("phoneshade-stub-\(UUID().uuidString).sh")
    try "#!/bin/sh\nsleep 30\n".write(to: script, atomically: true, encoding: .utf8)
    try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
    defer { try? FileManager.default.removeItem(at: script) }

    let runner = ProcessRunner(command: script)
    // Stop listening at once, many times over, to hit the instant before launch.
    for _ in 0..<50 {
        let task = Task { for try await _ in runner.run(Invocation()) {} }
        task.cancel()
        _ = await task.result
    }
    try await Task.sleep(for: .milliseconds(300))
    let stillRunning = Process()
    stillRunning.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
    stillRunning.arguments = ["-f", script.lastPathComponent]
    stillRunning.standardOutput = Pipe()
    try stillRunning.run()
    stillRunning.waitUntilExit()
    #expect(stillRunning.terminationStatus != 0, "a command was left running after its listener went away")
}

@Test func theWelcomeIsShownOnceAndSaysWhatFullSetupGivesAndCosts() {
    var reducer = ScreenReducer()
    let ready = SetupEvent(type: "paused", method: "icloud", pause: .init(reason: "ready_to_begin", step: "check"))
    #expect(reducer.screen(after: ready) == .welcome(.iCloud))
    #expect(reducer.leaveWelcome() == .plan(.iCloud))
    #expect(reducer.screen(after: ready) == .plan(.iCloud), "choosing where the copy goes does not bring the welcome back")

    let content = Content(for: .welcome(.thisMac))
    #expect(content.points.count >= 3)
    #expect(content.primary?.action == .showPlan)

    // The plan says what it costs before the person starts, set apart from the small print.
    let plan = Content(for: .plan(.thisMac))
    #expect(plan.steps.count == 4)
    let costs: String = (plan.cautions?.items ?? []).joined(separator: " ")
    #expect(costs.contains("Wallet"))
    #expect(costs.contains("banking"))
    #expect(costs.contains("Find My"))
    // Calmly: what changes is named, with no picture of somebody making off with the phone.
    #expect(!costs.contains("someone"))
    // What to have to hand is said up front, wherever the backup is kept.
    for place in [CopyPlace.thisMac, .iCloud] {
        let needs = (Content(for: .plan(place)).cautions?.items ?? []).joined(separator: " ")
        #expect(Content(for: .plan(place)).cautions?.heading.contains("connected by cable") == true)
        #expect(!needs.contains("hours"))
    }
    #expect(plan.notes.isEmpty, "nothing on this screen is small print")
}

@MainActor
@Test func theIPhoneIsMadeReadyInPhoneShadeAndTheMacOnlyAsksThatItWas() async {
    let runner = ScriptedRunner([
        paused("ready_to_begin"),
        paused("ask_phone_settings"),
        paused("find_my_on").map { var e = $0; e.switchedOff = .init(findMy: true); return e },
        [SetupEvent(type: "finished", outcome: "supervised", switchedOff: .init(findMy: true))],
    ])
    let model = SetupModel(runner: runner, pause: { _ in })
    model.begin()
    await settle(model) { model.screen == .welcome(.thisMac) }
    model.send(.showPlan)
    model.send(.start)
    await settle(model) { model.screen == .askSettings }
    // The way to Get ready in Phone Shade, and one button: nothing to tick here.
    let handOver = model.content
    #expect(handOver.steps.joined().contains("Advanced protection") && handOver.steps.joined().contains("Get this iPhone ready"))
    #expect(handOver.primary?.label == "Check my iPhone")
    #expect(handOver.agreement == nil)

    model.send(.iPhoneIsReady)
    // Find My is still read over the cable, whatever was said on the iPhone.
    await settle(model) { model.screen == .blocked(.findMyOn()) }
    #expect(runner.invocations.last?.arguments == ["run", "--answer-settings"])
    #expect(model.content.paragraphs[0].contains("Get this iPhone ready"))

    model.send(.tryAgain)
    await settle(model) { if case .done = model.screen { true } else { false } }
    // What to switch back on is Phone Shade's to list, on the iPhone.
    #expect(model.content.steps.count == 3)
    #expect(model.content.steps[1].contains("Phone Shade takes you to each setting"))
}

@Test func aSetupThatAskedOnTheMacStillShowsItsOwnScreens() {
    // Runs begun with an earlier version, which ticked settings on the Mac, keep their pauses.
    #expect(Content(for: .blocked(.lockdownModeOn)).primary?.action == .lockdownModeIsOff)
    #expect(Content(for: .blocked(.findMyOn(stolenDeviceProtection: true))).steps.count == 2)
    // The iPhone has no record of what such a run switched off, so the end still names it, in order.
    let end = Content(for: .done(.fullSetupOn, backupFolder: nil, switchBackOn: .init(findMy: true, stolenDeviceProtection: true, lockdownMode: true)))
    #expect(end.paragraphs[0].contains("Five steps remain"))
    let order = ["Find My", "Face ID again", "Stolen Device Protection back on", "Lockdown Mode back on"].map { phrase in end.steps.firstIndex { $0.contains(phrase) } ?? -1 }
    #expect(order == order.sorted() && !order.contains(-1))
}

@MainActor
@Test func theScreensAlreadyPassedCanBeReadAgainWithoutAskingTheCommandTwice() async {
    let asked = SetupEvent.SwitchedOff(findMy: false)
    let runner = ScriptedRunner([
        paused("ready_to_begin"),
        paused("ask_phone_settings"),
        paused("backup_password_needed", step: "backup").map { var e = $0; e.switchedOff = asked; return e },
        paused("confirm_erase", step: "erase").map { var e = $0; e.switchedOff = asked; return e },
        [SetupEvent(type: "step_started", step: "supervise")],
    ])
    let model = SetupModel(runner: runner, pause: { _ in })
    model.begin()
    await settle(model) { model.screen == .welcome(.thisMac) }
    #expect(!model.canGoBack && !model.canGoForward, "there is nothing behind the first screen")
    // A screen that can come before anything was read has nothing behind it.
    let unread = SetupModel(runner: ScriptedRunner([paused("phone_not_connected", step: "connect")]), pause: { _ in })
    unread.begin()
    await settle(unread) { unread.screen == .connect(.notConnected) }
    #expect(!unread.canGoBack)
    // A plan gone back to can't move the backup: that is settled from where the setup is.
    #expect(Content(for: .plan(.iCloud), passed: true).secondary == nil && Content(for: .plan(.iCloud)).secondary != nil)
    model.send(.showPlan)
    #expect(model.canGoBack)
    model.send(.back)
    #expect(model.screen == .welcome(.thisMac) && model.canGoForward && !model.canGoBack)
    model.send(.showPlan)
    #expect(model.screen == .plan(.thisMac))
    #expect(model.content.primary?.label == "Check my iPhone")

    model.send(.start)
    await settle(model) { model.screen == .askSettings }
    model.send(.iPhoneIsReady)
    await settle(model) { model.screen == .password(.enter) }
    let runs = runner.invocations.count

    // All the way back, and forward again by each screen's own button or by Forward.
    model.send(.back)
    #expect(model.screen == .askSettings)
    model.send(.back)
    #expect(model.screen == .plan(.thisMac))
    #expect(model.content.primary?.label == "Continue", "Start was pressed once; here it only goes on")
    model.send(.back)
    #expect(model.screen == .welcome(.thisMac) && !model.canGoBack)
    model.send(.back)
    #expect(model.screen == .welcome(.thisMac))
    model.send(.showPlan)
    model.send(.start)
    #expect(model.screen == .askSettings)
    model.send(.forward)
    #expect(model.screen == .password(.enter) && !model.canGoForward)
    model.send(.forward)
    #expect(model.screen == .password(.enter))
    #expect(runner.invocations.count == runs, "reading back asks nothing of the command")
    #expect(runner.invocations.filter(\.begin).count == 1)

    // An answer given from where the command is carries on from there.
    model.send(.back)
    model.send(.forward)
    model.send(.submitPassword, typed: "pw")
    await settle(model) { if case .confirmErase = model.screen { true } else { false } }
    #expect(model.canGoBack, "before the erase there is still a way back to read")

    // Once the iPhone is erased the only way is on.
    model.send(.back)
    #expect(model.screen == .askSettings)
    model.send(.forward)
    model.send(.erase)
    await settle(model) { model.screen == .working(.settingUp, fraction: nil) }
    #expect(!model.canGoBack && !model.canGoForward)
}

@MainActor
@Test func aForgottenBackupPasswordLeadsToICloudOnlyWhenThePersonSaysSo() async {
    let runner = ScriptedRunner([
        paused("backup_password_needed", step: "backup", method: "local"),
        [
            SetupEvent(type: "step_started", step: "backup", method: "icloud"),
            SetupEvent(type: "paused", step: "backup", method: "icloud", pause: .init(reason: "icloud_backup_stale", step: "backup")),
        ],
        paused("backup_password_needed", step: "backup", method: "local"),
    ])
    let model = SetupModel(runner: runner, pause: { _ in })
    model.begin()
    await settle(model) { model.screen == .password(.enter) }
    // It is said plainly which password this is, and that it is not one of the others.
    #expect(model.content.title == "Your iPhone already has a backup password")
    #expect(model.content.paragraphs.joined().contains("isn’t your passcode or your Apple Account password"))
    #expect(model.content.secondary?.action == .forgotPassword)

    model.send(.forgotPassword)
    #expect(model.screen == .password(.forgotten))
    #expect(runner.invocations.count == 1, "saying it is forgotten starts nothing")
    #expect(model.content.primary?.action == .useICloud)
    model.send(.enterPassword)
    #expect(model.screen == .password(.enter))

    model.send(.forgotPassword)
    model.send(.useICloud)
    await settle(model) { model.screen == .backUpToICloud }
    #expect(runner.invocations[1].method == "icloud" && runner.invocations[1].password == nil)
    // Nothing is being copied from here: the screen says what to tap and how to leave.
    #expect(model.content.steps.last == "Tap **Back Up Now**.")
    #expect(model.content.notes.contains { $0.contains("Cancel setup") })

    model.send(.keepCopyOnThisMac)
    await settle(model) { model.screen == .password(.enter) }
    #expect(runner.invocations[2].method == "local")
}

@Test func anICloudBackupIsNeverShownAsCopyingFromHere() {
    var reducer = ScreenReducer()
    #expect(reducer.screen(after: SetupEvent(type: "step_started", step: "backup", method: "icloud")) == .backUpToICloud)
    #expect(reducer.screen(after: SetupEvent(type: "progress", step: "backup", fraction: 0.2)) == .backUpToICloud)
    #expect(!reducer.pastErase)
    var local = ScreenReducer()
    #expect(local.screen(after: SetupEvent(type: "step_started", step: "backup", method: "local")) == .working(.copying, fraction: nil))
    #expect(local.screen(after: SetupEvent(type: "progress", step: "backup", fraction: 0.2)) == .working(.copying, fraction: 0.2))
    _ = local.screen(after: SetupEvent(type: "step_started", step: "supervise"))
    #expect(local.pastErase)
    // With iCloud Backup off there is a way to switch it on, and the Mac is still offered.
    let off = Content(for: .blocked(.iCloudBackupOff))
    #expect(off.paragraphs[0].contains("iCloud Backup") && off.primary?.action == .tryAgain && off.secondary?.action == .keepCopyOnThisMac)
}

@Test func theProtectScreenSaysWhenTheICloudBackupFinished() throws {
    // The command only reaches this pause with a backup it has confirmed, and says when it finished.
    var reducer = ScreenReducer()
    let line = #"{"v":1,"type":"paused","step":"erase","method":"icloud","pause":{"reason":"confirm_erase","step":"erase"},"backup":{"method":"icloud","cloud_backup_at":"2026-12-17T16:12:30.25-05:00","confirmed_at":"2026-12-17T16:20:00-05:00"}}"#
    let screen = try #require(reducer.screen(after: try JSONDecoder().decode(SetupEvent.self, from: Data(line.utf8))))
    guard case .confirmErase(_, .iCloud, nil, let at?) = screen else { Issue.record("no backup time on \(screen)"); return }
    #expect(abs(at.timeIntervalSince1970 - 1_797_541_950.25) < 1)
    let words = Content(for: screen).paragraphs[0]
    #expect(words.contains("finished an iCloud backup at") && words.contains(at.formatted(date: .omitted, time: .shortened)))
}

@MainActor
@Test func goingBackAndForwardNeverMovesTheSetupOn() async {
    // Waiting on an iCloud backup: however the person leafs about, only the command's own
    // word that a backup is confirmed shows the screen that asks about erasing.
    let asked = SetupEvent.SwitchedOff(findMy: false)
    let waiting: [SetupEvent] = [
        SetupEvent(type: "step_started", step: "backup", method: "icloud"),
        SetupEvent(type: "paused", step: "backup", method: "icloud", pause: .init(reason: "icloud_backup_stale", step: "backup"), switchedOff: asked),
    ]
    let runner = ScriptedRunner([waiting])
    let model = SetupModel(runner: runner, pause: { _ in })
    model.begin()
    await settle(model) { model.screen == .backUpToICloud }
    for _ in 0..<3 {
        while model.canGoBack { model.send(.back) }
        while model.canGoForward { model.send(.forward) }
        // The buttons of the screens gone back to only go forward again.
        model.send(.back); model.send(.iPhoneIsReady)
        model.send(.back); model.send(.back); model.send(.start)
        while model.canGoForward { model.send(.forward) }
        #expect(model.screen == .backUpToICloud)
    }
    await settle(model) { runner.invocations.count > 1 }
    #expect(runner.invocations.count == 1, "nothing was asked of the command")
}

@Test func aTurningRingAlwaysSaysWhatIsGoingOn() {
    // Every screen that only shows the ring while we work has lines to turn through, so
    // the person is never left watching a ring with no idea what it is doing.
    for work in [Screen.Work.checking, .copying, .erasing, .settingUp, .puttingBack, .restarting, .finishing] {
        let content = Content(for: .working(work, fraction: nil))
        #expect(content.progress == .waiting && (content.doing.count >= 3 || content.waitingFor?.contains("Hello") == true), "\(work) says nothing while it waits")
        #expect(Set(content.doing).count == content.doing.count)
    }
}

@Test func theSetupLogSitsBesideSavedProgress() {
    let support = URL(fileURLWithPath: "/Users/sam/Library/Application Support")
    #expect(SetupLog.url(environment: [:], applicationSupport: support).path == "/Users/sam/Library/Application Support/Phone Shade/Full Setup/setup.log")
    #expect(SetupLog.url(environment: ["PHONESHADE_SETUP_STATE_DIR": "/tmp/demo"], applicationSupport: support).path == "/tmp/demo/setup.log")
}

/// The first real restore ended with the iPhone on its Apple logo and this window saying
/// something had stopped.
@Test func anIPhoneRestartingAfterItsRestoreIsShownAsRestarting() throws {
    var reducer = ScreenReducer()
    let line = #"{"v":1,"type":"phone_restarting","step":"restore","method":"local"}"#
    let screen = reducer.screen(after: try JSONDecoder().decode(SetupEvent.self, from: Data(line.utf8)))
    #expect(screen == .working(.restarting, fraction: nil))
    let content = Content(for: screen!)
    #expect(content.title == "Your iPhone is restarting")
    #expect(content.primary == nil)
    #expect(CloseQuestion(for: screen!) != nil)
}

@Test func theRestoreScreenSaysHowLongAndWhatTheIPhoneShowsBeforeTheBarAppears() {
    let words = Content(for: .working(.puttingBack, fraction: nil)).paragraphs.joined(separator: " ")
    #expect(words.contains("10 to 30 minutes"))
    #expect(words.contains("Restore in Progress"))
}
