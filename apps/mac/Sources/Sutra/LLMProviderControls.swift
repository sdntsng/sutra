import SwiftUI

struct LLMProviderControls: View {
    @EnvironmentObject private var appState: AppState
    @State private var authorizationCode = ""

    var body: some View {
        let provider = appState.providerConfig.llm.provider
        Group {
            Picker("Open-loop LLM", selection: Binding(
                get: { appState.providerConfig.llm.provider },
                set: appState.selectModelProvider
            )) {
                ForEach(LlmProviderKind.allCases) { Text($0.label).tag($0) }
            }
            .disabled(appState.openRouterExchanging)
            if provider != .none {
                TextField("Model", text: Binding(
                    get: { appState.providerConfig.llm.model ?? provider.defaultModel },
                    set: { appState.providerConfig.llm.model = $0 }
                ))
                if provider == .ollama || provider == .openaiCompatible {
                    TextField("Base URL", text: Binding(
                        get: { appState.providerConfig.llm.baseUrl ?? provider.defaultBaseUrl },
                        set: { appState.providerConfig.llm.baseUrl = $0 }
                    ))
                }
                if provider == .openRouter {
                    openRouterControls
                } else if provider.needsApiKey || provider == .openaiCompatible {
                    SecureField("API key", text: Binding(
                        get: { appState.providerConfig.llm.apiKey ?? "" },
                        set: { appState.providerConfig.llm.apiKey = $0.isEmpty ? nil : $0 }
                    ))
                }
                if appState.modelNeedsRemoteConsent {
                    Toggle("Allow remote analysis of recent screen text", isOn: $appState.remoteAnalysisEnabled)
                        .disabled(appState.openRouterAuthorizing || (provider == .openRouter && !appState.openRouterConnected))
                    Text("The selected provider can receive OCR text from eligible captures up to one hour old. OCR can include other windows visible on the display. Provider usage may incur charges.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Button(appState.modelTestRunning ? "Testing…" : "Test connection") {
                    Task { await appState.testModel() }
                }
                .disabled(appState.modelTestRunning || appState.openRouterAuthorizing ||
                          (provider == .openRouter && !appState.openRouterConnected))
                Text("The test sends a short sample prompt.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if let note = appState.modelNote {
                    Text(note).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }

    @ViewBuilder
    private var openRouterControls: some View {
        if appState.openRouterAuthorizing {
            Text("Authorize in the browser, then paste the one-time code here. Capture is paused during sign-in.")
                .font(.caption)
            SecureField("One-time code", text: $authorizationCode)
                .disabled(appState.openRouterExchanging)
            HStack {
                Button(appState.openRouterExchanging ? "Connecting…" : "Connect") {
                    let code = authorizationCode
                    authorizationCode = ""
                    Task { await appState.finishOpenRouterConnection(code: code) }
                }
                .disabled(appState.openRouterExchanging || authorizationCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button("Cancel") {
                    authorizationCode = ""
                    appState.cancelOpenRouterConnection()
                }
                .disabled(appState.openRouterExchanging)
            }
        } else if appState.openRouterConnected {
            HStack {
                Text("Signed in to OpenRouter")
                Button("Disconnect", action: appState.disconnectOpenRouter)
            }
            Link("Manage OpenRouter keys", destination: URL(string: "https://openrouter.ai/settings/keys")!)
                .font(.caption)
        } else {
            Button("Sign in with OpenRouter", action: appState.beginOpenRouterConnection)
        }
        if let message = appState.openRouterMessage {
            Text(message).font(.caption).foregroundStyle(.secondary)
        }
    }
}
