import AppKit
import SwiftUI

struct PopoverRootView: View {
    @EnvironmentObject private var appState: AppState
    @State private var tab: Tab = .tasks

    enum Tab: String, CaseIterable {
        case tasks = "Inbox"
        case search = "Search"
        case settings = "Settings"
        case permissions = "Permissions"
    }

    var body: some View {
        if appState.showOnboarding {
            OnboardingView()
        } else {
            VStack(spacing: 0) {
                header
                Picker("", selection: $tab) {
                    ForEach(Tab.allCases, id: \.self) { t in
                        Text(t.rawValue).tag(t)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .padding(.horizontal, 12)
                .padding(.bottom, 8)

                Group {
                    switch tab {
                    case .tasks:
                        OpenTasksView()
                    case .search:
                        SearchView()
                    case .settings:
                        SettingsView()
                    case .permissions:
                        PermissionsView()
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(width: 400, height: 540)
            .background(Color(nsColor: .windowBackgroundColor))
        }
    }

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "brain.head.profile")
                .font(.system(size: 18, weight: .semibold))
            VStack(alignment: .leading, spacing: 2) {
                Text("Sutra")
                    .font(.system(size: 15, weight: .semibold))
                Text(statusLine)
                    .font(.system(size: 11))
                    .foregroundStyle(appState.lastError == nil ? Color.secondary : Color.orange)
                    .lineLimit(2)
            }
            Spacer()
            Button {
                if appState.isCapturePaused {
                    appState.startCapture()
                } else {
                    appState.pauseCapture()
                }
            } label: {
                Image(systemName: appState.isCapturePaused ? "play.fill" : "pause.fill")
            }
            .buttonStyle(.borderless)
            .help(appState.isCapturePaused ? "Resume capture" : "Pause capture")

            Menu {
                Button("Quit Sutra") { NSApplication.shared.terminate(nil) }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
        }
        .padding(12)
    }

    private var statusLine: String {
        if appState.isCapturePaused {
            return "Paused · \(appState.eventCount) captures"
        }
        if let error = appState.lastError {
            return error
        }
        if let note = appState.captureNote {
            return "\(note) · \(appState.eventCount) captures"
        }
        if let last = appState.lastCaptureAt {
            return "Capturing · \(appState.eventCount) captures · \(last.formatted(date: .omitted, time: .shortened))"
        }
        return "Starting · \(appState.eventCount) captures"
    }
}

struct OpenTasksView: View {
    @EnvironmentObject private var appState: AppState

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Open loops")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(.secondary)
                Spacer()
                Button("Refresh") {
                    appState.refreshOpenTasks()
                }
                .font(.system(size: 11))
                .buttonStyle(.borderless)
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 6)

            if appState.openTasks.isEmpty {
                EmptyStateView(
                    symbol: "checkmark.circle",
                    title: "No open loops",
                    detail: "When Sutra spots a promise you made, an ask you have not answered or a meeting to follow up on, it shows up here."
                )
            } else {
                List {
                    ForEach(appState.openTasks) { task in
                        OpenTaskRowView(task: task)
                    }
                }
                .listStyle(.plain)
            }
        }
    }
}

struct EmptyStateView: View {
    let symbol: String
    let title: String
    let detail: String

    var body: some View {
        VStack(spacing: 8) {
            Spacer()
            Image(systemName: symbol)
                .font(.system(size: 28))
                .foregroundStyle(.secondary)
            Text(title)
                .font(.system(size: 13, weight: .medium))
            Text(detail)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }
}

struct OpenTaskRowView: View {
    @EnvironmentObject private var appState: AppState
    let task: OpenTaskRow

