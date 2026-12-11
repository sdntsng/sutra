import fs from "node:fs";
import path from "node:path";
import { defaultDataDir } from "./schema.js";
import type {
  EmbeddingProviderKind,
  LlmProviderKind,
  MemoryProviderKind,
  ProviderConfig,
  PublicProviderConfig,
} from "./types.js";

export const PROVIDER_CONFIG_VERSION = 1;

export interface ProviderOption<K extends string> {
  id: K;
  label: string;
  description: string;
  defaultBaseUrl?: string;
  defaultModel?: string;
  needsApiKey?: boolean;
  comingSoon?: boolean;
}

export const LLM_PROVIDERS: readonly ProviderOption<LlmProviderKind>[] = [
  {
    id: "none",
    label: "Built-in rules (default)",
    description: "Deterministic regex + time heuristics. Zero network, zero LLM.",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    description: "Run a local model on your Mac via Ollama. Private, on-device.",
    defaultBaseUrl: "http://127.0.0.1:11434",
    defaultModel: "qwen2.5:3b",
  },
  {
    id: "openai",
    label: "OpenAI (BYO key)",
    description: "Fast structured extraction and reply drafts with your OpenAI API key.",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    needsApiKey: true,
  },
  {
    id: "anthropic",
    label: "Anthropic (BYO key)",
    description: "Use Claude Haiku with your Anthropic API key.",
    defaultBaseUrl: "https://api.anthropic.com",
    defaultModel: "claude-haiku-4-5-20251001",
    needsApiKey: true,
  },
  {
    id: "gemini",
    label: "Google Gemini (BYO key)",
    description: "Use Gemini Flash with your Google AI API key.",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    needsApiKey: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    description: "Browser sign-in in the Mac app. Set SUTRA_LLM_API_KEY to use OpenRouter from the CLI.",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    needsApiKey: true,
  },
  {
    id: "openai-compatible",
    label: "OpenAI-compatible (OpenRouter, Groq, LM Studio…)",
    description: "Any server speaking /v1/chat/completions.",
    defaultBaseUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
  },
] as const;

export const EMBEDDING_PROVIDERS: readonly ProviderOption<EmbeddingProviderKind>[] = [
  {
    id: "none",
    label: "Keyword FTS5 only (default)",
    description: "Fast SQLite FTS5 search with zero extra models.",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    description: "Local embeddings via Ollama (default nomic-embed-text).",
    defaultBaseUrl: "http://127.0.0.1:11434",
    defaultModel: "nomic-embed-text",
  },
  {
    id: "openai",
    label: "OpenAI (BYO key)",
    description: "OpenAI text-embedding-3-small via /v1/embeddings.",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "text-embedding-3-small",
    needsApiKey: true,
  },
  {
    id: "gemini",
    label: "Google Gemini (BYO key)",
    description: "Gemini text-embedding-004 via Google AI API.",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "text-embedding-004",
    needsApiKey: true,
  },
  {
    id: "openai-compatible",
    label: "OpenAI-compatible (LM Studio, Voyage, OpenRouter…)",
    description: "Any server speaking /v1/embeddings.",
    defaultBaseUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "text-embedding-nomic-embed-text-v1.5",
  },
] as const;

