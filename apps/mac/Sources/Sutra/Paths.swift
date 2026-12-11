import Foundation

enum Paths {
    /// Same folder the MCP server reads. `SUTRA_DATA_DIR` overrides it on both sides.
    static var supportDir: URL {
        if let override = ProcessInfo.processInfo.environment["SUTRA_DATA_DIR"]?
            .trimmingCharacters(in: .whitespacesAndNewlines), !override.isEmpty {
            return URL(fileURLWithPath: override, isDirectory: true)
        }
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return base.appendingPathComponent("Sutra", isDirectory: true)
    }

    static var dbPath: URL {
        supportDir.appendingPathComponent("memory.db")
    }

    static var providersConfigPath: URL {
        supportDir.appendingPathComponent("providers.json")
    }

    static var screenshotsDir: URL {
        supportDir.appendingPathComponent("screenshots", isDirectory: true)
    }

    static var diagnosticsPath: URL {
        supportDir.appendingPathComponent("diagnostics.log")
    }

    static func ensureDirectories() {
        try? FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: screenshotsDir, withIntermediateDirectories: true)
    }

    /// True only for files inside our own screenshots folder. Paths come back
    /// out of the database, so never delete or open anything that is not ours.
    static func isScreenshot(_ path: String) -> Bool {
        let root = screenshotsDir.resolvingSymlinksInPath().standardizedFileURL.path + "/"
        return URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path.hasPrefix(root)
    }
}
