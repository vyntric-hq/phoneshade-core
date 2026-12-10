import AppKit
import FullSetupKit
import SwiftUI

/// Asks before the window closes or the app quits part-way through. Whether
/// to ask, and the words, come from the model's `closeQuestion`; this only
/// shows them and passes the answer on.
@MainActor
final class CloseGuard: NSObject, NSApplicationDelegate {
    private var model: SetupModel?
    private weak var window: NSWindow?
    /// Closing the window quits the app, so one yes has to answer both.
    private var agreed = false

    /// Takes over the window's close button. The Close menu item and
    /// Command-W press that button, so they come through here too.
    func watch(_ window: NSWindow, model: SetupModel) {
        self.model = model
        guard self.window !== window, let button = window.standardWindowButton(.closeButton) else { return }
        self.window = window
        button.target = self
        button.action = #selector(closePressed)
    }

    @objc private func closePressed() {
        if mayClose() { window?.close() }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        mayClose() ? .terminateNow : .terminateCancel
    }

    private func mayClose() -> Bool {
        guard !agreed, let question = model?.closeQuestion else { return true }
        let alert = NSAlert()
        alert.messageText = question.title
        alert.informativeText = question.detail
        // The first button is the one Return presses.
        alert.addButton(withTitle: question.stay)
        alert.addButton(withTitle: question.close)
        agreed = alert.runModal() == .alertSecondButtonReturn
        return agreed
    }
}

/// Hands over the window SwiftUI made for this view, once there is one.
struct WindowReader: NSViewRepresentable {
    let found: @MainActor (NSWindow) -> Void

    func makeNSView(context: Context) -> NSView { Probe(found: found) }
    func updateNSView(_ view: NSView, context: Context) {}

    private final class Probe: NSView {
        let found: @MainActor (NSWindow) -> Void

        init(found: @escaping @MainActor (NSWindow) -> Void) {
            self.found = found
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("not loaded from a nib") }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { found(window) }
        }
    }
}
