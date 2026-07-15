import AppKit
import SwiftUI

@MainActor
final class StatusBarController: NSObject {
    private let appState: AppState
    private var statusItem: NSStatusItem
    private var popover: NSPopover

    init(appState: AppState) {
        self.appState = appState
        self.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        self.popover = NSPopover()
        super.init()

        if let button = statusItem.button {
            button.image = NSImage(systemSymbolName: "brain.head.profile", accessibilityDescription: "Sutrana")
            button.image?.isTemplate = true
            button.action = #selector(togglePopover)
            button.target = self
        }

        let root = PopoverRootView()
            .environmentObject(appState)
        popover.contentSize = NSSize(width: 380, height: 520)
        popover.behavior = .transient
        popover.contentViewController = NSHostingController(rootView: root)
    }

    @objc private func togglePopover() {
        guard let button = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(nil)
        } else {
            appState.refreshOpenTasks()
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
        }
    }
}
