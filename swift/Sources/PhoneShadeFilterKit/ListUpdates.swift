import CryptoKit
import Foundation
import notify

/// The signed statement of which list files make up the block lists (docs/api.md, "Block
/// lists"). Built and signed by the daily workflow; the management server only relays it.
public struct ListManifest: Equatable, Sendable {
    public struct Entry: Codable, Equatable, Sendable {
        public var name: String
        public var sha256: String
        public var bytes: Int
        public var entries: Int

        /// The file a list is kept in, as `FilterFeature.listFileName` expects.
        public var fileName: String { "\(name).bin" }
    }

    /// The key every manifest must be signed with (base64 of the raw Ed25519 public key).
    /// Its private half is a secret of the public repository's workflow and never on a server.
    public static let publicKey = "k7AyUTT7kD2l9nDkwKxZscP58z+62sAYMx5zzzfDSgw="

    public var issuedAt: Date
    public var lists: [Entry]

    private struct Wire: Codable {
        var version: Int
        var issuedAt: String
        var lists: [Entry]
    }

    /// Reads a manifest only if `signature` is valid for exactly this text. Nil for anything
    /// else: a bad signature, a version this build doesn't know, or a shape it can't read.
    public static func verified(manifest: String, signature: String, publicKey: String = ListManifest.publicKey) -> ListManifest? {
        guard let key = Data(base64Encoded: publicKey).flatMap({ try? Curve25519.Signing.PublicKey(rawRepresentation: $0) }),
              let sig = Data(base64Encoded: signature),
              key.isValidSignature(sig, for: Data(manifest.utf8)),
              let wire = try? JSONDecoder().decode(Wire.self, from: Data(manifest.utf8)),
              wire.version == 1,
              let issuedAt = parseDate(wire.issuedAt),
              !wire.lists.isEmpty,
              wire.lists.allSatisfy({ isListName($0.name) && isSHA256($0.sha256) && $0.bytes > 0 && $0.entries >= 0 }),
              Set(wire.lists.map(\.name)).count == wire.lists.count
        else { return nil }
        return ListManifest(issuedAt: issuedAt, lists: wire.lists)
    }

    private static func parseDate(_ text: String) -> Date? {
        (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
            ?? (try? Date(text, strategy: .iso8601))
    }

    /// A list name becomes a file name, so it is held to lowercase letters and hyphens.
    static func isListName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 40 && name.utf8.allSatisfy { ($0 >= 97 && $0 <= 122) || $0 == 45 } && name.first != "-"
    }

    static func isSHA256(_ text: String) -> Bool {
        text.utf8.count == 64 && text.utf8.allSatisfy { ($0 >= 48 && $0 <= 57) || ($0 >= 97 && $0 <= 102) }
    }
}

/// Updated lists on disk, in a folder the app writes and the filter extension reads.
///
///     root/current.json            which set is in use, and when it was issued
///     root/<timestamp>/<name>.bin  one set, written whole before `current.json` points at it
///
/// A set is never changed after it is written, so the extension can keep its files mapped
/// while the app installs the next one.
public struct InstalledLists: Sendable {
    public struct Current: Codable, Equatable, Sendable {
        public var issuedAt: Date
        var folder: String
    }

    /// Posted (system-wide) after a new set is installed, so the extension loads it.
    public static let changedNotification = "app.phoneshade.ios.lists-changed"

    public let root: URL

    public init(root: URL) { self.root = root }

