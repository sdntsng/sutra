import SwiftUI

struct PopoverRootView: View {
    @EnvironmentObject private var appState: AppState
    @State private var tab: Tab = .tasks

    enum Tab: String, CaseIterable {
        case tasks = "Open tasks"
        case settings = "Settings"
        case permissions = "Permissions"
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Picker("", selection: $tab) {
                ForEach(Tab.allCases, id: \.self) { t in
                    Text(t.rawValue).tag(t)
                }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            .padding(.bottom, 8)

            Group {
                switch tab {
                case .tasks:
                    OpenTasksView()
                case .settings:
                    SettingsView()
                case .permissions:
                    PermissionsView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .frame(width: 380, height: 520)
        .background(Color(nsColor: .windowBackgroundColor))
    }

    private var header: some View {
        HStack(spacing: 10) {
            Image(systemName: "brain.head.profile")
                .font(.system(size: 18, weight: .semibold))
            VStack(alignment: .leading, spacing: 2) {
                Text("Sutrana")
                    .font(.system(size: 15, weight: .semibold))
                Text(statusLine)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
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
        }
        .padding(12)
    }

    private var statusLine: String {
        if appState.isCapturePaused {
            return "Paused · \(appState.eventCount) events"
        }
        if let err = appState.lastError {
            return err
        }
        if let last = appState.lastCaptureAt {
            return "Capturing · \(appState.eventCount) events · \(last.formatted(date: .omitted, time: .shortened))"
        }
        return "Ready · \(appState.eventCount) events"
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
                VStack(spacing: 8) {
                    Spacer()
                    Image(systemName: "checkmark.circle")
                        .font(.system(size: 28))
                        .foregroundStyle(.secondary)
                    Text("No open tasks")
                        .font(.system(size: 13, weight: .medium))
                    Text("When Sutrana spots commitments or cold threads, they’ll show up here.")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)
                    Spacer()
                }
                .frame(maxWidth: .infinity)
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

struct OpenTaskRowView: View {
    @EnvironmentObject private var appState: AppState
    let task: OpenTaskRow

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(task.title)
                        .font(.system(size: 12, weight: .semibold))
                        .lineLimit(2)
                    HStack(spacing: 6) {
                        Text(task.kind)
                            .font(.system(size: 10, weight: .medium))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.secondary.opacity(0.15))
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                        if let app = task.appId?.split(separator: ".").last {
                            Text(String(app))
                                .font(.system(size: 10))
                                .foregroundStyle(.secondary)
                        }
                        Text(String(format: "%.0fh", task.stalenessHours))
                            .font(.system(size: 10))
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            if let snippet = task.contextSnippet, !snippet.isEmpty {
                Text(snippet)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
            HStack(spacing: 8) {
                Button("Dismiss") { appState.dismissTask(task.id) }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11))
                Button("Snooze 24h") { appState.snoozeTask(task.id, hours: 24) }
                    .buttonStyle(.borderless)
                    .font(.system(size: 11))
            }
        }
        .padding(.vertical, 4)
    }
}

struct SettingsView: View {
    @EnvironmentObject private var appState: AppState
    @State private var privateAppsText: String = ""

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
                    Slider(value: Binding(
                        get: { appState.captureIntervalSeconds },
                        set: { appState.updateInterval($0) }
                    ), in: 2...10, step: 0.5)
                    Text("\(appState.captureIntervalSeconds, specifier: "%.1f")s")
                        .monospacedDigit()
                        .frame(width: 40, alignment: .trailing)
                }
                Stepper("Retention: \(appState.retentionDays) days", value: $appState.retentionDays, in: 7...365)
            }
            Section("Privacy") {
                Text("Private apps (comma-separated bundle IDs)")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                TextEditor(text: $privateAppsText)
                    .font(.system(size: 11, design: .monospaced))
                    .frame(minHeight: 60)
                    .onAppear { privateAppsText = appState.privateApps.joined(separator: ", ") }
                    .onChange(of: privateAppsText) { _, newValue in
                        appState.privateApps = newValue
                            .split(separator: ",")
                            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { !$0.isEmpty }
                    }
            }
            Section("MCP") {
                Toggle("MCP server enabled (config clients separately)", isOn: $appState.mcpEnabled)
                Text("Data: \(Paths.dbPath.path)")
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
                detail: "Required for ambient capture",
                granted: screen == .granted,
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
                detail: "Optional — window titles",
                granted: accessibility,
                primary: "Open Settings",
                secondary: "Refresh",
                onPrimary: PermissionsHelper.openAccessibilitySettings,
                onSecondary: refresh
            )
            permissionRow(
                title: "Microphone",
                detail: "Optional — call transcription (off by default)",
                granted: false,
                primary: "Open Settings",
                secondary: "Refresh",
                onPrimary: PermissionsHelper.openMicrophoneSettings,
                onSecondary: refresh
            )
            Spacer()
            Text("Sutrana stores all memory locally under Application Support. Nothing is uploaded by default.")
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
        granted: Bool,
        primary: String,
        secondary: String,
        onPrimary: @escaping () -> Void,
        onSecondary: @escaping () -> Void
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).font(.system(size: 13, weight: .semibold))
                Spacer()
                Text(granted ? "Granted" : "Needed")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(granted ? Color.green : Color.orange)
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
