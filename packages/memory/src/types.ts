export type MemorySource =
  | "screen"
  | "app"
  | "browser"
  | "call"
  | "chat"
  | "system";

export interface MemoryEvent {
  id: string;
  /** Unix seconds. */
  timestamp_start: number;
  /** Unix seconds. Extended by the capture agent while the screen is unchanged. */
  timestamp_end: number;
  source: MemorySource | string;
  app_id?: string | null;
  window_title?: string | null;
  url?: string | null;
  file_path?: string | null;
  ocr_text?: string | null;
  transcript?: string | null;
  tags?: string[];
  screenshot_path?: string | null;
  perceptual_hash?: string | null;
}

export interface SearchFilters {
  /** Unix seconds; start inclusive, end exclusive. */
  time_range?: { start?: number; end?: number };
  source?: string;
  /** Substring of the app bundle id, case-insensitive ("slack", "com.apple.Safari"). */
  app?: string;
}

export interface MemoryHit {
  id: string;
  /** Text around the match, not the start of the screen. */
  excerpt: string;
  timestamp: number;
  /** Local wall-clock time, "YYYY-MM-DD HH:mm". */
  time_local: string;
  source: string;
  app_id: string | null;
  /** Human-readable app name derived from the bundle id. */
  app_name: string;
  window_title: string | null;
  url: string | null;
  /** 0..1, higher is better. Comparable within one result list only. */
  relevance_score: number;
  /** Other captures of the same window around the same time that also matched. */
  similar_count: number;
  jump_link: string;
}

export interface TimelineApp {
  app_id: string;
  name: string;
  count: number;
  /** Estimated time on screen in this bucket. */
  minutes: number;
}

export interface TimelineBucket {
  start: number;
  end: number;
  /** Local time: "YYYY-MM-DD" for day buckets, "YYYY-MM-DD HH:mm" for hours. */
  label: string;
  apps: TimelineApp[];
  event_count: number;
  active_minutes: number;
  sample_titles: string[];
}

export type OpenTaskKind = "commitment" | "unanswered" | "meeting" | "waiting" | "system";

export interface OpenTask {
  id: string;
  event_id: string | null;
  title: string;
  source: string | null;
  app_id: string | null;
  context_snippet: string | null;
  kind: OpenTaskKind | string;
  /** Hours since the loop was first seen. */
  staleness_hours: number;
  status: "open" | "dismissed" | "snoozed" | string;
  snoozed_until: number | null;
  /** When the loop was first seen on screen (unix seconds). */
  created_at: number;
  /** When it was last seen or changed (unix seconds). */
  updated_at: number;
  first_seen_local: string;
  /** Optional structured metadata populated when an LLM task extractor is enabled. */
  counterparty?: string | null;
  owner?: "me" | "them" | string | null;
  due_hint?: string | null;
  suggested_reply?: string | null;
  extractor?: "rules" | "llm" | string | null;
}

export interface DaySummary {
  /** Local calendar day, "YYYY-MM-DD". */
  day: string;
  summary_text: string;
  event_count: number;
  apps: string[];
  created_at: number;
  updated_at: number;
}

export interface MemoryStats {
  data_dir: string;
  db_path: string;
  db_size_bytes: number;
  schema_version: number;
  event_count: number;
  events_last_24h: number;
  first_event_local: string | null;
  last_event_local: string | null;
  seconds_since_last_event: number | null;
  screenshot_count: number;
  embedding_count: number;
  open_task_count: number;
  top_apps_last_24h: { app_id: string; count: number }[];
  /** Mirrors of the menu-bar app's switches; null when the app has never run. */
  capture_paused: boolean | null;
  mcp_enabled: boolean;
  timezone: string;
}

export type LlmProviderKind =
  | "none"
  | "ollama"
  | "openai"
  | "anthropic"
  | "gemini"
  | "openrouter"
  | "openai-compatible";

export type EmbeddingProviderKind =
  | "none"
  | "ollama"
  | "openai"
  | "gemini"
  | "openai-compatible";

export type MemoryProviderKind =
  | "local"
  | "brainy-local"
  | "brainy-cloud"
  | "mem0"
  | "supermemory"
  | "zep"
  | "custom";

export interface LlmProviderConfig {
  provider: LlmProviderKind;
  base_url?: string;
  model?: string;
  api_key?: string;
}

export interface EmbeddingProviderConfig {
  provider: EmbeddingProviderKind;
  base_url?: string;
  model?: string;
  api_key?: string;
}

export interface MemoryProviderConfig {
  provider: MemoryProviderKind;
  base_url?: string;
  api_key?: string;
  /** Brainy / multi-tenant providers. */
  tenant_id?: string;
  subject_id?: string;
  /** Optional user/project id for Mem0 / Supermemory / Zep. */
  user_id?: string;
}

export interface ProviderConfig {
  version: number;
  onboarding_completed: boolean;
  llm: LlmProviderConfig;
  embedding: EmbeddingProviderConfig;
  memory: MemoryProviderConfig;
}

export interface PublicProviderConfig {
  version: number;
  onboarding_completed: boolean;
  llm: Omit<LlmProviderConfig, "api_key"> & { has_api_key: boolean };
  embedding: Omit<EmbeddingProviderConfig, "api_key"> & { has_api_key: boolean };
  memory: Omit<MemoryProviderConfig, "api_key"> & {
    has_api_key: boolean;
    coming_soon?: boolean;
  };
}