    /// The shared folder in the app group, or nil where the group isn't available.
    public static func appGroup() -> InstalledLists? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedFilterState.appGroupID)
            .map { InstalledLists(root: $0.appendingPathComponent("lists", isDirectory: true)) }
    }

    /// The set in use, if one was installed and its folder is still there.
    public var current: Current? {
        guard let data = try? Data(contentsOf: pointer),
              let current = try? JSONDecoder().decode(Current.self, from: data),
              // The folder name is read from disk, so it is held to the one shape `install` writes.
              current.folder.hasPrefix("set-"), current.folder.dropFirst(4).allSatisfy(\.isNumber), current.folder.count > 4,
              FileManager.default.fileExists(atPath: root.appendingPathComponent(current.folder).path)
        else { return nil }
        return current
    }

    /// Where the set in use keeps its files; nil when only the app's own lists exist.
    public var directory: URL? {
        current.map { root.appendingPathComponent($0.folder, isDirectory: true) }
    }

    /// The same, but only if the set is newer than the lists this build of the app shipped
    /// with: after an app update, an old download must not hide newer shipped lists.
    public func directory(newerThan shipped: Date?) -> URL? {
        guard let current, current.issuedAt > (shipped ?? .distantPast) else { return nil }
        return root.appendingPathComponent(current.folder, isDirectory: true)
    }

    /// Writes a whole set, points `current.json` at it, and removes older sets. Either the
    /// new set is in use afterwards or nothing changed.
    public func install(issuedAt: Date, files: [String: Data]) throws {
        let manager = FileManager.default
        try manager.createDirectory(at: root, withIntermediateDirectories: true)
        let folder = "set-\(Int(issuedAt.timeIntervalSince1970))"
        let staging = root.appendingPathComponent("\(folder).incoming", isDirectory: true)
        let final = root.appendingPathComponent(folder, isDirectory: true)
        try? manager.removeItem(at: staging)
        try manager.createDirectory(at: staging, withIntermediateDirectories: true)
        do {
            for (name, data) in files {
                try data.write(to: staging.appendingPathComponent(name, isDirectory: false))
            }
            try? manager.removeItem(at: final)
            try manager.moveItem(at: staging, to: final)
            try JSONEncoder().encode(Current(issuedAt: issuedAt, folder: folder)).write(to: pointer, options: .atomic)
        } catch {
            try? manager.removeItem(at: staging)
            throw error
        }
        for item in (try? manager.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        where item.lastPathComponent != folder && item.lastPathComponent != pointer.lastPathComponent {
            try? manager.removeItem(at: item)
        }
    }

    private var pointer: URL { root.appendingPathComponent("current.json", isDirectory: false) }

    /// Tells every process that a new set is installed.
    public static func announceChange() { notify_post(changedNotification) }

    /// Calls `handler` on `queue` each time a new set is installed. Keep the token for as
    /// long as the calls are wanted.
    public static func onChange(queue: DispatchQueue, _ handler: @escaping @Sendable () -> Void) -> Int32 {
        var token: Int32 = 0
        notify_register_dispatch(changedNotification, &token, queue) { _ in handler() }
        return token
    }
}

/// Fetches, checks and installs a newer set of lists. Everything that can be wrong with an
/// update ends in "keep what is in use": a filter with yesterday's lists is still a filter.
public struct ListUpdater: Sendable {
    public enum Outcome: Equatable, Sendable {
        case updated(issuedAt: Date)
        case upToDate
        /// The server has no lists to offer yet.
        case nothingPublished
        /// The update was fetched but not trusted; says which check, never any content.
        case refused(String)
        /// The network or the server didn't answer.
        case unreachable
    }

    /// One HTTP GET: the body and the status. Throws when there is no answer.
    public typealias Fetch = @Sendable (URL) async throws -> (Data, Int)

    /// No list may be larger than this, whatever a manifest says.
    public static let maxListBytes = 16 * 1024 * 1024

    let server: URL
    let store: InstalledLists
    /// The lists that came with the app: the floor an update is measured against.
    let bundled: URL?
    let publicKey: String
    /// When the shipped lists were built. Nothing older is installed, so a server can't hand
    /// a fresh install an old signed set.
    let shippedAt: Date?
    let now: Date
    let fetch: Fetch

    /// A manifest dated further ahead than this is refused: installed, it would outrank
    /// every honest update until that date.
    static let clockSlack: TimeInterval = 24 * 60 * 60

