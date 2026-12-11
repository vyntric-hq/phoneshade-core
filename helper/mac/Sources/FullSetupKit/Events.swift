import Foundation

/// One line of the command's report. Mirrors `setup.Event` in ../core; fields
/// this shell does not use are left out.
public struct SetupEvent: Decodable, Equatable, Sendable {
    public var type: String
    public var step: String?
    public var method: String?
    public var phone: Phone?
    public var fraction: Double?
    public var pause: Pause?
    public var outcome: String?
    public var backup: Backup?
    /// Set on `error` lines.
    public var message: String?
    public var busy: Bool?

    public struct Phone: Decodable, Equatable, Sendable {
        public var id: String
        public var name: String
        public var organization: String?

        public init(id: String, name: String, organization: String? = nil) {
            self.id = id; self.name = name; self.organization = organization
        }
    }

    public struct Pause: Decodable, Equatable, Sendable {
        public var reason: String
        public var step: String
        public var detail: String?
        public var retryAfterSeconds: Int?
        public var needBytes: UInt64?

        enum CodingKeys: String, CodingKey {
            case reason, step, detail
            case retryAfterSeconds = "retry_after_seconds"
            case needBytes = "need_bytes"
        }

        public init(reason: String, step: String, detail: String? = nil, retryAfterSeconds: Int? = nil, needBytes: UInt64? = nil) {
            self.reason = reason; self.step = step; self.detail = detail
            self.retryAfterSeconds = retryAfterSeconds; self.needBytes = needBytes
        }
    }

    public struct Backup: Decodable, Equatable, Sendable {
        public struct Local: Decodable, Equatable, Sendable {
            /// The folder on this Mac that holds the backup.
            public var dir: String
        }

        public var method: String
        public var local: Local?

        public init(method: String, folder: String? = nil) {
            self.method = method
            self.local = folder.map(Local.init(dir:))
        }
    }

    public init(type: String, step: String? = nil, method: String? = nil, phone: Phone? = nil,
                fraction: Double? = nil, pause: Pause? = nil, outcome: String? = nil,
                backup: Backup? = nil, message: String? = nil, busy: Bool? = nil) {
        self.type = type; self.step = step; self.method = method; self.phone = phone
        self.fraction = fraction; self.pause = pause; self.outcome = outcome
        self.backup = backup; self.message = message; self.busy = busy
    }
}

/// What the shell asks the command to do on one run. The command decides
/// whether any of it is allowed.
public struct Invocation: Equatable, Sendable {
    public enum Command: String, Sendable { case run, removeCopies = "remove-copies" }

    public var command: Command = .run
    public var begin = false
    public var method: String?
    public var findMyIsOff = false
    public var restoredOnPhone = false
    /// The ID of the phone the person has agreed to erase.
    public var erasePhone: String?
    public var password: String?
    public var passwordIsNew = false

    public init() {}

    /// Command-line arguments. The password is never among them.
    public var arguments: [String] {
        var args = [command.rawValue]
        guard command == .run else { return args }
        if begin { args.append("--begin") }
        if let method { args += ["--method", method] }
        if findMyIsOff { args.append("--find-my-is-off") }
        if restoredOnPhone { args.append("--restored-on-phone") }
        if let erasePhone { args += ["--erase-phone", erasePhone] }
        if password != nil {
            args.append("--password-stdin")
            if passwordIsNew { args.append("--set-password") }
        }
        return args
    }

    /// What is written to the command's standard input.
    public var standardInput: String? {
        guard command == .run, let password else { return nil }
        return password + "\n"
    }
}

/// Runs the command once and delivers its events in order. The stream ends
/// when the command exits and throws if it could not be started.
public protocol SetupRunning: Sendable {
    func run(_ invocation: Invocation) -> AsyncThrowingStream<SetupEvent, Error>
}
