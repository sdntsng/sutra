import ApplicationServices
import AppKit
import CoreGraphics
import Foundation
import ServiceManagement

enum PermissionStatus: String {
    case granted
    case denied
    case unknown
}

enum PermissionsHelper {
    static func screenRecordingStatus() -> PermissionStatus {
        CGPreflightScreenCaptureAccess() ? .granted : .denied
    }

    static func requestScreenRecording() {
        _ = CGRequestScreenCaptureAccess()
    }

    static func accessibilityEnabled() -> Bool {
        AXIsProcessTrusted()
    }

    static func openScreenRecordingSettings() {
        open("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
    }

    static func openAccessibilitySettings() {
        open("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
    }

    static func openAutomationSettings() {
        open("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
    }

    private static func open(_ string: String) {
        if let url = URL(string: string) {
            NSWorkspace.shared.open(url)
        }
    }
}

enum LoginItem {
    static var isEnabled: Bool {
        SMAppService.mainApp.status == .enabled
    }

    static func setEnabled(_ enabled: Bool) throws {
        if enabled {
            try SMAppService.mainApp.register()
        } else {
            try SMAppService.mainApp.unregister()
        }
    }
}

enum PrivacyRules {
    /// Apps that are never captured, even when they are only visible in the
    /// background. Entries match as case-insensitive substrings of the bundle id.
    static let defaultPrivateApps = [
        "com.apple.Passwords",
        "com.apple.keychainaccess",
        "1password",
        "com.agilebits",
        "bitwarden",
        "com.lastpass",
        "com.dashlane",
        "keepassxc",
        "enpass",
        "proton.pass",
    ]

    static func isPrivate(_ bundleId: String?, denylist: [String]) -> Bool {
        guard let id = bundleId?.lowercased(), !id.isEmpty else { return false }
        return denylist.contains { entry in
            let needle = entry.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            return !needle.isEmpty && id.contains(needle)
        }
    }
}
