import AppKit
import FullSetupKit
import SetupUI
import SwiftUI

@main
struct PhoneShadeSetupApp: App {
    @NSApplicationDelegateAdaptor private var closeGuard: CloseGuard
    @State private var model = SetupModel(runner: ProcessRunner.locate())
    @State private var awake = AwakeKeeper()

    var body: some Scene {
        Window("Phone Shade Setup", id: "setup") {
            SetupView(model: model)
                .ignoresSafeArea()
                .background(WindowReader {
                    // One size: the screens are written to fit it, and fill it.
                    $0.styleMask.remove(.resizable)
                    closeGuard.watch($0, model: model)
                })
                .onAppear {
                    // Launched from the command line during development, the
                    // process is not yet a regular app with a window in front.
                    NSApplication.shared.setActivationPolicy(.regular)
                    NSApplication.shared.activate()
                    model.begin()
                }
                .onDisappear {
                    model.stop()
                    awake.keep(false)
                }
                .onChange(of: model.keepsMacAwake, initial: true) { _, keep in awake.keep(keep) }
                .onChange(of: model.wantsToQuit) { _, quit in
                    if quit { NSApplication.shared.terminate(nil) }
                }
        }
        // The wall runs to the top of the window, under its buttons.
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentSize)
        .commands {
            // Help has one thing in it: the record of what setup did, for when something
            // stops and the person, or whoever is helping them, wants to know why.
            CommandGroup(replacing: .help) {
                Button("Show Setup Log") { SetupLogMenu.show() }
            }
        }
    }
}

/// Keeps the Mac from going to sleep by itself while setup is working on the phone. Closing
/// the lid still puts a Mac to sleep; the screens ask for it to stay open.
@MainActor
final class AwakeKeeper {
    private var activity: NSObjectProtocol?

    func keep(_ awake: Bool) {
        if awake, activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(
                options: [.idleSystemSleepDisabled, .idleDisplaySleepDisabled],
                reason: "Phone Shade Setup is working on an iPhone")
        } else if !awake, let held = activity {
            ProcessInfo.processInfo.endActivity(held)
            activity = nil
        }
    }
}

/// Shows the setup log in Finder, or its folder when nothing has been logged yet.
@MainActor
enum SetupLogMenu {
    static func show() {
        let log = SetupLog.url()
        if FileManager.default.fileExists(atPath: log.path) {
            NSWorkspace.shared.activateFileViewerSelecting([log])
            return
        }
        let folder = log.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        NSWorkspace.shared.open(folder)
    }
}
