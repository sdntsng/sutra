import AppKit
import ApplicationServices
import CoreGraphics

struct FrontAppContext {
    var appId: String?
    var windowTitle: String?
    var url: String?
    /// The browser window is a private/incognito one (where we can tell).
    var isPrivateBrowsing: Bool
    /// The display that has keyboard focus.
    var displayID: CGDirectDisplayID?

    /// Changes whenever the user is looking at something different.
    var key: String {
        "\(appId ?? "")|\(windowTitle ?? "")|\(url ?? "")"
    }
}

/// Everything here talks to AppKit, Accessibility or AppleScript, so it stays
/// on the main thread (NSAppleScript in particular is not thread-safe).
@MainActor
enum AppContext {
    private static var scripts: [String: NSAppleScript] = [:]

    static func frontmost() -> FrontAppContext {
        let app = NSWorkspace.shared.frontmostApplication
        let appId = app?.bundleIdentifier
        let title = axWindowTitle() ?? windowListTitle(pid: app?.processIdentifier)
        let screenNumber = NSScreen.main?.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
        return FrontAppContext(
            appId: appId,
            windowTitle: title,
            url: browserURL(for: appId),
            isPrivateBrowsing: isPrivateBrowsing(appId),
            displayID: screenNumber?.uint32Value
        )
    }

    /// Needs the Accessibility permission.
    private static func axWindowTitle() -> String? {
        guard AXIsProcessTrusted() else { return nil }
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
        let text = title as? String
        return (text?.isEmpty ?? true) ? nil : text
    }

    /// Fallback that only needs Screen Recording, which capture requires anyway.
    private static func windowListTitle(pid: pid_t?) -> String? {
        guard let pid else { return nil }
        let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
        guard let windows = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        for window in windows {
            guard (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid,
                  (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  let name = window[kCGWindowName as String] as? String,
                  !name.isEmpty
            else { continue }
            return name // the list is front-to-back, so this is the front window
        }
        return nil
    }

    private static func browserURL(for bundleId: String?) -> String? {
        guard let bundleId else { return nil }
        let command: String
        switch bundleId {
        case "com.apple.Safari":
            command = "tell application \"Safari\" to get URL of current tab of front window"
        case "com.google.Chrome":
            command = "tell application \"Google Chrome\" to get URL of active tab of front window"
        case "com.brave.Browser":
            command = "tell application \"Brave Browser\" to get URL of active tab of front window"
        case "company.thebrowser.Browser":
            command = "tell application \"Arc\" to get URL of active tab of front window"
        case "com.microsoft.edgemac":
            command = "tell application \"Microsoft Edge\" to get URL of active tab of front window"
        default:
            return nil
        }
        let value = run(command, cacheKey: "url:\(bundleId)")
        return (value?.isEmpty ?? true) ? nil : value
    }

    /// Chrome and Brave expose the window mode. Safari, Arc and Firefox do not,
    /// so their private windows cannot be detected (see README, Privacy).
    private static func isPrivateBrowsing(_ bundleId: String?) -> Bool {
        let name: String
        switch bundleId {
        case "com.google.Chrome": name = "Google Chrome"
        case "com.brave.Browser": name = "Brave Browser"
        default: return false
        }
        let mode = run("tell application \"\(name)\" to get mode of front window", cacheKey: "mode:\(name)")
        return mode == "incognito"
    }

    private static func run(_ command: String, cacheKey: String) -> String? {
        let script: NSAppleScript
        if let cached = scripts[cacheKey] {
            script = cached
        } else {
            // The timeout keeps a hung browser from stalling the main thread.
            let source = "with timeout of 2 seconds\n\(command)\nend timeout"
            guard let compiled = NSAppleScript(source: source) else { return nil }
            scripts[cacheKey] = compiled
            script = compiled
        }
        var error: NSDictionary?
        let result = script.executeAndReturnError(&error)
        return error == nil ? result.stringValue : nil
    }
}
