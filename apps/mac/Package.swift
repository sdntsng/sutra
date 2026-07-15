// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "Sutrana",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "Sutrana", targets: ["Sutrana"])
    ],
    targets: [
        .executableTarget(
            name: "Sutrana",
            path: "Sources/Sutrana",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("Vision"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("AppKit"),
                .linkedLibrary("sqlite3")
            ]
        )
    ]
)
