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
            if oldValue.llm != providerConfig.llm {
                if oldValue.llm.provider != providerConfig.llm.provider ||
                    oldValue.llm.baseUrl != providerConfig.llm.baseUrl ||
                    oldValue.llm.apiKey != providerConfig.llm.apiKey {
                    remoteAnalysisEnabled = false
                }
                cancelAnalysis()
                modelNote = nil
            }
        }
    }
    @Published var remoteAnalysisEnabled = UserDefaults.standard.bool(forKey: "remoteAnalysisEnabled") {
        didSet {
            UserDefaults.standard.set(remoteAnalysisEnabled, forKey: "remoteAnalysisEnabled")
            if !remoteAnalysisEnabled { cancelAnalysis() }
        }
    }
    @Published private(set) var modelNote: String?
    @Published private(set) var modelTestRunning = false
    @Published private(set) var openRouterConnected = false
    @Published private(set) var openRouterAuthorizing = false
    @Published private(set) var openRouterMessage: String?
    @Published private(set) var openRouterExchanging = false
    @Published var showOnboarding: Bool
    @Published var openTasks: [OpenTaskRow] = []
    @Published var lastCaptureAt: Date?
    @Published var lastError: String?
    @Published var captureNote: String?
    @Published var eventCount: Int = 0

    let memory = MemoryStore()
    let capture = CaptureService()
    let diagnostics = Diagnostics()

    private var housekeeping: Timer?
    private var scanTimer: Timer?
    private var capturesSinceScan = 0
    private var didFinishInit = false
    private var modelScan: Task<Void, Never>?
    private var nextModelScan = Date.distantPast
    private var authorization: OpenRouterConnection?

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
        refreshOpenTasks()
    }

    func openOnboarding() {
        cancelAnalysis()
        showOnboarding = true
    }

    func bootstrap() {
        // Property observers do not run during init; publish the switches now.
        memory.setSetting("capture_paused", isCapturePaused ? "1" : "0")
        memory.setSetting("mcp_enabled", mcpEnabled ? "1" : "0")
        launchAtLogin = LoginItem.isEnabled
        diagnostics.record("App", "Started Sutra")
        if providerConfig.llm.provider == .openRouter { updateOpenRouterConnection() }

        eventCount = memory.eventCount()
        memory.ensureWelcomeTask()
        refreshOpenTasks()
        runHousekeeping()
        // Retention used to run only at launch; a menu-bar app stays up for weeks.
        housekeeping = Timer.scheduledTimer(withTimeInterval: 3600, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.runHousekeeping() }
        }
        scanTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.refreshOpenTasks() }
        }
        if !isCapturePaused {
            startCapture()
        }
    }

    func startCapture() {
        guard !openRouterAuthorizing else { return }
        if isCapturePaused { isCapturePaused = false }
        lastError = nil
        captureNote = nil
        diagnostics.record("Capture", "Started capture loop")
        capture.start(
            settings: { [weak self] in
                CaptureSettings(
                    interval: self?.captureIntervalSeconds ?? 3,
                    privateApps: self?.privateApps ?? PrivacyRules.defaultPrivateApps,
                    keepScreenshots: self?.keepScreenshots ?? false
                )
            },
            onResult: { [weak self] result in
                self?.handle(result) ?? false
            }
        )
    }

    func pauseCapture() {
        if !isCapturePaused { isCapturePaused = true }
        capture.stop()
        diagnostics.record("Capture", "Paused capture")
    }

    private func handle(_ result: CaptureResult) -> Bool {
        // A result can still arrive from the pass that was running when the
        // user hit pause. Paused means nothing more is written.
        guard !isCapturePaused else { return false }
        switch result {
        case .skipped(let note):
            if captureNote != note { diagnostics.record("Capture", note ?? "Skipped") }
            captureNote = note
            lastError = nil
        case .unchanged(let eventId, let at):
            memory.extendEvent(id: eventId, until: at)
            lastCaptureAt = Date()
            captureNote = nil
            lastError = nil
        case .captured(let event, let ocrFailed, let screenshotFailed):
            if memory.insert(event) {
                eventCount += 1
                if ocrFailed { diagnostics.record("OCR", "Text recognition failed on a saved capture") }
                if screenshotFailed { diagnostics.record("Capture", "Could not save JPEG; capture metadata was saved") }
                if captureNote != nil || lastError != nil { diagnostics.record("Capture", "Saved a capture after interruption") }
                if providerConfig.memory.provider == .brainyLocal {
                    let memCfg = providerConfig.memory
                    Task.detached(priority: .utility) {
                        await BrainyLocalSyncer.push(event: event, config: memCfg)
                    }
                }
            } else {
                diagnostics.record("Storage", "Could not write a capture to SQLite")
                lastError = "Could not save capture"
                return false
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
            if lastError != message { diagnostics.record("Capture", message) }
            lastError = message
        }
        return true
    }

    private func runHousekeeping() {
        memory.applyRetention(days: retentionDays, screenshotDays: screenshotRetentionDays)
        eventCount = memory.eventCount()
        refreshOpenTasks()
    }

    func refreshOpenTasks(forceModel: Bool = false) {
        if let summary = memory.detectOpenTasks() { diagnostics.record("Rules", summary) }
        openTasks = memory.listOpenTasks()
        scanWithModel(force: forceModel)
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
        cancelAnalysis()
        memory.forget(since: since)
        if since == nil { diagnostics.clear() }
        eventCount = memory.eventCount()
        lastCaptureAt = nil
        if since == nil { memory.ensureWelcomeTask() }
        openTasks = memory.listOpenTasks()
        if wasRunning { startCapture() }
    }

    var modelNeedsRemoteConsent: Bool {
        let config = providerConfig.llm
        if config.provider == .none { return false }
        let host = URL(string: config.baseUrl ?? config.provider.defaultBaseUrl)?.host?.lowercased()
        let localHosts = ["127.0.0.1", "localhost", "[::1]", "::1"]
        return config.provider != .ollama && config.provider != .openaiCompatible ||
            !localHosts.contains(host ?? "")
    }

    func selectModelProvider(_ provider: LlmProviderKind) {
        guard provider != providerConfig.llm.provider else { return }
        cancelOpenRouterConnection()
        providerConfig.llm = LlmProviderConfig(provider: provider, baseUrl: provider.defaultBaseUrl,
                                              model: provider.defaultModel)
        if provider == .openRouter { updateOpenRouterConnection() }
    }

    private func configuredModel() throws -> LLMAnalysis {
        let config = providerConfig.llm
        let key = config.provider == .openRouter ? try OpenRouterConnection.savedKey() : config.apiKey
        if config.provider.needsApiKey && (key?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true) {
            throw LLMAnalysisError.missingKey
        }
        return LLMAnalysis(config: config, key: key)
    }

    func testModel() async {
        guard !modelTestRunning else { return }
        modelTestRunning = true
        defer { modelTestRunning = false }
        let config = providerConfig.llm
        do {
            try await configuredModel().test()
            guard config == providerConfig.llm else { return }
            modelNote = "Connection test passed"
        } catch {
            guard config == providerConfig.llm else { return }
            modelNote = "Connection test failed. \(modelError(error))"
        }
        if let modelNote { diagnostics.record("LLM", "\(config.provider.rawValue) · \(modelNote)") }
    }

    private func scanWithModel(force: Bool) {
        let config = providerConfig.llm
        guard !showOnboarding, !openRouterAuthorizing, config.provider != .none,
              modelScan == nil, force || Date() >= nextModelScan else { return }
        guard !modelNeedsRemoteConsent || remoteAnalysisEnabled else {
            if force { modelNote = "Enable remote analysis in Settings to use this provider on captures." }
            return
        }
        nextModelScan = Date().addingTimeInterval(60)
        let analysis: LLMAnalysis
        do {
            analysis = try configuredModel()
        } catch {
            modelNote = modelError(error)
            diagnostics.record("LLM", "\(config.provider.rawValue) · \(modelError(error))")
            return
        }
        modelScan = Task {
            defer { if !Task.isCancelled { modelScan = nil } }
            await analyzeCaptures(using: analysis, reportEmpty: force)
        }
    }

    private func analyzeCaptures(using analysis: LLMAnalysis, reportEmpty: Bool) async {
        let floor = Date().timeIntervalSince1970 - 3600
        let watermark = memory.setting(MemoryStore.modelWatermarkKey).flatMap(Double.init) ?? floor
        let captures = memory.modelCaptures(since: max(floor, watermark))
        var index = 0
        var scanned = 0
        while index < captures.count && scanned < 3 && !Task.isCancelled {
            let event = captures[index]
            index += 1
            guard let thread = LLMAnalysis.thread(for: event), (event.ocrText?.count ?? 0) >= 20 else {
                if !saveModelProgress(event.timestampStart) { return }
                continue
            }
            var samples = [event]
            while index < captures.count, LLMAnalysis.thread(for: captures[index]) == thread, samples.count < 6 {
                samples.append(captures[index])
                index += 1
            }
            let latest = samples[samples.count - 1]
            let existing = memory.modelTasks(for: latest, since: floor - 47 * 3600)
            do {
                let result = try await analysis.extract(events: samples, existing: existing)
                guard !Task.isCancelled else { return }
                guard let counts = memory.applyModelResult(result, to: latest, existing: existing) else {
                    modelNote = "Could not save model analysis"
                    diagnostics.record("Storage", "Could not save model analysis")
                    return
                }
                let summary = "\(samples.count) captures analyzed · \(result.tasks.count) proposals · \(counts.created) new · \(counts.closed) closed"
                modelNote = summary
                diagnostics.record("LLM", "\(analysis.config.provider.rawValue) · \(summary)")
                scanned += 1
                openTasks = memory.listOpenTasks()
                if !saveModelProgress(latest.timestampStart) { return }
            } catch {
                guard !Task.isCancelled else { return }
                nextModelScan = Date().addingTimeInterval(300)
                modelNote = "\(modelError(error)). Built-in rules still ran."
                diagnostics.record("LLM", "\(analysis.config.provider.rawValue) · \(modelError(error))")
                return
            }
        }
        if scanned == 0, reportEmpty {
            let summary = "No new eligible captures in this pass (\(captures.count) checked)"
            modelNote = summary
            diagnostics.record("LLM", summary)
        }
    }

    private func saveModelProgress(_ timestamp: Double) -> Bool {
        guard memory.setSetting(MemoryStore.modelWatermarkKey, String(timestamp)) else {
            diagnostics.record("Storage", "Could not save model scan progress")
            return false
        }
        return true
    }

    private func modelError(_ error: Error) -> String {
        (error as? LLMAnalysisError)?.errorDescription ??
            (error as? OpenRouterConnection.ConnectionError)?.errorDescription ??
            "Provider response could not be read"
    }

    private func cancelAnalysis() {
        modelScan?.cancel()
        modelScan = nil
        nextModelScan = .distantPast
    }

    func beginOpenRouterConnection() {
        do {
            let pending = try OpenRouterConnection()
            pauseCapture()
            cancelAnalysis()
            authorization = pending
            openRouterAuthorizing = true
            openRouterMessage = nil
            if !NSWorkspace.shared.open(pending.authorizationURL) {
                cancelOpenRouterConnection()
                openRouterMessage = "Could not open the browser"
            }
        } catch {
            openRouterMessage = modelError(error)
        }
    }

    func finishOpenRouterConnection(code: String) async {
        guard let authorization, !openRouterExchanging else { return }
        openRouterExchanging = true
        defer { openRouterExchanging = false }
        do {
            let key = try await authorization.exchange(code)
            guard openRouterAuthorizing, providerConfig.llm.provider == .openRouter else { return }
            try OpenRouterConnection.saveKey(key)
            openRouterConnected = true
            remoteAnalysisEnabled = false
            cancelOpenRouterConnection()
            openRouterMessage = "Signed in. Resume capture when you’re ready."
            diagnostics.record("LLM", "OpenRouter sign-in completed")
        } catch {
            guard openRouterAuthorizing else { return }
            openRouterMessage = modelError(error)
        }
    }

    func cancelOpenRouterConnection() {
        authorization = nil
        openRouterAuthorizing = false
        openRouterMessage = nil
    }

    func disconnectOpenRouter() {
        do {
            try OpenRouterConnection.disconnect()
            openRouterConnected = false
            remoteAnalysisEnabled = false
            openRouterMessage = "Disconnected on this Mac"
        } catch {
            openRouterMessage = modelError(error)
        }
    }

    private func updateOpenRouterConnection() {
        do {
            openRouterConnected = try OpenRouterConnection.savedKey() != nil
        } catch {
            openRouterConnected = false
            openRouterMessage = modelError(error)
        }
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
