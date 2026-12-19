import AppKit
import FullSetupKit
import SetupUI
import SwiftUI

// Draws the main screens of Phone Shade Setup to PNG files, light and dark, so the
// design can be looked over without a phone:
//
//   swift run SetupSnapshots <folder>
//
// Development only. build.sh and release.sh never copy this into the app.

let leafed: [String: Leaf] = [
    "password-enter": Leaf(back: true),
    "plan-mac": Leaf(back: true, forward: true),
    "confirm-erase": Leaf(back: true),
    "confirm-erase-icloud": Leaf(back: true),
    "icloud-backup": Leaf(back: true),
]

let screens: [(String, Screen)] = [
    ("password-enter", .password(.enter)),
    ("password-forgotten", .password(.forgotten)),
    ("password-wrong", .password(.wrong(copySafe: false))),
    ("icloud-off", .blocked(.iCloudBackupOff)),
    ("connect", .connect(.notConnected)),
    ("restarting", .connect(.restarting)),
    ("ask-settings", .askSettings),
    ("lockdown-mode", .blocked(.lockdownModeOn)),
    ("find-my", .blocked(.findMyOn())),
    ("find-my-sdp", .blocked(.findMyOn(stolenDeviceProtection: true))),
    ("welcome", .welcome(.thisMac)),
    ("plan-mac", .plan(.thisMac)),
    ("plan-icloud", .plan(.iCloud)),
    ("password-choose", .password(.choose)),
    ("copying", .working(.copying, fraction: 0.32)),
    ("icloud-backup", .backUpToICloud),
    ("confirm-erase", .confirmErase(phoneName: "Sam's iPhone", copy: .thisMac, backupFolder: "/tmp/backup")),
    ("confirm-erase-icloud", .confirmErase(phoneName: "Sam's iPhone", copy: .iCloud, backupFolder: nil, backedUpAt: Date())),
    ("erasing", .working(.erasing, fraction: nil)),
    ("putting-back", .working(.puttingBack, fraction: nil)),
    ("restarting-after-restore", .working(.restarting, fraction: nil)),
    ("restore-on-phone", .restoreOnPhone(askPerson: true)),
    ("finishing", .working(.finishing, fraction: nil)),
    ("problem", .problem(.copyIsSafe(.thisMac, during: .puttingBack))),
    ("done", .done(.fullSetupOn, backupFolder: NSHomeDirectory() + "/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C")),
    ("done-all-off", .done(.fullSetupOn, backupFolder: NSHomeDirectory() + "/Library/Application Support/Phone Shade/Full Setup/Copies/00008140-000A1C2E3F4B801C",
                           switchBackOn: .init(findMy: true, stolenDeviceProtection: true, lockdownMode: true))),
    ("did-not-stay", .done(.didNotStay, backupFolder: nil)),
]

@MainActor
func draw(_ screen: Screen, leaf: Leaf, dark: Bool, to url: URL) throws {
    let view = ScreenView(screen: screen, leaf: leaf) { _, _ in }
        .environment(\.colorScheme, dark ? .dark : .light)
    let host = NSHostingView(rootView: view)
    host.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    let window = NSWindow(contentRect: .zero, styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = host
    host.layoutSubtreeIfNeeded()
    let size = host.fittingSize
    window.setContentSize(size)
    host.frame = NSRect(origin: .zero, size: size)
    host.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: Date().addingTimeInterval(0.3))
    guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return }
    host.cacheDisplay(in: host.bounds, to: bitmap)
    guard let png = bitmap.representation(using: .png, properties: [:]) else { return }
    try png.write(to: url)
}

@MainActor
func main() throws {
    guard CommandLine.arguments.count == 2 else {
        FileHandle.standardError.write(Data("usage: SetupSnapshots <folder>\n".utf8))
        exit(64)
    }
    let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    _ = NSApplication.shared
    for (name, screen) in screens {
        for dark in [false, true] {
            try draw(screen, leaf: leafed[name] ?? Leaf(), dark: dark, to: folder.appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
        }
    }
    print("drawn: \(folder.path)")
}

try MainActor.assumeIsolated { try main() }
