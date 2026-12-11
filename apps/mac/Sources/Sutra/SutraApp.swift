import AppKit
import SwiftUI

@main
struct SutraMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.accessory)
        app.run()
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusController: StatusBarController?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let appState = AppState.shared
        Paths.ensureDirectories()
        appState.memory.migrate()
        statusController = StatusBarController(appState: appState)
        appState.bootstrap()
    }

    /// `sutra://event/<id>` links.
    func application(_ application: NSApplication, open urls: [URL]) {
        for url in urls {
            AppState.shared.open(url: url)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        AppState.shared.capture.stop()
        AppState.shared.memory.close()
    }
}
