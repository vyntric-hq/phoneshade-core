// swift-tools-version: 6.0
import PackageDescription

// The Mac shell for Phone Shade's advanced protection. All decisions about the phone
// are made by the phoneshade-setup command (../core); this package turns its
// events into screens.
let package = Package(
    name: "PhoneShadeSetup",
    platforms: [.macOS(.v14)],
    targets: [
        // Everything but the pixels: events, the words, what each button sends.
        .target(name: "FullSetupKit"),
        // The pixels: draws one screen from its words. Knows nothing about the command.
        .target(name: "SetupUI", dependencies: ["FullSetupKit"]),
        .executableTarget(name: "PhoneShadeSetup", dependencies: ["FullSetupKit", "SetupUI"]),
        // Development only, never shipped: draws every screen to a PNG so the
        // design can be looked over without a phone. See ../README.md.
        .executableTarget(name: "SetupSnapshots", dependencies: ["FullSetupKit", "SetupUI"]),
        .testTarget(name: "FullSetupKitTests", dependencies: ["FullSetupKit"]),
        .testTarget(name: "SetupUITests", dependencies: ["FullSetupKit", "SetupUI"]),
    ]
)
