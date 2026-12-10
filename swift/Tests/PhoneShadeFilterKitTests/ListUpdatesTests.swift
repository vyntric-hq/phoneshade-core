import CryptoKit
import Foundation
import Synchronization
import Testing
@testable import PhoneShadeFilterKit

/// A pretend management server: a signed manifest and the files it names, with a count of
/// what was asked for.
private final class FakeServer: Sendable {
    let key = Curve25519.Signing.PrivateKey()
    private let state = Mutex<(files: [String: Data], manifest: String?, signature: String?, asked: [String], down: Bool)>(([:], nil, nil, [], false))

    var publicKey: String { key.publicKey.rawRepresentation.base64EncodedString() }
    var asked: [String] { state.withLock { $0.asked } }

    static func sha(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    /// Publishes these lists as of `issuedAt`. `tamper` changes the manifest after signing.
    func publish(_ lists: [String: [String]], issuedAt: String, signedBy signer: Curve25519.Signing.PrivateKey? = nil, entriesClaim: Int? = nil) throws {
        var files: [String: Data] = [:]
        var entries: [[String: Any]] = []
        for (name, domains) in lists.sorted(by: { $0.key < $1.key }) {
            let data = Fixture.blocklist(domains)
            files[Self.sha(data)] = data
            entries.append(["name": name, "sha256": Self.sha(data), "bytes": data.count, "entries": entriesClaim ?? Set(domains).count])
        }
        let manifest = String(decoding: try JSONSerialization.data(withJSONObject: ["version": 1, "issuedAt": issuedAt, "lists": entries], options: [.sortedKeys]), as: UTF8.self)
        let signature = try (signer ?? key).signature(for: Data(manifest.utf8)).base64EncodedString()
        state.withLock { $0.files.merge(files) { _, new in new }; $0.manifest = manifest; $0.signature = signature }
    }

    func corrupt(_ sha: String, with data: Data) { state.withLock { $0.files[sha] = data } }
    func goDown() { state.withLock { $0.down = true } }

    var fetch: ListUpdater.Fetch {
        { [self] url in
            try state.withLock { s in
                s.asked.append(url.path)
                if s.down { throw URLError(.notConnectedToInternet) }
                if url.path == "/v1/filter-lists" {
                    guard let manifest = s.manifest, let signature = s.signature else { return (Data(), 404) }
                    return (try JSONSerialization.data(withJSONObject: ["manifest": manifest, "signature": signature]), 200)
                }
                guard let data = s.files[url.lastPathComponent] else { return (Data(), 404) }
                return (data, 200)
            }
        }
    }
}

@Suite("Block list updates")
struct ListUpdatesTests {
    private let server = FakeServer()

    private static let today = try! Date("2026-12-10T12:00:00Z", strategy: .iso8601)

    private func updater(store: InstalledLists, bundled: URL? = nil, shippedAt: Date? = nil) -> ListUpdater {
        ListUpdater(
            server: URL(string: "https://api.test")!, store: store, bundled: bundled, publicKey: server.publicKey,
            shippedAt: shippedAt, now: Self.today, fetch: server.fetch)
    }

    private func store() throws -> InstalledLists { InstalledLists(root: try Fixture.temporaryDirectory().appendingPathComponent("lists")) }

    @Test func installsASignedUpdateAndTheFilterUsesIt() async throws {
        let store = try store()
        #expect(await updater(store: store).run() == .nothingPublished)
        #expect(store.directory == nil)

        try server.publish(["allow": ["ok.example"], "trackers": ["tracker.example", "new-tracker.example"]], issuedAt: "2026-12-10T00:00:00.000Z")
        guard case .updated = await updater(store: store).run() else { Issue.record("expected an update"); return }
        let directory = try #require(store.directory)
        let rules = FilterRules.load(configuration: FilterConfiguration(features: [.trackers]), from: [directory]) { _ in }
        #expect(rules.verdict(for: Array("new-tracker.example".utf8), filteringSuspended: false).isBlock)

        #expect(await updater(store: store).run() == .upToDate)
    }

    @Test func downloadsOnlyWhatChanged() async throws {
        let store = try store()
        try server.publish(["allow": ["ok.example"], "trackers": ["a.example"]], issuedAt: "2026-12-10T00:00:00Z")
        _ = await updater(store: store).run()
        let before = server.asked.count
        try server.publish(["allow": ["ok.example"], "trackers": ["a.example", "b.example"]], issuedAt: "2026-12-11T00:00:00Z")
        guard case .updated = await updater(store: store).run() else { Issue.record("expected an update"); return }
        #expect(server.asked.count - before == 2, "the manifest and the one list that changed")
        #expect((try? FileManager.default.contentsOfDirectory(atPath: store.root.path))?.sorted().count == 2, "one set and the pointer; the old set is gone")
    }

    @Test func refusesAnythingNotSignedWithTheKey() async throws {
        let store = try store()
        try server.publish(["trackers": ["a.example"]], issuedAt: "2026-12-10T00:00:00Z", signedBy: Curve25519.Signing.PrivateKey())
        #expect(await updater(store: store).run() == .refused("signature"))
        #expect(store.directory == nil)
        #expect(ListManifest.verified(manifest: "{}", signature: "AAAA", publicKey: server.publicKey) == nil)
    }

