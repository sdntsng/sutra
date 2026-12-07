import AppKit
import Combine
import Foundation

@MainActor
final class AppState: ObservableObject {
    static let shared = AppState()

    @Published var isCapturePaused: Bool {
        didSet {
            Defaults.isCapturePaused = isCapturePaused
            memory.setSetting("capture_paused", isCapturePaused ? "1" : "0")
        }
    }
    @Published var captureIntervalSeconds: Double {
        didSet { Defaults.captureIntervalSeconds = captureIntervalSeconds }
    }
    @Published var retentionDays: Int {
        didSet { Defaults.retentionDays = retentionDays }
    }
    @Published var screenshotRetentionDays: Int {
        didSet { Defaults.screenshotRetentionDays = screenshotRetentionDays }
    }
    @Published var keepScreenshots: Bool {
        didSet { Defaults.keepScreenshots = keepScreenshots }
    }
    @Published var privateApps: [String] {
        didSet { Defaults.privateApps = privateApps }
    }
    /// The MCP server checks this flag in the shared database on every call.
    @Published var mcpEnabled: Bool {
        didSet {
            Defaults.mcpEnabled = mcpEnabled
            memory.setSetting("mcp_enabled", mcpEnabled ? "1" : "0")
        }
    }
    @Published var launchAtLogin: Bool = false
    @Published var providerConfig: ProviderConfig {
        didSet {
            if didFinishInit { ProviderConfigStore.save(providerConfig) }
        }
    }
    @Published var showOnboarding: Bool
    @Published var openTasks: [OpenTaskRow] = []
    @Published var lastCaptureAt: Date?
    @Published var lastError: String?
    @Published var captureNote: String?
    @Published var eventCount: Int = 0

    let memory = MemoryStore()
    let capture = CaptureService()

    private var housekeeping: Timer?
    private var capturesSinceScan = 0
    private var didFinishInit = false

    private init() {
        self.isCapturePaused = Defaults.isCapturePaused
        self.captureIntervalSeconds = Defaults.captureIntervalSeconds
        self.retentionDays = Defaults.retentionDays
        self.screenshotRetentionDays = Defaults.screenshotRetentionDays
        self.keepScreenshots = Defaults.keepScreenshots
        self.privateApps = Defaults.privateApps
        self.mcpEnabled = Defaults.mcpEnabled
        let loaded = ProviderConfigStore.load()
        self.providerConfig = loaded
        self.showOnboarding = !loaded.onboardingCompleted
        self.didFinishInit = true
    }

    func completeOnboarding(keepLocalDefaults: Bool) {
        if keepLocalDefaults {
            var clean = ProviderConfig()
            clean.onboardingCompleted = true
            providerConfig = clean
        } else {
            if providerConfig.memory.provider.isComingSoon {
                providerConfig.memory.provider = .local
            }
            providerConfig.onboardingCompleted = true
        }
        showOnboarding = false
    }

    func openOnboarding() {
        showOnboarding = true
    }

