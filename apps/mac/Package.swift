// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "Sutra",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .executable(name: "Sutra", targets: ["Sutra"])
    ],
    targets: [
        .executableTarget(
            name: "Sutra",
            path: "Sources/Sutra",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("Vision"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("AppKit"),
                .linkedFramework("ServiceManagement"),
                .linkedLibrary("sqlite3")
            ]
        ),
        .testTarget(name: "SutraTests", dependencies: ["Sutra"])
    ]
)