    private var age: String {
        let hours = task.stalenessHours
        if hours < 1 { return "now" }
        if hours < 48 { return String(format: "%.0fh", hours) }
        return String(format: "%.0fd", hours / 24)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(task.title)
                .font(.system(size: 12, weight: .semibold))
                .lineLimit(3)
            HStack(spacing: 6) {
                Text(task.owner == "them" ? "waiting" : task.kind)
                    .font(.system(size: 10, weight: .medium))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.secondary.opacity(0.15))
                    .clipShape(RoundedRectangle(cornerRadius: 4))
                if let person = task.counterparty, !person.isEmpty {
                    Text(person)
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(.secondary)
                }
                if let due = task.dueHint, !due.isEmpty {
                    Text("due \(due)")
                        .font(.system(size: 10))
                        .foregroundStyle(.orange)
                }
                if let app = task.appId?.split(separator: ".").last {
                    Text(String(app))
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }
                Text(age)
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
            }
            if let snippet = task.contextSnippet, !snippet.isEmpty {
                Text(snippet)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
            if task.kind != "system" {
                HStack(spacing: 12) {
                    Button("Done") { appState.dismissTask(task.id) }
                    Button("Snooze 24h") { appState.snoozeTask(task.id, hours: 24) }
                    if let reply = task.suggestedReply, !reply.isEmpty {
                        Button("Copy reply") {
                            NSPasteboard.general.clearContents()
                            NSPasteboard.general.setString(reply, forType: .string)
                        }
                    }
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11))
            } else {
                Button("Got it") { appState.dismissTask(task.id) }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11))
            }
        }
        .padding(.vertical, 4)
    }
}

struct SearchView: View {
    @EnvironmentObject private var appState: AppState
    @State private var query = ""
    @State private var hits: [SearchHitRow] = []
    @State private var searched = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField("Search what you have seen", text: $query)
                .textFieldStyle(.roundedBorder)
                .onSubmit { runSearch() }
                .padding(.horizontal, 12)

            if hits.isEmpty {
                EmptyStateView(
                    symbol: "magnifyingglass",
                    title: searched ? "Nothing found" : "Search your memory",
                    detail: searched
                        ? "Try fewer or different words. Search matches text that was on screen, window titles and URLs."
                        : "Type a few words and press Return. Everything stays on this Mac."
                )
            } else {
                List {
                    ForEach(hits) { hit in
                        SearchHitView(hit: hit)
                    }
                }
                .listStyle(.plain)
            }
        }
    }

    private func runSearch() {
        hits = appState.search(query)
        searched = true
    }
}

struct SearchHitView: View {
    let hit: SearchHitRow

    private var subtitle: String {
        let when = Date(timeIntervalSince1970: hit.timestamp)
            .formatted(date: .abbreviated, time: .shortened)
        let app = hit.appId?.split(separator: ".").last.map(String.init)
        let more = hit.similarCount > 0 ? " · +\(hit.similarCount) similar" : ""
        return [app, when].compactMap { $0 }.joined(separator: " · ") + more
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(hit.windowTitle ?? "Untitled window")
                .font(.system(size: 12, weight: .semibold))
                .lineLimit(1)
            Text(subtitle)
                .font(.system(size: 10))
                .foregroundStyle(.secondary)
            Text(hit.excerpt)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .lineLimit(4)
                .textSelection(.enabled)
            HStack(spacing: 12) {
                if let path = hit.screenshotPath, Paths.isScreenshot(path),
                   FileManager.default.fileExists(atPath: path) {
                    Button("Open screenshot") {
                        NSWorkspace.shared.open(URL(fileURLWithPath: path))
                    }
                }
                Button("Copy text") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(hit.excerpt, forType: .string)
                }
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))
        }
        .padding(.vertical, 4)
    }
}

struct SettingsView: View {
    @EnvironmentObject private var appState: AppState
    @State private var privateAppsText: String = ""
    @State private var confirmForgetAll = false
    @State private var memoryStatusNote: String?

