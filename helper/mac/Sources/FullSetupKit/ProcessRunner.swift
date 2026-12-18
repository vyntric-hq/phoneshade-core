import Foundation

/// Runs the bundled `phoneshade-setup` command as a child process.
public struct ProcessRunner: SetupRunning {
    public var command: URL
    /// Arguments added to every run (used to point a development build at a
    /// pretend phone).
    public var extraArguments: [String]

    public init(command: URL, extraArguments: [String] = []) {
        self.command = command
        self.extraArguments = extraArguments
    }

    /// Finds the command: inside the app, or where a developer says it is.
    ///
    /// A build made for customers (`release.sh` with a signing identity marks it
    /// `PSCustomerBuild`) ignores every override: any program running as the same person can
    /// set environment variables for apps, and this one is handed the backup password.
    public static func locate(bundle: Bundle = .main, environment: [String: String] = ProcessInfo.processInfo.environment) -> ProcessRunner? {
        let environment = (bundle.object(forInfoDictionaryKey: "PSCustomerBuild") as? Bool) == true ? [:] : environment
        var extra: [String] = []
        if let device = environment["PHONESHADE_SETUP_DEVICE"] { extra += ["--device", device] }
        if let scenario = environment["PHONESHADE_SETUP_SCENARIO"] { extra += ["--fake-scenario", scenario] }
        if let dir = environment["PHONESHADE_SETUP_STATE_DIR"] { extra += ["--state-dir", dir] }

        var candidates: [URL] = []
        if let path = environment["PHONESHADE_SETUP_CLI"] { candidates.append(URL(fileURLWithPath: path)) }
        if let url = bundle.url(forAuxiliaryExecutable: "phoneshade-setup") { candidates.append(url) }
        if let exe = bundle.executableURL { candidates.append(exe.deletingLastPathComponent().appendingPathComponent("phoneshade-setup")) }
        for url in candidates where FileManager.default.isExecutableFile(atPath: url.path) {
            return ProcessRunner(command: url, extraArguments: extra)
        }
        return nil
    }

    public func run(_ invocation: Invocation) -> AsyncThrowingStream<SetupEvent, Error> {
        let command = command
        let arguments = invocation.arguments + extraArguments
        let input = invocation.standardInput
        return AsyncThrowingStream { continuation in
            let child = Child()
            let task = Task.detached {
                do {
                    let process = child.process
                    let stdin = Pipe(), stdout = Pipe()
                    process.executableURL = command
                    process.arguments = arguments
                    process.standardInput = stdin
                    process.standardOutput = stdout
                    // Refuses to start if the shell has already stopped listening.
                    guard try child.start() else {
                        continuation.finish()
                        return
                    }
                    if let input {
                        try stdin.fileHandleForWriting.write(contentsOf: Data(input.utf8))
                    }
                    try stdin.fileHandleForWriting.close()
                    let decoder = JSONDecoder()
                    for try await line in stdout.fileHandleForReading.bytes.lines {
                        // Lines that are not events (there should be none) are skipped.
                        if let event = try? decoder.decode(SetupEvent.self, from: Data(line.utf8)) {
                            continuation.yield(event)
                        }
                    }
                    process.waitUntilExit()
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            // If the shell stops listening (the window closes), stop the
            // command. It records its place and can be run again.
            continuation.onTermination = { _ in
                child.stop()
                task.cancel()
            }
        }
    }
}

/// Where the command writes down each step it started and why each run stopped. It holds
/// the command's own codes: no phone name, no phone ID, no password.
public enum SetupLog {
    /// The log beside saved progress. A development build pointed at another folder
    /// logs there; a build made for customers ignores the override, as the command does.
    public static func url(bundle: Bundle = .main, environment: [String: String] = ProcessInfo.processInfo.environment,
                           applicationSupport: URL = URL.applicationSupportDirectory) -> URL {
        let customer = (bundle.object(forInfoDictionaryKey: "PSCustomerBuild") as? Bool) == true
        let folder = if !customer, let dir = environment["PHONESHADE_SETUP_STATE_DIR"] {
            URL(fileURLWithPath: dir)
        } else {
            applicationSupport.appendingPathComponent("Phone Shade/Full Setup")
        }
        return folder.appendingPathComponent("setup.log")
    }
}

/// Holds the child process so it can be stopped from another thread. Once
/// stopped it can no longer be started, so a window that closes in the instant
/// before launch does not leave a command running with nobody listening.
private final class Child: @unchecked Sendable {
    let process = Process()
    private let lock = NSLock()
    private var stopped = false

    /// Starts the process; false if `stop` got there first.
    func start() throws -> Bool {
        try lock.withLock {
            if stopped { return false }
            try process.run()
            return true
        }
    }

    func stop() {
        lock.withLock {
            stopped = true
            if process.isRunning { process.terminate() }
        }
    }
}
