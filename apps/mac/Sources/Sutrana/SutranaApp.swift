import AppKit
import SwiftUI

@main
struct SutranaMain {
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

    func applicationWillTerminate(_ notification: Notification) {
        AppState.shared.capture.stop()
        AppState.shared.memory.close()
    }
}