    var body: some View {
        Form {
            Section("Capture") {
                Toggle("Pause capture", isOn: Binding(
                    get: { appState.isCapturePaused },
                    set: { paused in
                        if paused { appState.pauseCapture() } else { appState.startCapture() }
                    }
                ))
                HStack {
                    Text("Interval")
                    Slider(value: $appState.captureIntervalSeconds, in: 2...15, step: 0.5)
                    Text("\(appState.captureIntervalSeconds, specifier: "%.1f")s")
                        .monospacedDigit()
                        .frame(width: 44, alignment: .trailing)
                }
                Toggle("Launch at login", isOn: Binding(
                    get: { appState.launchAtLogin },
                    set: { appState.setLaunchAtLogin($0) }
                ))
            }

            Section("Storage") {
                Stepper("Keep text for \(appState.retentionDays) days", value: $appState.retentionDays, in: 7...365)
                Toggle("Keep screenshots", isOn: $appState.keepScreenshots)
                if appState.keepScreenshots {
                    Stepper(
                        "Keep screenshots for \(appState.screenshotRetentionDays) days",
                        value: $appState.screenshotRetentionDays,
                        in: 1...365
                    )
                }
                Text("Older data is removed hourly. Screenshots take most of the space; the searchable text is small.")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
                Menu("Forget…") {
                    Button("Last 15 minutes") { appState.forget(lastSeconds: 15 * 60) }
                    Button("Last hour") { appState.forget(lastSeconds: 3600) }
                    Button("Last 24 hours") { appState.forget(lastSeconds: 86400) }
                    Divider()
                    Button("Everything…", role: .destructive) { confirmForgetAll = true }
                }
                .confirmationDialog(
                    "Delete all captured memory?",
                    isPresented: $confirmForgetAll,
                    titleVisibility: .visible
                ) {
                    Button("Delete everything", role: .destructive) { appState.forget(lastSeconds: nil) }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("This removes every capture, screenshot and open loop from this Mac. It cannot be undone.")
                }
            }

            Section("Privacy") {
                Text("Never capture these apps (comma-separated, part of the bundle id is enough)")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                TextEditor(text: $privateAppsText)
                    .font(.system(size: 11, design: .monospaced))
                    .frame(minHeight: 60)
                    .onAppear { privateAppsText = appState.privateApps.joined(separator: ", ") }
                    .onChange(of: privateAppsText) { _, newValue in
                        appState.privateApps = newValue
                            .split(whereSeparator: { $0 == "," || $0.isNewline })
                            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { !$0.isEmpty }
                    }
                Text("Their windows are cut out of the frame even when another app is in front. Chrome and Brave incognito windows are skipped too.")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
            }

            Section("Providers & AI") {
                Picker("Memory provider", selection: Binding(
                    get: { appState.providerConfig.memory.provider },
                    set: { next in
                        guard !next.isComingSoon else {
                            memoryStatusNote = "Brainy Cloud (API key) is coming soon. Use Brainy (local) today."
                            return
                        }
                        appState.providerConfig.memory.provider = next
                        appState.providerConfig.memory.baseUrl = next.defaultBaseUrl
                        memoryStatusNote = nil
                    }
                )) {
                    ForEach(MemoryProviderKind.allCases) { p in
                        Text(p.isComingSoon ? "\(p.label) — Coming soon" : p.label).tag(p)
                    }
                }
                if appState.providerConfig.memory.provider != .local {
                    TextField(
                        "Memory URL",
                        text: Binding(
                            get: { appState.providerConfig.memory.baseUrl ?? appState.providerConfig.memory.provider.defaultBaseUrl },
                            set: { appState.providerConfig.memory.baseUrl = $0 }
                        )
                    )
                    SecureField(
                        "Memory API key",
                        text: Binding(
                            get: { appState.providerConfig.memory.apiKey ?? "" },
                            set: { appState.providerConfig.memory.apiKey = $0.isEmpty ? nil : $0 }
                        )
                    )
                    Button("Test memory provider") {
                        let cfg = appState.providerConfig.memory
                        Task {
                            let res = await ProviderHealthChecker.testMemory(cfg)
                            await MainActor.run { memoryStatusNote = res.message }
                        }
                    }
                }
                if let note = memoryStatusNote {
                    Text(note)
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                }

                Picker("Open-loop LLM", selection: Binding(
                    get: { appState.providerConfig.llm.provider },
                    set: { next in
                        appState.providerConfig.llm.provider = next
                        appState.providerConfig.llm.baseUrl = next.defaultBaseUrl
                        appState.providerConfig.llm.model = next.defaultModel
                    }
                )) {
                    ForEach(LlmProviderKind.allCases) { p in
                        Text(p.label).tag(p)
                    }
                }
                if appState.providerConfig.llm.provider != .none {
                    TextField(
                        "LLM model",
                        text: Binding(
                            get: { appState.providerConfig.llm.model ?? appState.providerConfig.llm.provider.defaultModel },
                            set: { appState.providerConfig.llm.model = $0 }
                        )
                    )
                    if appState.providerConfig.llm.provider.needsApiKey || appState.providerConfig.llm.provider == .openaiCompatible {
                        SecureField(
                            "LLM API key",
                            text: Binding(
                                get: { appState.providerConfig.llm.apiKey ?? "" },
                                set: { appState.providerConfig.llm.apiKey = $0.isEmpty ? nil : $0 }
                            )
                        )
                    }
                }

                Picker("Embeddings", selection: Binding(
                    get: { appState.providerConfig.embedding.provider },
                    set: { next in
                        appState.providerConfig.embedding.provider = next
                        appState.providerConfig.embedding.baseUrl = next.defaultBaseUrl
                        appState.providerConfig.embedding.model = next.defaultModel
                    }
                )) {
                    ForEach(EmbeddingProviderKind.allCases) { p in
                        Text(p.label).tag(p)
                    }
                }
                if appState.providerConfig.embedding.provider != .none {
                    TextField(
                        "Embedding model",
                        text: Binding(
                            get: { appState.providerConfig.embedding.model ?? appState.providerConfig.embedding.provider.defaultModel },
                            set: { appState.providerConfig.embedding.model = $0 }
                        )
                    )
                    if appState.providerConfig.embedding.provider.needsApiKey || appState.providerConfig.embedding.provider == .openaiCompatible {
                        SecureField(
                            "Embedding API key",
                            text: Binding(
                                get: { appState.providerConfig.embedding.apiKey ?? "" },
                                set: { appState.providerConfig.embedding.apiKey = $0.isEmpty ? nil : $0 }
                            )
                        )
                    }
                }

                Button("Run setup wizard…") {
                    appState.openOnboarding()
                }
                Text("Saved in providers.json (0600) and shared with sutra-mcp.")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
            }

            Section("AI access (MCP)") {
                Toggle("Let MCP clients read memory", isOn: $appState.mcpEnabled)
                Text("Off: Claude, Cursor and other MCP clients get nothing back, even if they are already connected.")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
                if let guide = URL(string: "https://github.com/sdntsng/sutra#3-connect-an-mcp-client") {
                    Link("How to connect Claude or Cursor", destination: guide)
                        .font(.system(size: 11))
                }
                Text(Paths.dbPath.path)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }
        }
        .formStyle(.grouped)
        .padding(.horizontal, 4)
    }
}

