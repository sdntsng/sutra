import Foundation
import Combine

@MainActor
final class AppState: ObservableObject {
    static let shared = AppState()

    @Published var isCapturePaused: Bool {
        didSet { Defaults.isCapturePaused = isCapturePaused }
    }
    @Published var captureIntervalSeconds: Double {
        didSet { Defaults.captureIntervalSeconds = captureIntervalSeconds }
    }
    @Published var retentionDays: Int {
        didSet { Defaults.retentionDays = retentionDays }
    }
    @Published var privateApps: [String] {
        didSet { Defaults.privateApps = privateApps }
    }
    @Published var mcpEnabled: Bool {
        didSet { Defaults.mcpEnabled = mcpEnabled }
    }
    @Published var openTasks: [OpenTaskRow] = []
    @Published var lastCaptureAt: Date?
    @Published var lastError: String?
    @Published var eventCount: Int = 0
    @Published var isCapturing: Bool = false

    let memory = MemoryStore()
    let capture = CaptureService()

    private init() {
        self.isCapturePaused = Defaults.isCapturePaused
        self.captureIntervalSeconds = Defaults.captureIntervalSeconds
        self.retentionDays = Defaults.retentionDays
        self.privateApps = Defaults.privateApps
        self.mcpEnabled = Defaults.mcpEnabled
    }

    func bootstrap() {
        refreshOpenTasks()
        eventCount = memory.eventCount()
        if openTasks.isEmpty {
            memory.ensureWelcomeTask()
            refreshOpenTasks()
        }
        if !isCapturePaused {
            startCapture()
        }
        memory.applyRetention(days: retentionDays)
        memory.ensureDaySummaries(daysBack: 7)
    }

    func startCapture() {
        isCapturePaused = false
        capture.start(interval: captureIntervalSeconds) { [weak self] result in
            Task { @MainActor in
                guard let self else { return }
                switch result {
                case .skipped:
                    break
                case .captured(let event):
                    self.memory.insert(event)
                    self.lastCaptureAt = Date()
                    self.eventCount = self.memory.eventCount()
                    self.lastError = nil
                    if self.eventCount % 15 == 0 {
                        self.memory.detectOpenTasks()
                        self.refreshOpenTasks()
                    }
                case .failed(let message):
                    self.lastError = message
                }
            }
        }
        isCapturing = true
    }

    func pauseCapture() {
        isCapturePaused = true
        capture.stop()
        isCapturing = false
    }

    func refreshOpenTasks() {
        memory.detectOpenTasks()
        openTasks = memory.listOpenTasks()
    }

    func dismissTask(_ id: String) {
        memory.dismissTask(id: id)
        refreshOpenTasks()
    }

    func snoozeTask(_ id: String, hours: Double = 24) {
        memory.snoozeTask(id: id, hours: hours)
        refreshOpenTasks()
    }

    func updateInterval(_ value: Double) {
        captureIntervalSeconds = value
        if !isCapturePaused {
            capture.stop()
            startCapture()
        }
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

    static var privateApps: [String] {
        get { d.stringArray(forKey: "privateApps") ?? ["com.apple.Passwords", "com.apple.keychainaccess"] }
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
