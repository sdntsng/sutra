import Foundation

// MARK: - Provider catalogs (mirror packages/memory/src/providers.ts)

enum MemoryProviderKind: String, CaseIterable, Codable, Identifiable {
    case local = "local"
    case brainyLocal = "brainy-local"
    case brainyCloud = "brainy-cloud"
    case mem0 = "mem0"
    case supermemory = "supermemory"
    case zep = "zep"
    case custom = "custom"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .local: return "Built-in SQLite (default)"
        case .brainyLocal: return "Brainy (local)"
        case .brainyCloud: return "Brainy Cloud (API key)"
        case .mem0: return "Mem0 (BYO key)"
        case .supermemory: return "Supermemory (BYO key)"
        case .zep: return "Zep (BYO key)"
        case .custom: return "Custom HTTP provider"
        }
    }

    var subtitle: String {
        switch self {
        case .local:
            return "Single local SQLite + FTS5 file on this Mac. Zero external services."
        case .brainyLocal:
            return "Self-hosted Brainy on localhost:8080 for governed long-term memory and hybrid recall."
        case .brainyCloud:
            return "Managed Brainy hosted memory with an API key — coming soon."
        case .mem0:
            return "Sync screen memories and search via Mem0 Platform or self-hosted Mem0."
        case .supermemory:
            return "Sync and search memories with your Supermemory API key."
        case .zep:
            return "Sync and search sessions with your Zep API key."
        case .custom:
            return "Any HTTP endpoint exposing POST /ingest and GET /search."
        }
    }

    var defaultBaseUrl: String {
        switch self {
        case .local: return "http://127.0.0.1:8080"
        case .brainyLocal: return "http://127.0.0.1:8080"
        case .brainyCloud: return "https://api.brainy.tryvinci.com"
        case .mem0: return "https://api.mem0.ai"
        case .supermemory: return "https://api.supermemory.ai"
        case .zep: return "https://api.getzep.com"
        case .custom: return "http://127.0.0.1:8787"
        }
    }

    var isComingSoon: Bool { self == .brainyCloud }
    var needsApiKey: Bool { self == .mem0 || self == .supermemory || self == .zep || self == .brainyCloud }
}

enum LlmProviderKind: String, CaseIterable, Codable, Identifiable {
    case none = "none"
    case ollama = "ollama"
    case openai = "openai"
    case anthropic = "anthropic"
    case gemini = "gemini"
    case openaiCompatible = "openai-compatible"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .none: return "Built-in rules (default)"
        case .ollama: return "Ollama (local)"
        case .openai: return "OpenAI (BYO key)"
        case .anthropic: return "Anthropic (BYO key)"
        case .gemini: return "Google Gemini (BYO key)"
        case .openaiCompatible: return "OpenAI-compatible"
        }
    }

    var defaultBaseUrl: String {
        switch self {
        case .none, .ollama: return "http://127.0.0.1:11434"
        case .openai: return "https://api.openai.com/v1"
        case .anthropic: return "https://api.anthropic.com"
        case .gemini: return "https://generativelanguage.googleapis.com/v1beta"
        case .openaiCompatible: return "http://127.0.0.1:1234/v1"
        }
    }

    var defaultModel: String {
        switch self {
        case .none, .ollama: return "qwen2.5:3b"
        case .openai: return "gpt-4o-mini"
        case .anthropic: return "claude-haiku-4-5-20251001"
        case .gemini: return "gemini-2.5-flash"
        case .openaiCompatible: return "local-model"
        }
    }

    var needsApiKey: Bool { self == .openai || self == .anthropic || self == .gemini }
}