struct PermissionsView: View {
    @State private var screen = PermissionsHelper.screenRecordingStatus()
    @State private var accessibility = PermissionsHelper.accessibilityEnabled()

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            permissionRow(
                title: "Screen Recording",
                detail: "Required. Without it nothing is captured. macOS may ask you to quit and reopen Sutra after granting it.",
                state: screen == .granted ? "Granted" : "Needed",
                good: screen == .granted,
                primary: "Request",
                secondary: "Open Settings",
                onPrimary: {
                    PermissionsHelper.requestScreenRecording()
                    refresh()
                },
                onSecondary: PermissionsHelper.openScreenRecordingSettings
            )
            permissionRow(
                title: "Accessibility",
                detail: "Optional. More reliable window titles.",
                state: accessibility ? "Granted" : "Optional",
                good: accessibility,
                primary: "Open Settings",
                secondary: "Refresh",
                onPrimary: PermissionsHelper.openAccessibilitySettings,
                onSecondary: refresh
            )
            permissionRow(
                title: "Automation",
                detail: "Optional. Reads the current tab's URL from Safari, Chrome, Arc, Brave and Edge. macOS asks once per browser.",
                state: "Per browser",
                good: true,
                primary: "Open Settings",
                secondary: "Refresh",
                onPrimary: PermissionsHelper.openAutomationSettings,
                onSecondary: refresh
            )
            Spacer()
            Text("Sutra keeps everything in Application Support on this Mac. It makes no network requests of its own. The microphone is not used.")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 4)
        }
        .padding(12)
        .onAppear(perform: refresh)
    }

    private func refresh() {
        screen = PermissionsHelper.screenRecordingStatus()
        accessibility = PermissionsHelper.accessibilityEnabled()
    }

    private func permissionRow(
        title: String,
        detail: String,
        state: String,
        good: Bool,
        primary: String,
        secondary: String,
        onPrimary: @escaping () -> Void,
        onSecondary: @escaping () -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).font(.system(size: 13, weight: .semibold))
                Spacer()
                Text(state)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(good ? Color.green : Color.orange)
            }
            Text(detail)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
            HStack {
                Button(primary, action: onPrimary)
                Button(secondary, action: onSecondary)
                    .buttonStyle(.borderless)
            }
        }
        .padding(10)
        .background(Color.secondary.opacity(0.08))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}
