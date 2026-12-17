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