export const MEMORY_PROVIDERS: readonly ProviderOption<MemoryProviderKind>[] = [
  {
    id: "local",
    label: "Built-in SQLite (default)",
    description: "Single local SQLite + FTS5 file on your Mac. Zero external services.",
  },
  {
    id: "brainy-local",
    label: "Brainy (local)",
    description:
      "Self-hosted Brainy (github.com/tryvinci/brainy) on localhost:8080 for governed long-term memory, corrections, and hybrid recall.",
    defaultBaseUrl: "http://127.0.0.1:8080",
  },
  {
    id: "brainy-cloud",
    label: "Brainy Cloud (API key)",
    description: "Managed Brainy hosted memory with an API key — coming soon.",
    defaultBaseUrl: "https://api.brainy.tryvinci.com",
    needsApiKey: true,
    comingSoon: true,
  },
  {
    id: "mem0",
    label: "Mem0 (BYO key)",
    description: "Sync screen memories and search via Mem0 Platform or self-hosted Mem0.",
    defaultBaseUrl: "https://api.mem0.ai",
    needsApiKey: true,
  },
  {
    id: "supermemory",
    label: "Supermemory (BYO key)",
    description: "Sync and search memories with your Supermemory API key.",
    defaultBaseUrl: "https://api.supermemory.ai",
    needsApiKey: true,
  },
  {
    id: "zep",
    label: "Zep (BYO key)",
    description: "Sync and search sessions with your Zep API key.",
    defaultBaseUrl: "https://api.getzep.com",
    needsApiKey: true,
  },
  {
    id: "custom",
    label: "Custom HTTP memory provider",
    description: "Any HTTP endpoint exposing POST /ingest and GET /search.",
    defaultBaseUrl: "http://127.0.0.1:8787",
  },
] as const;

export function defaultProviderConfig(): ProviderConfig {
  return {
    version: PROVIDER_CONFIG_VERSION,
    onboarding_completed: false,
    llm: {
      provider: "none",
      base_url: "http://127.0.0.1:11434",
      model: "qwen2.5:3b",
    },
    embedding: {
      provider: "none",
      base_url: "http://127.0.0.1:11434",
      model: "nomic-embed-text",
    },
    memory: {
      provider: "local",
      base_url: "http://127.0.0.1:8080",
      tenant_id: "sutra",
      subject_id: "local",
    },
  };
}

export function providersConfigPath(dataDir = defaultDataDir()): string {
  return path.join(dataDir, "providers.json");
}

