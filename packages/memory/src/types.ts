export type MemorySource =
  | "screen"
  | "app"
  | "browser"
  | "call"
  | "chat"
  | "system";

export interface MemoryEvent {
  id: string;
  timestamp_start: number;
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
  time_range?: { start?: number; end?: number };
  source?: string;
  app?: string;
}

export interface MemoryHit {
  id: string;
  excerpt: string;
  timestamp: number;
  source: string;
  app_id: string | null;
  window_title: string | null;
  url: string | null;
  relevance_score: number;
  jump_link: string;
}

export interface TimelineBucket {
  start: number;
  end: number;
  label: string;
  apps: { app_id: string; count: number }[];
  event_count: number;
  sample_titles: string[];
}

export interface OpenTask {
  id: string;
  event_id: string | null;
  title: string;
  source: string | null;
  app_id: string | null;
  context_snippet: string | null;
  kind: string;
  staleness_hours: number;
  status: "open" | "dismissed" | "snoozed" | string;
  snoozed_until: number | null;
  created_at: number;
  updated_at: number;
}

export interface DaySummary {
  day: string;
  summary_text: string;
  event_count: number;
  apps: string[];
  created_at: number;
  updated_at: number;
}
