import AppKit
import SwiftUI

struct ActivityView: View {
    @EnvironmentObject private var appState: AppState
    @Binding var selectedCapture: String?
    @State private var captures: [CaptureHistoryRow] = []
    @State private var showingLog = false
    @State private var showingOlder = false
    @State private var copied = false

    var body: some View {
        VStack(spacing: 8) {
            HStack {
                Picker("Activity", selection: $showingLog) {
                    Text("Captures").tag(false)
                    Text("Diagnostics").tag(true)
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                Button("Open data folder") { NSWorkspace.shared.open(Paths.supportDir) }
                    .font(.system(size: 11))
            }
            .padding(.horizontal, 12)

            if showingLog {
                diagnosticsView
            } else if let selectedCapture {
                Button("Back to captures") { self.selectedCapture = nil }
                    .buttonStyle(.borderless)
                if let capture = appState.memory.capture(id: selectedCapture) {
                    CaptureDetailView(capture: capture)
                } else {
                    EmptyStateView(symbol: "clock", title: "Capture unavailable",
                                   detail: "It may have been forgotten or removed by retention.")
                }
            } else {
                captureList
            }
        }
        .onAppear { reload() }
        .onChange(of: appState.eventCount) { old, new in
            if new < old || !showingOlder { reload() }
        }
    }

    private var captureList: some View {
        VStack(spacing: 6) {
            if captures.isEmpty {
                EmptyStateView(symbol: "macwindow", title: "No saved captures",
                               detail: "Once capture is running, screenshots and the text Sutra read will appear here.")
            } else {
                List(captures) { row in
                    Button {
                        selectedCapture = row.id
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(row.event.windowTitle ?? "Untitled window")
                                    .font(.system(size: 12, weight: .medium))
                                    .lineLimit(1)
                                let time = Date(timeIntervalSince1970: row.event.timestampStart)
                                Text("\(row.event.appId ?? "Unknown app") · \(time.formatted(date: .abbreviated, time: .shortened))")
                                    .font(.system(size: 10))
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").foregroundStyle(.secondary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.vertical, 3)
                }
                .listStyle(.plain)
                HStack {
                    if showingOlder { Button("Back to latest", action: reload) }
                    Spacer()
                    if captures.count == 100, let last = captures.last {
                        Button("Older captures") {
                            let older = appState.memory.recentCaptures(before: last)
                            if !older.isEmpty {
                                showingOlder = true
                                captures = older
                            }
                        }
                    }
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11))
                .padding(.horizontal, 12)
                .padding(.bottom, 6)
            }
        }
    }

    private func reload() {
        showingOlder = false
        captures = appState.memory.recentCaptures()
    }

    private var diagnosticsView: some View {
        TimelineView(.periodic(from: .now, by: 2)) { _ in
            let lines = appState.diagnostics.lines
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Local log · up to 200 entries")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button(copied ? "Copied" : "Copy log") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(lines.joined(separator: "\n"), forType: .string)
                        copied = true
                    }
                    .disabled(lines.isEmpty)
                    Button("Show log") {
                        NSWorkspace.shared.activateFileViewerSelecting([Paths.diagnosticsPath])
                    }
                    .disabled(lines.isEmpty)
                }
                if lines.isEmpty {
                    EmptyStateView(symbol: "list.bullet.rectangle", title: "No log entries",
                                   detail: "Capture and analysis status will appear as Sutra runs.")
                } else {
                    ScrollView {
                        Text(lines.reversed().joined(separator: "\n\n"))
                            .font(.system(size: 10, design: .monospaced))
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 8)
        }
    }
}

private struct CaptureDetailView: View {
    let capture: CaptureHistoryRow

    private var rulesSummary: String {
        let event = capture.event
        guard OpenLoopDetector.classify(event) != nil else { return "This app or window did not match a task context." }
        let candidates = OpenLoopDetector.candidates(for: event)
        guard !candidates.isEmpty else { return "The current built-in rules found no matches in this capture." }
        let held = candidates.filter { $0.holdUntil != nil }.count
        return "\(candidates.count) rule matches in this capture · \(held) subject to a waiting period"
    }

    var body: some View {
        let event = capture.event
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                Text(event.windowTitle ?? "Untitled window").font(.headline)
                let start = Date(timeIntervalSince1970: event.timestampStart)
                Text("\(event.appId ?? "Unknown app") · \(start.formatted(date: .abbreviated, time: .standard))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if let saved = capture.savedScreenshot, let image = NSImage(contentsOf: saved) {
                    Image(nsImage: image)
                        .resizable()
                        .scaledToFit()
                        .accessibilityLabel("Saved screen capture")
                    Button("Reveal screenshot in Finder") { NSWorkspace.shared.activateFileViewerSelecting([saved]) }
                        .font(.caption)
                } else {
                    Text("No screenshot file is available for this capture.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text("Recognized text").font(.headline)
                Text(event.ocrText.flatMap { $0.isEmpty ? nil : $0 } ?? "No screen text was recognized.")
                    .font(.system(size: 11))
                    .textSelection(.enabled)
                Text(rulesSummary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
        }
    }
}