function cleanStr(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function validLlm(v: unknown): LlmProviderKind {
  return LLM_PROVIDERS.some((p) => p.id === v) ? (v as LlmProviderKind) : "none";
}

function validEmbed(v: unknown): EmbeddingProviderKind {
  return EMBEDDING_PROVIDERS.some((p) => p.id === v)
    ? (v as EmbeddingProviderKind)
    : "none";
}

function validMemory(v: unknown): MemoryProviderKind {
  return MEMORY_PROVIDERS.some((p) => p.id === v)
    ? (v as MemoryProviderKind)
    : "local";
}

function envApiKeyFor(kind: string): string | undefined {
  if (kind === "openai") return cleanStr(process.env.OPENAI_API_KEY);
  if (kind === "anthropic") return cleanStr(process.env.ANTHROPIC_API_KEY);
  if (kind === "gemini") return cleanStr(process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY);
  if (kind === "mem0") return cleanStr(process.env.MEM0_API_KEY);
  if (kind === "supermemory") return cleanStr(process.env.SUPERMEMORY_API_KEY);
  if (kind === "zep") return cleanStr(process.env.ZEP_API_KEY);
  if (kind === "brainy-local" || kind === "brainy-cloud") {
    return cleanStr(process.env.BRAINY_API_KEY);
  }
  return undefined;
}

/**
 * Load provider configuration from `<dataDir>/providers.json`, then layer
 * environment variable overrides on top.
 */
export function loadProviderConfig(dataDir = defaultDataDir()): ProviderConfig {
  const base = defaultProviderConfig();
  const file = providersConfigPath(dataDir);
  let hasFileEmbedProvider = false;

  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ProviderConfig>;
      base.version = Number(parsed.version) || PROVIDER_CONFIG_VERSION;
      base.onboarding_completed = Boolean(parsed.onboarding_completed);

      if (parsed.llm && typeof parsed.llm === "object") {
        base.llm = {
          provider: validLlm(parsed.llm.provider),
          base_url: cleanStr(parsed.llm.base_url) ?? base.llm.base_url,
          model: cleanStr(parsed.llm.model) ?? base.llm.model,
          api_key: cleanStr(parsed.llm.api_key),
        };
      }
      if (parsed.embedding && typeof parsed.embedding === "object") {
        hasFileEmbedProvider = typeof parsed.embedding.provider === "string";
        base.embedding = {
          provider: validEmbed(parsed.embedding.provider),
          base_url: cleanStr(parsed.embedding.base_url) ?? base.embedding.base_url,
          model: cleanStr(parsed.embedding.model) ?? base.embedding.model,
          api_key: cleanStr(parsed.embedding.api_key),
        };
      }
      if (parsed.memory && typeof parsed.memory === "object") {
        base.memory = {
          provider: validMemory(parsed.memory.provider),
          base_url: cleanStr(parsed.memory.base_url) ?? base.memory.base_url,
          api_key: cleanStr(parsed.memory.api_key),
          tenant_id: cleanStr(parsed.memory.tenant_id) ?? base.memory.tenant_id,
          subject_id: cleanStr(parsed.memory.subject_id) ?? base.memory.subject_id,
          user_id: cleanStr(parsed.memory.user_id),
        };
      }
    } catch {
      // Corrupt or unreadable file: stay on safe local defaults.
    }
  }

  // Env overrides — LLM
  const envLlm = cleanStr(process.env.SUTRA_LLM_PROVIDER);
  if (envLlm) base.llm.provider = validLlm(envLlm);
  const envLlmUrl = cleanStr(process.env.SUTRA_LLM_URL);
  if (envLlmUrl) base.llm.base_url = envLlmUrl;
  else if (base.llm.provider === "ollama" && cleanStr(process.env.SUTRA_OLLAMA_URL)) {
    base.llm.base_url = cleanStr(process.env.SUTRA_OLLAMA_URL);
  }
  const envLlmModel = cleanStr(process.env.SUTRA_LLM_MODEL);
  if (envLlmModel) base.llm.model = envLlmModel;
  const envLlmKey = cleanStr(process.env.SUTRA_LLM_API_KEY) ?? envApiKeyFor(base.llm.provider);
  if (!base.llm.api_key && envLlmKey) base.llm.api_key = envLlmKey;
  if (cleanStr(process.env.SUTRA_LLM_API_KEY)) {
    base.llm.api_key = cleanStr(process.env.SUTRA_LLM_API_KEY);
  }

  // Env overrides — Embeddings (preserve legacy SUTRA_OLLAMA_URL / SUTRA_EMBED_MODEL behavior)
  const envEmbed = cleanStr(process.env.SUTRA_EMBED_PROVIDER);
  const envOllama = cleanStr(process.env.SUTRA_OLLAMA_URL);
  const envEmbedUrl = cleanStr(process.env.SUTRA_EMBED_URL);
  const envEmbedModel = cleanStr(process.env.SUTRA_EMBED_MODEL);
  if (envEmbed) {
    base.embedding.provider = validEmbed(envEmbed);
  } else if (!hasFileEmbedProvider && (envOllama || envEmbedModel)) {
    base.embedding.provider = "ollama";
  }
  if (envEmbedUrl) base.embedding.base_url = envEmbedUrl;
  else if (envOllama && (base.embedding.provider === "ollama" || base.embedding.provider === "none")) {
    base.embedding.base_url = envOllama;
  }
  if (envEmbedModel) base.embedding.model = envEmbedModel;
  const envEmbedKey =
    cleanStr(process.env.SUTRA_EMBED_API_KEY) ?? envApiKeyFor(base.embedding.provider);
  if (!base.embedding.api_key && envEmbedKey) base.embedding.api_key = envEmbedKey;
  if (cleanStr(process.env.SUTRA_EMBED_API_KEY)) {
    base.embedding.api_key = cleanStr(process.env.SUTRA_EMBED_API_KEY);
  }

  // Env overrides — Memory provider
  const envMem = cleanStr(process.env.SUTRA_MEMORY_PROVIDER);
  if (envMem) base.memory.provider = validMemory(envMem);
  const envMemUrl = cleanStr(process.env.SUTRA_MEMORY_URL ?? process.env.SUTRA_BRAINY_URL);
  if (envMemUrl) {
    base.memory.base_url = envMemUrl;
    if (!envMem && cleanStr(process.env.SUTRA_BRAINY_URL) && base.memory.provider === "local") {
      base.memory.provider = "brainy-local";
    }
  }
  if (cleanStr(process.env.SUTRA_BRAINY_TENANT)) {
    base.memory.tenant_id = cleanStr(process.env.SUTRA_BRAINY_TENANT);
  }
  if (cleanStr(process.env.SUTRA_BRAINY_SUBJECT)) {
    base.memory.subject_id = cleanStr(process.env.SUTRA_BRAINY_SUBJECT);
  }
  const envMemKey =
    cleanStr(process.env.SUTRA_MEMORY_API_KEY) ?? envApiKeyFor(base.memory.provider);
  if (!base.memory.api_key && envMemKey) base.memory.api_key = envMemKey;
  if (cleanStr(process.env.SUTRA_MEMORY_API_KEY)) {
    base.memory.api_key = cleanStr(process.env.SUTRA_MEMORY_API_KEY);
  }

  return base;
}

