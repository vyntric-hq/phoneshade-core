// swift-tools-version: 6.0
//
// The auditable Swift parts of Phone Shade: the catalog every app screen describes, and the
// filtering logic the on-phone DNS proxy runs. Everything here is pure and tested with
// `swift test` on a Mac; the iPhone app and its extension are thin adapters around it.

import PackageDescription

let package = Package(
    name: "PhoneShadeCore",
    platforms: [.iOS("26.0"), .macOS(.v15)],
    products: [
        .library(name: "PhoneShadeCatalog", targets: ["PhoneShadeCatalog"]),
        .library(name: "PhoneShadeFilterKit", targets: ["PhoneShadeFilterKit"]),
    ],
    targets: [
        .target(
            name: "PhoneShadeCatalog",
            path: "swift/Sources/PhoneShadeCatalog",
            resources: [.copy("Resources/catalog.json")]
        ),
        .target(
            name: "PhoneShadeFilterKit",
            path: "swift/Sources/PhoneShadeFilterKit",
            // Copied as a folder so list files keep their names and stay memory-mappable. The
            // manifest records where each list came from and when they were built: an update
            // older than that is never used.
            resources: [.copy("Resources/lists"), .copy("Resources/lists-manifest.json")]
        ),
        .testTarget(
            name: "PhoneShadeCatalogTests",
            dependencies: ["PhoneShadeCatalog"],
            path: "swift/Tests/PhoneShadeCatalogTests"
        ),
        .testTarget(
            name: "PhoneShadeFilterKitTests",
            dependencies: ["PhoneShadeFilterKit"],
            path: "swift/Tests/PhoneShadeFilterKitTests"
        ),
    ]
)