    public init(
        server: URL, store: InstalledLists, bundled: URL?, publicKey: String = ListManifest.publicKey,
        shippedAt: Date? = FilterRules.bundledListsBuiltAt, now: Date = .now, fetch: @escaping Fetch
    ) {
        self.server = server
        self.store = store
        self.bundled = bundled
        self.publicKey = publicKey
        self.shippedAt = shippedAt
        self.now = now
        self.fetch = fetch
    }

    public func run() async -> Outcome {
        struct Envelope: Decodable {
            var manifest: String
            var signature: String
        }
        guard let (body, status) = try? await fetch(server.appendingPathComponent("v1/filter-lists")) else { return .unreachable }
        if status == 404 { return .nothingPublished }
        guard status == 200, let envelope = try? JSONDecoder().decode(Envelope.self, from: body) else { return .unreachable }
        guard let manifest = ListManifest.verified(manifest: envelope.manifest, signature: envelope.signature, publicKey: publicKey) else {
            return .refused("signature")
        }
        guard manifest.issuedAt <= now.addingTimeInterval(Self.clockSlack) else { return .refused("dated in the future") }
        let current = store.current
        if let current, current.issuedAt >= manifest.issuedAt { return .upToDate }
        if let shippedAt, manifest.issuedAt <= shippedAt { return .upToDate }
        if let missing = bundledNames().first(where: { name in !manifest.lists.contains { $0.fileName == name } }) {
            return .refused("\(missing) is missing")
        }

        var files: [String: Data] = [:]
        for entry in manifest.lists {
            guard entry.bytes <= Self.maxListBytes else { return .refused("\(entry.name) is too large") }
            let data: Data
            if let kept = reusable(entry, from: store.directory) {
                data = kept
            } else {
                guard let (fetched, status) = try? await fetch(server.appendingPathComponent("v1/filter-lists/files/\(entry.sha256)")), status == 200 else {
                    return .unreachable
                }
                data = fetched
            }
            if let problem = Self.problem(with: data, for: entry, floor: bundledCount(entry.fileName)) { return .refused(problem) }
            files[entry.fileName] = data
        }
        do {
            try store.install(issuedAt: manifest.issuedAt, files: files)
        } catch {
            return .refused("couldn't be saved")
        }
        return .updated(issuedAt: manifest.issuedAt)
    }

    /// What is wrong with a fetched list, or nil when it is exactly what the manifest signed
    /// for and still looks like a list worth using.
    static func problem(with data: Data, for entry: ListManifest.Entry, floor: Int?) -> String? {
        guard data.count == entry.bytes else { return "\(entry.name) is the wrong size" }
        guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == entry.sha256 else { return "\(entry.name) doesn't match" }
        guard let list = try? Blocklist(data: data), list.count == entry.entries else { return "\(entry.name) can't be read" }
        // A list that lost most of its entries overnight is an upstream accident, not an update.
        // The allow list is exempt: it only ever makes the filter block less.
        if let floor, entry.fileName != FilterConfiguration.allowListFileName, list.count * 2 < floor { return "\(entry.name) shrank too far" }
        return nil
    }

    /// The same file from the set already installed, so an unchanged list isn't downloaded again.
    private func reusable(_ entry: ListManifest.Entry, from directory: URL?) -> Data? {
        guard let directory, let data = try? Data(contentsOf: directory.appendingPathComponent(entry.fileName), options: .alwaysMapped),
              data.count == entry.bytes,
              SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == entry.sha256
        else { return nil }
        return data
    }

    private func bundledNames() -> [String] {
        guard let bundled else { return [] }
        return ((try? FileManager.default.contentsOfDirectory(atPath: bundled.path)) ?? []).filter { $0.hasSuffix(".bin") }.sorted()
    }

    private func bundledCount(_ fileName: String) -> Int? {
        bundled.flatMap { try? Blocklist.load(contentsOf: $0.appendingPathComponent(fileName)) }?.count
    }
}
