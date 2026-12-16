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
    ("find my", .blocked(.findMyOn)),
    ("new password", .password(.choose)),
    ("protect, backup on this Mac", .confirmErase(
        phoneName: "Samantha’s iPhone 17 Pro Max", copy: .thisMac,
        backupFolder: "/Users/samantha/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C")),
    ("protect, iCloud", .confirmErase(phoneName: "Samantha’s iPhone 17 Pro Max", copy: .iCloud, backupFolder: nil)),
    ("restore on the phone", .restoreOnPhone(askPerson: true)),
    ("done, backup still here", .done(
        .fullSetupOn,
        backupFolder: "/Users/samantha/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C")),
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
