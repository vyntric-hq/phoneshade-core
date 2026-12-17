import AppKit
import FullSetupKit
import SwiftUI
import Testing
@testable import SetupUI

// The window keeps one height and its buttons sit at the bottom of it. Words that
// outgrow the window would scroll, which is a safety net and not a design: every
// screen is written to fit. These are the screens with the most to say.
private let fullestScreens: [(String, Screen)] = [
    ("welcome", .welcome(.thisMac)),
    ("plan, backup on this Mac", .plan(.thisMac)),
    ("plan, iCloud", .plan(.iCloud)),
    ("getting the iPhone ready", .askSettings),
    ("lockdown mode", .blocked(.lockdownModeOn)),
    ("find my", .blocked(.findMyOn())),
    ("find my, after stolen device protection", .blocked(.findMyOn(stolenDeviceProtection: true))),
    ("new password", .password(.choose)),
    ("the password it already has", .password(.enter)),
    ("password not remembered", .password(.forgotten)),
    ("iCloud backup, started on the iPhone", .backUpToICloud),
    ("iCloud Backup off", .blocked(.iCloudBackupOff)),
    ("backing up", .working(.copying, fraction: 0.3)),
    ("protect, backup on this Mac", .confirmErase(
        phoneName: "Samantha’s iPhone 17 Pro Max", copy: .thisMac,
        backupFolder: "/Users/samantha/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C")),
    ("protect, iCloud", .confirmErase(phoneName: "Samantha’s iPhone 17 Pro Max", copy: .iCloud, backupFolder: nil)),
    ("restore on the phone", .restoreOnPhone(askPerson: true)),
    ("done, backup still here", .done(
        .fullSetupOn,
        backupFolder: "/Users/samantha/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C")),
    ("done, everything to switch back on", .done(
        .fullSetupOn,
        backupFolder: "/Users/samantha/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C",
        switchBackOn: .init(findMy: true, stolenDeviceProtection: true, lockdownMode: true))),
    ("did not stay, everything to switch back on", .done(
        .didNotStay,
        backupFolder: "/Users/samantha/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C",
        switchBackOn: .init(findMy: true, stolenDeviceProtection: true, lockdownMode: true))),
    ("did not stay", .done(
        .didNotStay,
        backupFolder: "/Users/samantha/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C")),
]

@MainActor
@Test func everyScreenFitsTheWindowWithItsButtonsInView() {
    _ = NSApplication.shared
    for (name, screen) in fullestScreens {
        let host = NSHostingView(rootView: ScreenView(screen: screen, scrolls: false) { _, _ in })
        host.layoutSubtreeIfNeeded()
        let height = host.fittingSize.height
        #expect(height <= Layout.windowHeight, "\(name) needs \(Int(height)) points of a \(Int(Layout.windowHeight))-point window; shorten its words")
    }
}

// The window hides its title bar and the picture runs to its top edge. The screen has to
// fill the whole window, title bar included: a screen held to a fixed height leaves a
// strip of bare window along the bottom.
@MainActor
@Test func theScreenFillsTheWindowEdgeToEdge() throws {
    _ = NSApplication.shared
    // As the app shows it: under the title bar, in a window that is the screen's height plus the bar's.
    let host = NSHostingView(rootView: SetupView(model: SetupModel(runner: nil)).ignoresSafeArea().environment(\.colorScheme, .light))
    let window = NSWindow(contentRect: .zero, styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
    window.titlebarAppearsTransparent = true
    window.contentView = host
    let bar = window.frame.height - window.contentLayoutRect.height
    window.setContentSize(NSSize(width: host.fittingSize.width, height: Layout.windowHeight + max(bar, 28)))
    host.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: Date().addingTimeInterval(0.2))
    let bounds = host.bounds
    let bitmap = try #require(host.bitmapImageRepForCachingDisplay(in: bounds))
    host.cacheDisplay(in: bounds, to: bitmap)
    // The same column, right of the picture and clear of any words: near the bottom edge and near the top.
    let x = bitmap.pixelsWide - 4
    let bottom = try #require(bitmap.colorAt(x: x, y: bitmap.pixelsHigh - 3))
    let top = try #require(bitmap.colorAt(x: x, y: 3))
    #expect(bottom.alphaComponent > 0.99, "the bottom edge of the window is not drawn")
    #expect(abs(bottom.redComponent - top.redComponent) < 0.02 && abs(bottom.blueComponent - top.blueComponent) < 0.02,
            "the bottom edge is not the screen’s own background")
}
