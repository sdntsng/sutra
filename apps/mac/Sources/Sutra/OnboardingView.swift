import AppKit
import SwiftUI

struct OnboardingView: View {
    @EnvironmentObject private var appState: AppState
    @State private var step = 0
    @State private var screen = PermissionsHelper.screenRecordingStatus()
    @State private var memoryTestResult: String?
    @State private var llmTestResult: String?
    @State private var copiedMcp = false

    private let totalSteps = 4

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Welcome to Sutra")
                        .font(.system(size: 14, weight: .semibold))
                    Text("Step \(step + 1) of \(totalSteps) · Base mode stays 100% local")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("Skip (local defaults)") {
                    appState.completeOnboarding(keepLocalDefaults: true)
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
            }
            .padding(12)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    switch step {
                    case 0: permissionsStep
                    case 1: memoryProviderStep
                    case 2: aiAndEmbeddingsStep
                    default: connectMcpStep
                    }
                }
                .padding(12)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            Divider()

            HStack {
                if step > 0 {
                    Button("Back") { step -= 1 }
                }
                Spacer()
                if step < totalSteps - 1 {
                    Button("Continue") { step += 1 }
                        .buttonStyle(.borderedProminent)
                } else {
                    Button("Finish setup") {
                        appState.completeOnboarding(keepLocalDefaults: false)
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
            .padding(12)
        }
        .frame(width: 400, height: 540)
        .background(Color(nsColor: .windowBackgroundColor))
        .onAppear { screen = PermissionsHelper.screenRecordingStatus() }
    }

    // MARK: - Step 1: Permissions

    private var permissionsStep: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("1. Local screen capture")
                .font(.system(size: 13, weight: .semibold))
            Text("Sutra captures your focused display locally with Apple Vision OCR into one SQLite file. Password managers are excluded from the frame automatically.")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)

            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Screen Recording")
                        .font(.system(size: 12, weight: .medium))
                    Text(screen == .granted ? "Granted" : "Required to capture screen text")
                        .font(.system(size: 11))
                        .foregroundStyle(screen == .granted ? .green : .orange)
                }
                Spacer()
                if screen != .granted {
                    Button("Grant") {
                        PermissionsHelper.requestScreenRecording()
                        screen = PermissionsHelper.screenRecordingStatus()
                    }
                    Button("Settings") { PermissionsHelper.openScreenRecordingSettings() }
                } else {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(.green)
                }
            }
            .padding(10)
            .background(Color.secondary.opacity(0.08))
            .clipShape(RoundedRectangle(cornerRadius: 8))

            Text("Next, you can optionally plug in a memory provider (like Brainy), local Ollama, or your own API keys — or keep everything 100% local and rule-based.")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
        }
    }

    // MARK: - Step 2: Memory Provider

    private var memoryProviderStep: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("2. Choose a memory provider")
                .font(.system(size: 13, weight: .semibold))
            Text("Local SQLite always stays active for offline capture, timelines and Forget. Optionally add a governed long-term memory provider:")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)

            ForEach(MemoryProviderKind.allCases) { option in
                memoryOptionRow(option)
            }

            if appState.providerConfig.memory.provider != .local && !appState.providerConfig.memory.provider.isComingSoon {
                VStack(alignment: .leading, spacing: 8) {
                    TextField(
                        "Base URL",
                        text: Binding(
                            get: { appState.providerConfig.memory.baseUrl ?? appState.providerConfig.memory.provider.defaultBaseUrl },
                            set: { appState.providerConfig.memory.baseUrl = $0 }
                        )
                    )
                    .textFieldStyle(.roundedBorder)

                    if appState.providerConfig.memory.provider == .brainyLocal {
                        HStack(spacing: 8) {
                            TextField(
                                "Tenant ID",
                                text: Binding(
                                    get: { appState.providerConfig.memory.tenantId ?? "sutra" },
                                    set: { appState.providerConfig.memory.tenantId = $0 }
                                )
                            )
                            .textFieldStyle(.roundedBorder)
                            TextField(
                                "Subject ID",
                                text: Binding(
                                    get: { appState.providerConfig.memory.subjectId ?? "local" },
                                    set: { appState.providerConfig.memory.subjectId = $0 }
                                )
                            )
                            .textFieldStyle(.roundedBorder)
                        }
                    }

                    SecureField(
                        appState.providerConfig.memory.provider == .brainyLocal
                            ? "API key (optional for local Brainy)"
                            : "API key",
                        text: Binding(
                            get: { appState.providerConfig.memory.apiKey ?? "" },
                            set: { appState.providerConfig.memory.apiKey = $0.isEmpty ? nil : $0 }
                        )
                    )
                    .textFieldStyle(.roundedBorder)

                    HStack {
                        Button("Test connection") {
                            let cfg = appState.providerConfig.memory
                            Task {
                                let res = await ProviderHealthChecker.testMemory(cfg)
                                await MainActor.run { memoryTestResult = res.message }
                            }
                        }
                        if let msg = memoryTestResult {
                            Text(msg)
                                .font(.system(size: 10))
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }
                }
                .padding(.top, 4)
            }
        }
    }

    private func memoryOptionRow(_ option: MemoryProviderKind) -> some View {
        let selected = appState.providerConfig.memory.provider == option
        return Button {
            guard !option.isComingSoon else { return }
            appState.providerConfig.memory.provider = option
            appState.providerConfig.memory.baseUrl = option.defaultBaseUrl
            memoryTestResult = nil
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(option.isComingSoon ? Color.secondary.opacity(0.4) : (selected ? Color.accentColor : Color.secondary))
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(option.label)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(option.isComingSoon ? .secondary : .primary)
                        if option.isComingSoon {
                            Text("Coming soon")
                                .font(.system(size: 9, weight: .semibold))
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(Color.orange.opacity(0.18))
                                .foregroundStyle(.orange)
                                .clipShape(RoundedRectangle(cornerRadius: 4))
                        }
                    }
                    Text(option.subtitle)
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                }
                Spacer()
            }
            .padding(8)
            .background(selected ? Color.accentColor.opacity(0.1) : Color.secondary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .disabled(option.isComingSoon)
    }

    // MARK: - Step 3: LLM & Embeddings

    private var aiAndEmbeddingsStep: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("3. Open-loop LLM & embeddings (optional)")
                .font(.system(size: 13, weight: .semibold))
            Text("Keep built-in rules & keyword search for zero setup, or enable local Ollama / your own API key for smarter task extraction, auto-closure on reply, and semantic search.")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)

            VStack(alignment: .leading, spacing: 6) {
                Text("Open-loop task intelligence")
                    .font(.system(size: 11, weight: .semibold))
                Picker("Open-loop LLM", selection: Binding(
                    get: { appState.providerConfig.llm.provider },
                    set: { next in
                        appState.providerConfig.llm.provider = next
                        appState.providerConfig.llm.baseUrl = next.defaultBaseUrl
                        appState.providerConfig.llm.model = next.defaultModel
                        llmTestResult = nil
                    }
                )) {
                    ForEach(LlmProviderKind.allCases) { p in
                        Text(p.label).tag(p)
                    }
                }
                .labelsHidden()

                if appState.providerConfig.llm.provider != .none {
                    TextField(
                        "Model",
                        text: Binding(
                            get: { appState.providerConfig.llm.model ?? appState.providerConfig.llm.provider.defaultModel },
                            set: { appState.providerConfig.llm.model = $0 }
                        )
                    )
                    .textFieldStyle(.roundedBorder)

                    if appState.providerConfig.llm.provider == .ollama || appState.providerConfig.llm.provider == .openaiCompatible {
                        TextField(
                            "Base URL",
                            text: Binding(
                                get: { appState.providerConfig.llm.baseUrl ?? appState.providerConfig.llm.provider.defaultBaseUrl },
                                set: { appState.providerConfig.llm.baseUrl = $0 }
                            )
                        )
                        .textFieldStyle(.roundedBorder)
                    }

                    if appState.providerConfig.llm.provider.needsApiKey || appState.providerConfig.llm.provider == .openaiCompatible {
                        SecureField(
                            "API key",
                            text: Binding(
                                get: { appState.providerConfig.llm.apiKey ?? "" },
                                set: { appState.providerConfig.llm.apiKey = $0.isEmpty ? nil : $0 }
                            )
                        )
                        .textFieldStyle(.roundedBorder)
                    }

                    if appState.providerConfig.llm.provider == .ollama {
                        HStack {
                            Button("Test Ollama") {
                                let base = appState.providerConfig.llm.baseUrl
                                let model = appState.providerConfig.llm.model
                                Task {
                                    let res = await ProviderHealthChecker.testOllama(baseUrl: base, model: model)
                                    await MainActor.run { llmTestResult = res.message }
                                }
                            }
                            if let msg = llmTestResult {
                                Text(msg).font(.system(size: 10)).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            .padding(10)
            .background(Color.secondary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 8))

            VStack(alignment: .leading, spacing: 6) {
                Text("Embedding model (semantic search)")
                    .font(.system(size: 11, weight: .semibold))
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
                .labelsHidden()

                if appState.providerConfig.embedding.provider != .none {
                    TextField(
                        "Embedding model",
                        text: Binding(
                            get: { appState.providerConfig.embedding.model ?? appState.providerConfig.embedding.provider.defaultModel },
                            set: { appState.providerConfig.embedding.model = $0 }
                        )
                    )
                    .textFieldStyle(.roundedBorder)

                    if appState.providerConfig.embedding.provider.needsApiKey || appState.providerConfig.embedding.provider == .openaiCompatible {
                        SecureField(
                            "Embedding API key",
                            text: Binding(
                                get: { appState.providerConfig.embedding.apiKey ?? "" },
                                set: { appState.providerConfig.embedding.apiKey = $0.isEmpty ? nil : $0 }
                            )
                        )
                        .textFieldStyle(.roundedBorder)
                    }
                }
            }
            .padding(10)
            .background(Color.secondary.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
    }

    // MARK: - Step 4: Connect MCP

    private var connectMcpStep: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("4. Connect Claude or Cursor")
                .font(.system(size: 13, weight: .semibold))
            Text("Your provider choices are saved locally with 0600 permissions so both Sutra.app and the MCP server share them.")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)

            VStack(alignment: .leading, spacing: 6) {
                Text("Claude Code")
                    .font(.system(size: 11, weight: .semibold))
                Text("claude mcp add sutra -- npx -y sutra-mcp")
                    .font(.system(size: 10, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.secondary.opacity(0.1))
                    .clipShape(RoundedRectangle(cornerRadius: 6))
                Button(copiedMcp ? "Copied!" : "Copy command") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString("claude mcp add sutra -- npx -y sutra-mcp", forType: .string)
                    copiedMcp = true
                }
                .font(.system(size: 11))
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("Summary")
                    .font(.system(size: 11, weight: .semibold))
                Text("• Memory: \(appState.providerConfig.memory.provider.label)")
                Text("• Open-loop LLM: \(appState.providerConfig.llm.provider.label)")
                Text("• Embeddings: \(appState.providerConfig.embedding.provider.label)")
            }
            .font(.system(size: 11))
            .foregroundStyle(.secondary)
            .padding(.top, 4)
        }
    }
}
