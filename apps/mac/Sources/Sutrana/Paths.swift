import Foundation

enum Paths {
    static var supportDir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return base.appendingPathComponent("Sutrana", isDirectory: true)
    }

    static var dbPath: URL {
        supportDir.appendingPathComponent("memory.db")
    }

    static var screenshotsDir: URL {
        supportDir.appendingPathComponent("screenshots", isDirectory: true)
    }

    static func ensureDirectories() {
        try? FileManager.default.createDirectory(at: supportDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: screenshotsDir, withIntermediateDirectories: true)
    }
}