    func bootstrap() {
        // Property observers do not run during init; publish the switches now.
        memory.setSetting("capture_paused", isCapturePaused ? "1" : "0")
        memory.setSetting("mcp_enabled", mcpEnabled ? "1" : "0")
        launchAtLogin = LoginItem.isEnabled

        eventCount = memory.eventCount()
        memory.ensureWelcomeTask()
        refreshOpenTasks()
        runHousekeeping()
        // Retention used to run only at launch; a menu-bar app stays up for weeks.
        housekeeping = Timer.scheduledTimer(withTimeInterval: 3600, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.runHousekeeping() }
        }
        if !isCapturePaused {
            startCapture()
        }
    }

    func startCapture() {
        if isCapturePaused { isCapturePaused = false }
        lastError = nil
        captureNote = nil
        capture.start(
            settings: { [weak self] in
                CaptureSettings(
                    interval: self?.captureIntervalSeconds ?? 3,
                    privateApps: self?.privateApps ?? PrivacyRules.defaultPrivateApps,
                    keepScreenshots: self?.keepScreenshots ?? false
                )
            },
            onResult: { [weak self] result in
                self?.handle(result)
            }
        )
    }

    func pauseCapture() {
        if !isCapturePaused { isCapturePaused = true }
        capture.stop()
    }

    private func handle(_ result: CaptureResult) {
        // A result can still arrive from the pass that was running when the
        // user hit pause. Paused means nothing more is written.
        guard !isCapturePaused else { return }
        switch result {
        case .skipped(let note):
            captureNote = note
            lastError = nil
        case .unchanged(let eventId, let at):
            memory.extendEvent(id: eventId, until: at)
            lastCaptureAt = Date()
            captureNote = nil
            lastError = nil
        case .captured(let event):
            if memory.insert(event) {
                eventCount += 1
                if providerConfig.memory.provider == .brainyLocal {
                    let memCfg = providerConfig.memory
                    Task.detached(priority: .utility) {
                        await BrainyLocalSyncer.push(event: event, config: memCfg)
                    }
                }
            } else if let path = event.screenshotPath {
                // Do not leave an image on disk that the database knows nothing about.
                try? FileManager.default.removeItem(atPath: path)
            }
            lastCaptureAt = Date()
            captureNote = nil
            lastError = nil
            capturesSinceScan += 1
            if capturesSinceScan >= 10 {
                capturesSinceScan = 0
                refreshOpenTasks()
            }
        case .failed(let message):
            lastError = message
        }
    }

    private func runHousekeeping() {
        memory.applyRetention(days: retentionDays, screenshotDays: screenshotRetentionDays)
        eventCount = memory.eventCount()
        refreshOpenTasks()
    }

    func refreshOpenTasks() {
        memory.detectOpenTasks()
        openTasks = memory.listOpenTasks()
    }

    func dismissTask(_ id: String) {
        memory.dismissTask(id: id)
        openTasks = memory.listOpenTasks()
    }

    func snoozeTask(_ id: String, hours: Double = 24) {
        memory.snoozeTask(id: id, hours: hours)
        openTasks = memory.listOpenTasks()
    }

    func search(_ query: String) -> [SearchHitRow] {
        memory.search(query)
    }

    /// Delete what was captured in the last `seconds` (nil = everything).
    func forget(lastSeconds seconds: Double?) {
        let since = seconds.map { Date().timeIntervalSince1970 - $0 }
        // Restart the loop so it cannot extend a capture that no longer exists.
        let wasRunning = !isCapturePaused
        capture.stop()
        memory.forget(since: since)
        eventCount = memory.eventCount()
        lastCaptureAt = nil
        if since == nil { memory.ensureWelcomeTask() }
        openTasks = memory.listOpenTasks()
        if wasRunning { startCapture() }
    }

    func setLaunchAtLogin(_ enabled: Bool) {
        do {
            try LoginItem.setEnabled(enabled)
            lastError = nil
        } catch {
            lastError = "Launch at login: \(error.localizedDescription)"
        }
        launchAtLogin = LoginItem.isEnabled
    }

    /// `sutra://event/<id>` links (from MCP results) open the saved screenshot.
    func open(url: URL) {
        guard url.scheme == "sutra", url.host == "event" else { return }
        let id = url.lastPathComponent
        guard !id.isEmpty, id != "/",
              let path = memory.screenshotPath(eventId: id),
              Paths.isScreenshot(path),
              FileManager.default.fileExists(atPath: path)
        else {
            NSSound.beep()
            return
        }
        NSWorkspace.shared.open(URL(fileURLWithPath: path))
    }
}

enum Defaults {
    private static let d = UserDefaults.standard

    static var isCapturePaused: Bool {
        get { d.bool(forKey: "isCapturePaused") }
        set { d.set(newValue, forKey: "isCapturePaused") }
    }

    static var captureIntervalSeconds: Double {
        get {
            let v = d.double(forKey: "captureIntervalSeconds")
            return v > 0 ? v : 3.0
        }
        set { d.set(newValue, forKey: "captureIntervalSeconds") }
    }

    static var retentionDays: Int {
        get {
            let v = d.integer(forKey: "retentionDays")
            return v > 0 ? v : 90
        }
        set { d.set(newValue, forKey: "retentionDays") }
    }

    /// Screenshots are by far the largest thing on disk; the text stays longer.
    static var screenshotRetentionDays: Int {
        get {
            let v = d.integer(forKey: "screenshotRetentionDays")
            return v > 0 ? v : 14
        }
        set { d.set(newValue, forKey: "screenshotRetentionDays") }
    }

    static var keepScreenshots: Bool {
        get {
            if d.object(forKey: "keepScreenshots") == nil { return true }
            return d.bool(forKey: "keepScreenshots")
        }
        set { d.set(newValue, forKey: "keepScreenshots") }
    }

    static var privateApps: [String] {
        get { d.stringArray(forKey: "privateApps") ?? PrivacyRules.defaultPrivateApps }
        set { d.set(newValue, forKey: "privateApps") }
    }

    static var mcpEnabled: Bool {
        get {
            if d.object(forKey: "mcpEnabled") == nil { return true }
            return d.bool(forKey: "mcpEnabled")
        }
        set { d.set(newValue, forKey: "mcpEnabled") }
    }
}