enum EmbeddingProviderKind: String, CaseIterable, Codable, Identifiable {
    case none = "none"
    case ollama = "ollama"
    case openai = "openai"
    case gemini = "gemini"
    case openaiCompatible = "openai-compatible"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .none: return "Keyword FTS5 only (default)"
        case .ollama: return "Ollama (local)"
        case .openai: return "OpenAI (BYO key)"
        case .gemini: return "Google Gemini (BYO key)"
        case .openaiCompatible: return "OpenAI-compatible"
        }
    }

    var defaultBaseUrl: String {
        switch self {
        case .none, .ollama: return "http://127.0.0.1:11434"
        case .openai: return "https://api.openai.com/v1"
        case .gemini: return "https://generativelanguage.googleapis.com/v1beta"
        case .openaiCompatible: return "http://127.0.0.1:1234/v1"
        }
    }

    var defaultModel: String {
        switch self {
        case .none, .ollama: return "nomic-embed-text"
        case .openai: return "text-embedding-3-small"
        case .gemini: return "text-embedding-004"
        case .openaiCompatible: return "text-embedding-nomic-embed-text-v1.5"
        }
    }

    var needsApiKey: Bool { self == .openai || self == .gemini }
}

// MARK: - Shared JSON config (`~/Library/Application Support/Sutra/providers.json`)

struct LlmProviderConfig: Codable, Equatable {
    var provider: LlmProviderKind = .none
    var baseUrl: String? = "http://127.0.0.1:11434"
    var model: String? = "qwen2.5:3b"
    var apiKey: String? = nil

    enum CodingKeys: String, CodingKey {
        case provider
        case baseUrl = "base_url"
        case model
        case apiKey = "api_key"
    }
}

struct EmbeddingProviderConfig: Codable, Equatable {
    var provider: EmbeddingProviderKind = .none
    var baseUrl: String? = "http://127.0.0.1:11434"
    var model: String? = "nomic-embed-text"
    var apiKey: String? = nil

    enum CodingKeys: String, CodingKey {
        case provider
        case baseUrl = "base_url"
        case model
        case apiKey = "api_key"
    }
}

struct MemoryProviderConfig: Codable, Equatable {
    var provider: MemoryProviderKind = .local
    var baseUrl: String? = "http://127.0.0.1:8080"
    var apiKey: String? = nil
    var tenantId: String? = "sutra"
    var subjectId: String? = "local"
    var userId: String? = nil

    enum CodingKeys: String, CodingKey {
        case provider
        case baseUrl = "base_url"
        case apiKey = "api_key"
        case tenantId = "tenant_id"
        case subjectId = "subject_id"
        case userId = "user_id"
    }
}

struct ProviderConfig: Codable, Equatable {
    var version: Int = 1
    var onboardingCompleted: Bool = false
    var llm: LlmProviderConfig = LlmProviderConfig()
    var embedding: EmbeddingProviderConfig = EmbeddingProviderConfig()
    var memory: MemoryProviderConfig = MemoryProviderConfig()

    enum CodingKeys: String, CodingKey {
        case version
        case onboardingCompleted = "onboarding_completed"
        case llm
        case embedding
        case memory
    }
}

enum ProviderConfigStore {
    static func load() -> ProviderConfig {
        let url = Paths.providersConfigPath
        guard let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(ProviderConfig.self, from: data)
        else {
            return ProviderConfig()
        }
        return decoded
    }

