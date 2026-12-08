// swift-tools-version: 6.0
import PackageDescription

// The Mac shell for Phone Shade's full setup. All decisions about the phone
// are made by the phoneshade-setup command (../core); this package turns its
// events into screens.
let package = Package(
    name: "PhoneShadeSetup",
    platforms: [.macOS(.v14)],
    targets: [
        // Everything but the pixels: events, the words, what each button sends.
        .target(name: "FullSetupKit"),
        .executableTarget(name: "PhoneShadeSetup", dependencies: ["FullSetupKit"]),
        .testTarget(name: "FullSetupKitTests", dependencies: ["FullSetupKit"]),
    ]
)
