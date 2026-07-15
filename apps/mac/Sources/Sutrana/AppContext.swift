import AppKit
import ApplicationServices

struct FrontAppContext {
    var appId: String?
    var windowTitle: String?
    var url: String?
}

enum AppContext {
    static func frontmost() -> FrontAppContext {
        let app = NSWorkspace.shared.frontmostApplication
        let appId = app?.bundleIdentifier
        let title = frontWindowTitle()
        let url = browserURL(for: appId)
        return FrontAppContext(appId: appId, windowTitle: title, url: url)
    }

    private static func frontWindowTitle() -> String? {
        let system = AXUIElementCreateSystemWide()
        var focusedApp: CFTypeRef?
        guard AXUIElementCopyAttributeValue(system, kAXFocusedApplicationAttribute as CFString, &focusedApp) == .success,
              let focusedApp else { return nil }
        let appEl = focusedApp as! AXUIElement
        var window: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &window) == .success,
              let window else { return nil }
        let winEl = window as! AXUIElement
        var title: CFTypeRef?
        guard AXUIElementCopyAttributeValue(winEl, kAXTitleAttribute as CFString, &title) == .success else { return nil }
        return title as? String
    }

    private static func browserURL(for bundleId: String?) -> String? {
        guard let bundleId else { return nil }
        let script: String?
        switch bundleId {
        case "com.apple.Safari":
            script = "tell application \"Safari\" to get URL of current tab of front window"
        case "com.google.Chrome":
            script = "tell application \"Google Chrome\" to get URL of active tab of front window"
        case "company.thebrowser.Browser":
            script = "tell application \"Arc\" to get URL of active tab of front window"
        case "com.microsoft.edgemac":
            script = "tell application \"Microsoft Edge\" to get URL of active tab of front window"
        default:
            script = nil
        }
        guard let script else { return nil }
        var error: NSDictionary?
        if let appleScript = NSAppleScript(source: script) {
            let result = appleScript.executeAndReturnError(&error)
            if error == nil {
                return result.stringValue
            }
        }
        return nil
    }
}