/**
 * Save provider configuration to `<dataDir>/providers.json` with 0600 permissions
 * so any stored API keys are readable only by the current user.
 */
export function saveProviderConfig(
  config: ProviderConfig,
  dataDir = defaultDataDir()
): string {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = providersConfigPath(dataDir);
  const normalized: ProviderConfig = {
    version: PROVIDER_CONFIG_VERSION,
    onboarding_completed: Boolean(config.onboarding_completed),
    llm: {
      provider: validLlm(config.llm.provider),
      ...(cleanStr(config.llm.base_url) ? { base_url: cleanStr(config.llm.base_url) } : {}),
      ...(cleanStr(config.llm.model) ? { model: cleanStr(config.llm.model) } : {}),
      ...(cleanStr(config.llm.api_key) ? { api_key: cleanStr(config.llm.api_key) } : {}),
    },
    embedding: {
      provider: validEmbed(config.embedding.provider),
      ...(cleanStr(config.embedding.base_url)
        ? { base_url: cleanStr(config.embedding.base_url) }
        : {}),
      ...(cleanStr(config.embedding.model) ? { model: cleanStr(config.embedding.model) } : {}),
      ...(cleanStr(config.embedding.api_key) ? { api_key: cleanStr(config.embedding.api_key) } : {}),
    },
    memory: {
      provider: validMemory(config.memory.provider),
      ...(cleanStr(config.memory.base_url) ? { base_url: cleanStr(config.memory.base_url) } : {}),
      ...(cleanStr(config.memory.api_key) ? { api_key: cleanStr(config.memory.api_key) } : {}),
      ...(cleanStr(config.memory.tenant_id) ? { tenant_id: cleanStr(config.memory.tenant_id) } : {}),
      ...(cleanStr(config.memory.subject_id)
        ? { subject_id: cleanStr(config.memory.subject_id) }
        : {}),
      ...(cleanStr(config.memory.user_id) ? { user_id: cleanStr(config.memory.user_id) } : {}),
    },
  };
  fs.writeFileSync(file, JSON.stringify(normalized, null, 2) + "\n", { mode: 0o600 });
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Non-POSIX filesystems.
  }
  return file;
}

/** Never expose raw API keys in status outputs, MCP responses, or logs. */
export function redactProviderConfig(config: ProviderConfig): PublicProviderConfig {
  const memOption = MEMORY_PROVIDERS.find((p) => p.id === config.memory.provider);
  return {
    version: config.version,
    onboarding_completed: config.onboarding_completed,
    llm: {
      provider: config.llm.provider,
      base_url: config.llm.base_url,
      model: config.llm.model,
      has_api_key: Boolean(config.llm.api_key),
    },
    embedding: {
      provider: config.embedding.provider,
      base_url: config.embedding.base_url,
      model: config.embedding.model,
      has_api_key: Boolean(config.embedding.api_key),
    },
    memory: {
      provider: config.memory.provider,
      base_url: config.memory.base_url,
      tenant_id: config.memory.tenant_id,
      subject_id: config.memory.subject_id,
      user_id: config.memory.user_id,
      has_api_key: Boolean(config.memory.api_key),
      ...(memOption?.comingSoon ? { coming_soon: true } : {}),
    },
  };
}