    static func save(_ config: ProviderConfig) {
        Paths.ensureDirectories()
        let url = Paths.providersConfigPath
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(config) else { return }
        try? data.write(to: url, options: .atomic)
        // Owner read/write only: API keys may live in this file.
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}

// MARK: - Live connection checks & local Brainy sync

enum ProviderHealthChecker {
    static func testMemory(_ cfg: MemoryProviderConfig) async -> (ok: Bool, message: String) {
        switch cfg.provider {
        case .local:
            return (true, "Built-in local SQLite ready.")
        case .brainyCloud:
            return (false, "Brainy Cloud (API key) is coming soon. Use Brainy (local) today.")
        case .brainyLocal:
            let base = (cfg.baseUrl ?? cfg.provider.defaultBaseUrl).trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
            guard let url = URL(string: "\(base)/healthz") else {
                return (false, "Invalid Brainy URL.")
            }
            var req = URLRequest(url: url, timeoutInterval: 3)
            req.httpMethod = "GET"
            do {
                let (_, res) = try await URLSession.shared.data(for: req)
                if let http = res as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                    return (true, "Brainy local reachable at \(base).")
                }
                return (false, "Brainy returned an unexpected status at \(base)/healthz.")
            } catch {
                return (false, "Not reachable at \(base). Start Brainy locally with docker compose up -d.")
            }
        case .mem0, .supermemory, .zep:
            let key = (cfg.apiKey ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return key.isEmpty
                ? (false, "Enter an API key for \(cfg.provider.label).")
                : (true, "\(cfg.provider.label) configured.")
        case .custom:
            let base = (cfg.baseUrl ?? cfg.provider.defaultBaseUrl).trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
            guard let url = URL(string: "\(base)/healthz") else {
                return (false, "Invalid custom URL.")
            }
            var req = URLRequest(url: url, timeoutInterval: 3)
            if let key = cfg.apiKey, !key.isEmpty {
                req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
            }
            do {
                let (_, res) = try await URLSession.shared.data(for: req)
                if let http = res as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                    return (true, "Custom provider reachable at \(base).")
                }
                return (false, "Custom provider responded non-200 at \(base)/healthz.")
            } catch {
                return (false, "Custom provider not reachable at \(base).")
            }
        }
    }

    static func testOllama(baseUrl: String?, model: String?) async -> (ok: Bool, message: String) {
        let base = (baseUrl ?? "http://127.0.0.1:11434").trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        guard let url = URL(string: "\(base)/api/tags") else {
            return (false, "Invalid Ollama URL.")
        }
        let req = URLRequest(url: url, timeoutInterval: 3)
        do {
            let (data, res) = try await URLSession.shared.data(for: req)
            guard let http = res as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                return (false, "Ollama responded with an error at \(base).")
            }
            let target = (model ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !target.isEmpty,
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let models = json["models"] as? [[String: Any]] {
                let names = models.compactMap { $0["name"] as? String }
                if names.contains(where: { $0 == target || $0.hasPrefix("\(target):") }) {
                    return (true, "Ollama ready with \(target).")
                }
                return (true, "Ollama reachable. Run: ollama pull \(target)")
            }
            return (true, "Ollama reachable at \(base).")
        } catch {
            return (false, "Ollama not reachable at \(base).")
        }
    }
}

/// Optional live ingest push to local Brainy when selected as the memory provider.
enum BrainyLocalSyncer {
    static func push(event: MemoryEventRecord, config: MemoryProviderConfig) async {
        guard config.provider == .brainyLocal else { return }
        let ocr = (event.ocrText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard ocr.count > 20 else { return }

        let base = (config.baseUrl ?? config.provider.defaultBaseUrl)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        guard let url = URL(string: "\(base)/ingest") else { return }

        let title = event.windowTitle ?? ""
        let header = [event.appId, title.isEmpty ? nil : title, event.url]
            .compactMap { $0 }
            .joined(separator: " · ")
        let content = header.isEmpty ? String(ocr.prefix(3500)) : "[\(header)]\n\(String(ocr.prefix(3500)))"

        let formatter = ISO8601DateFormatter()
        let observedAt = formatter.string(from: Date(timeIntervalSince1970: event.timestampStart))
        let payload: [String: Any] = [
            "tenant_id": config.tenantId ?? "sutra",
            "subject_id": config.subjectId ?? "local",
            "source_type": "conversation",
            "idempotency_key": "sutra:\(event.id)",
            "metadata": [
                "observed_at": observedAt,
                "sutra_event_id": event.id,
                "app_id": event.appId ?? "",
                "window_title": title,
                "url": event.url ?? "",
            ],
            "messages": [
                ["role": "user", "content": content]
            ],
        ]
        guard let body = try? JSONSerialization.data(withJSONObject: payload) else { return }

        var req = URLRequest(url: url, timeoutInterval: 8)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let key = config.apiKey, !key.isEmpty {
            req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        }
        req.httpBody = body
        _ = try? await URLSession.shared.data(for: req)
    }
}
