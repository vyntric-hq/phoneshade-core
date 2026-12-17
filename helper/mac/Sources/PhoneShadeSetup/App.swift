import AppKit
import FullSetupKit
import SetupUI
import SwiftUI

@main
struct PhoneShadeSetupApp: App {
    @NSApplicationDelegateAdaptor private var closeGuard: CloseGuard
    @State private var model = SetupModel(runner: ProcessRunner.locate())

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
                .onDisappear { model.stop() }
                .onChange(of: model.wantsToQuit) { _, quit in
                    if quit { NSApplication.shared.terminate(nil) }
                }
        }
        // The wall runs to the top of the window, under its buttons.
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentSize)
    }
}