    @Test func refusesAFileThatIsNotWhatWasSigned() async throws {
        let store = try store()
        try server.publish(["trackers": ["a.example"]], issuedAt: "2026-12-10T00:00:00Z")
        let honest = Fixture.blocklist(["a.example"])
        server.corrupt(FakeServer.sha(honest), with: Fixture.blocklist(["b.example"]))
        #expect(await updater(store: store).run() == .refused("trackers doesn't match"))
        server.corrupt(FakeServer.sha(honest), with: honest + Data([0]))
        #expect(await updater(store: store).run() == .refused("trackers is the wrong size"))
        #expect(store.directory == nil)
    }

    @Test func refusesAnUpdateThatDropsOrGutsAListTheAppShippedWith() async throws {
        let bundled = try Fixture.temporaryDirectory()
        try Fixture.blocklist(["ok.example"]).write(to: bundled.appendingPathComponent("allow.bin"))
        try Fixture.blocklist((0..<10).map { "t\($0).example" }).write(to: bundled.appendingPathComponent("trackers.bin"))
        let store = try store()

        try server.publish(["trackers": (0..<10).map { "t\($0).example" }], issuedAt: "2026-12-10T00:00:00Z")
        #expect(await updater(store: store, bundled: bundled).run() == .refused("allow.bin is missing"))

        try server.publish(["allow": [], "trackers": ["t0.example", "t1.example"]], issuedAt: "2026-12-11T00:00:00Z")
        #expect(await updater(store: store, bundled: bundled).run() == .refused("trackers shrank too far"))

        try server.publish(["allow": [], "trackers": (0..<6).map { "t\($0).example" }], issuedAt: "2026-12-11T06:00:00Z")
        guard case .updated = await updater(store: store, bundled: bundled).run() else { Issue.record("a smaller but plausible list is fine"); return }
    }

    @Test func keepsWhatIsInUseWhenTheServerCannotBeReachedOrGoesBackInTime() async throws {
        let store = try store()
        try server.publish(["trackers": ["a.example"]], issuedAt: "2026-12-10T00:00:00Z")
        _ = await updater(store: store).run()
        let inUse = store.current

        try server.publish(["trackers": ["old.example"]], issuedAt: "2026-12-01T00:00:00Z")
        #expect(await updater(store: store).run() == .upToDate, "an older manifest is never installed over a newer one")
        server.goDown()
        #expect(await updater(store: store).run() == .unreachable)
        #expect(store.current == inUse)
    }

    @Test func neverInstallsASetOlderThanTheAppsOwnOrDatedInTheFuture() async throws {
        let store = try store()
        let shipped = try Date("2026-12-08T00:00:00Z", strategy: .iso8601)
        try server.publish(["trackers": ["a.example"]], issuedAt: "2026-12-07T00:00:00Z")
        #expect(await updater(store: store, shippedAt: shipped).run() == .upToDate, "a server can't hand a fresh install an old signed set")
        #expect(store.directory == nil)

        try server.publish(["trackers": ["a.example"]], issuedAt: "2027-06-01T00:00:00Z")
        #expect(await updater(store: store, shippedAt: shipped).run() == .refused("dated in the future"))

        try server.publish(["trackers": ["a.example"]], issuedAt: "2026-12-09T00:00:00Z")
        guard case .updated = await updater(store: store, shippedAt: shipped).run() else { Issue.record("newer than shipped installs"); return }
        // The app is updated and now ships newer lists than the download: the download steps aside.
        #expect(store.directory(newerThan: shipped) != nil)
        #expect(store.directory(newerThan: Self.today) == nil)
    }

    @Test func theShippedListsSayWhenTheyWereBuilt() {
        #expect(FilterRules.bundledListsBuiltAt != nil)
    }

    @Test func aDamagedUpdateFallsBackToTheAppsOwnCopyOfThatList() throws {
        let bundled = try Fixture.temporaryDirectory()
        let updated = try Fixture.temporaryDirectory()
        try Fixture.blocklist(["old-tracker.example"]).write(to: bundled.appendingPathComponent("trackers.bin"))
        try Fixture.blocklist(["ad.example"]).write(to: bundled.appendingPathComponent("ads.bin"))
        try Data("damaged".utf8).write(to: updated.appendingPathComponent("trackers.bin"))
        try Fixture.blocklist(["new-ad.example"]).write(to: updated.appendingPathComponent("ads.bin"))

        var reports: [String] = []
        let rules = FilterRules.load(configuration: FilterConfiguration(features: [.trackers, .ads]), from: [updated, bundled]) { reports.append($0) }
        #expect(rules.verdict(for: Array("old-tracker.example".utf8), filteringSuspended: false).isBlock)
        #expect(rules.verdict(for: Array("new-ad.example".utf8), filteringSuspended: false).isBlock)
        #expect(reports.contains { $0.contains("trackers.bin couldn't be read") && $0.contains("trying the next copy") })
    }

    @Test func theKeyInTheAppIsAUsableEd25519Key() throws {
        let raw = try #require(Data(base64Encoded: ListManifest.publicKey))
        #expect(throws: Never.self) { try Curve25519.Signing.PublicKey(rawRepresentation: raw) }
    }
}
