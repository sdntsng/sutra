import type Database from "better-sqlite3";
import { appName } from "./apps.js";
import { MEMORY_PROVIDERS, loadProviderConfig } from "./providers.js";
import { getSetting, setSetting } from "./schema.js";
import { localDayKey } from "./time.js";
import type { MemoryProviderConfig, MemoryProviderKind } from "./types.js";

/**
 * Pluggable external memory providers on top of Sutra's local SQLite capture store.
 *
 * Local SQLite remains the primary fast store for offline capture, timelines,
 * retention, and Forget. When a user opts into an external memory provider:
 *   1. Brainy (local)     — live self-hosted Brainy HTTP API (localhost:8080)
 *   2. Brainy Cloud       — API-key hosted tier (marked coming soon)
 *   3. Other providers    — Mem0, Supermemory, Zep, or custom HTTP endpoint
 */

export interface MemoryProviderOptions {
  provider?: MemoryProviderKind;
  baseUrl?: string;
  apiKey?: string;
  tenantId?: string;
  subjectId?: string;
  userId?: string;
  dataDir?: string;
}

export interface MemoryProviderHealth {
  provider: MemoryProviderKind;
  configured: boolean;
  available: boolean;
  coming_soon?: boolean;
  detail: string;
}

export interface ExternalMemoryHit {
  id: string;
  provider: MemoryProviderKind;
  content: string;
  score: number | null;
  observed_at?: string | null;
  metadata?: Record<string, unknown>;
}

export interface MemoryProviderSyncResult {
  provider: MemoryProviderKind;
  synced: number;
  coming_soon?: boolean;
  error?: string;
}

const SYNC_WATERMARK_KEY = "memory_provider_sync_ts";

function defaultUrlFor(provider: MemoryProviderKind): string {
  return (
    MEMORY_PROVIDERS.find((p) => p.id === provider)?.defaultBaseUrl ?? "http://127.0.0.1:8080"
  );
}

export function resolveMemoryProviderConfig(
  opts?: MemoryProviderOptions
): Required<Pick<MemoryProviderConfig, "provider" | "base_url" | "tenant_id" | "subject_id">> & {
  api_key?: string;
  user_id?: string;
} {
  const cfg = loadProviderConfig(opts?.dataDir).memory;
  const provider = opts?.provider ?? cfg.provider;
  const base_url = (opts?.baseUrl ?? cfg.base_url ?? defaultUrlFor(provider)).replace(/\/+$/, "");
  const api_key = opts?.apiKey ?? cfg.api_key;
  const tenant_id = opts?.tenantId ?? cfg.tenant_id ?? "sutra";
  const subject_id = opts?.subjectId ?? cfg.subject_id ?? "local";
  const user_id = opts?.userId ?? cfg.user_id ?? subject_id;
  return { provider, base_url, api_key, tenant_id, subject_id, user_id };
}

export async function testMemoryProvider(
  opts?: MemoryProviderOptions
): Promise<MemoryProviderHealth> {
  const cfg = resolveMemoryProviderConfig(opts);

  if (cfg.provider === "local") {
    return {
      provider: "local",
      configured: true,
      available: true,
      detail: "Built-in local SQLite + FTS5",
    };
  }

  if (cfg.provider === "brainy-cloud") {
    return {
      provider: "brainy-cloud",
      configured: false,
      available: false,
      coming_soon: true,
      detail:
        "Brainy Cloud (API key) is coming soon. Select Brainy (local) to self-host on localhost:8080 today.",
    };
  }

  if (cfg.provider === "brainy-local") {
    try {
      const res = await fetch(`${cfg.base_url}/healthz`, {
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        return {
          provider: "brainy-local",
          configured: true,
          available: true,
          detail: `Brainy local reachable at ${cfg.base_url} (tenant: ${cfg.tenant_id})`,
        };
      }
      return {
        provider: "brainy-local",
        configured: true,
        available: false,
        detail: `Brainy responded HTTP ${res.status} at ${cfg.base_url}/healthz`,
      };
    } catch {
      return {
        provider: "brainy-local",
        configured: true,
        available: false,
        detail: `Brainy local not reachable at ${cfg.base_url}. Run: git clone https://github.com/tryvinci/brainy && docker compose up -d`,
      };
    }
  }

  if (cfg.provider === "mem0" || cfg.provider === "supermemory" || cfg.provider === "zep") {
    const hasKey = Boolean(cfg.api_key);
    return {
      provider: cfg.provider,
      configured: hasKey,
      available: hasKey,
      detail: hasKey
        ? `${cfg.provider} configured (${cfg.base_url})`
        : `${cfg.provider} API key is missing`,
    };
  }

  // Custom HTTP provider
  try {
    const headers: Record<string, string> = {};
    if (cfg.api_key) headers.Authorization = `Bearer ${cfg.api_key}`;
    const res = await fetch(`${cfg.base_url}/healthz`, {
      headers,
      signal: AbortSignal.timeout(2500),
    });
    return {
      provider: "custom",
      configured: true,
      available: res.ok,
      detail: res.ok
        ? `Custom memory provider reachable at ${cfg.base_url}`
        : `Custom provider HTTP ${res.status} at ${cfg.base_url}/healthz`,
    };
  } catch {
    return {
      provider: "custom",
      configured: Boolean(cfg.base_url),
      available: false,
      detail: `Custom memory provider not reachable at ${cfg.base_url}`,
    };
  }
}

interface SyncableEvent {
  id: string;
  timestamp_start: number;
  timestamp_end: number;
  source: string;
  app_id: string | null;
  window_title: string | null;
  url: string | null;
  ocr_text: string | null;
  transcript: string | null;
}

function formatEventContent(e: SyncableEvent): string {
  const app = appName(e.app_id);
  const header = [app, e.window_title, e.url].filter(Boolean).join(" · ");
  const body = [e.ocr_text, e.transcript].filter(Boolean).join("\n").trim().slice(0, 3500);
  return header ? `[${header}]\n${body}` : body;
}

async function ingestOneEvent(
  cfg: ReturnType<typeof resolveMemoryProviderConfig>,
  event: SyncableEvent
): Promise<boolean> {
  const content = formatEventContent(event);
  if (content.length < 20) return false;
  const observedAt = new Date(event.timestamp_start * 1000).toISOString();

  try {
    if (cfg.provider === "brainy-local") {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (cfg.api_key) headers.Authorization = `Bearer ${cfg.api_key}`;
      const res = await fetch(`${cfg.base_url}/ingest`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          tenant_id: cfg.tenant_id,
          subject_id: cfg.subject_id,
          source_type: "conversation",
          idempotency_key: `sutra:${event.id}`,
          metadata: {
            session_id: `sutra-${appName(event.app_id).toLowerCase()}-${localDayKey(event.timestamp_start)}`,
            observed_at: observedAt,
            sutra_event_id: event.id,
            app_id: event.app_id,
            window_title: event.window_title,
            url: event.url,
          },
          messages: [{ role: "user", content }],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok;
    }

    if (cfg.provider === "mem0") {
      if (!cfg.api_key) return false;
      const res = await fetch(`${cfg.base_url}/v1/memories/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Token ${cfg.api_key}`,
        },
        body: JSON.stringify({
          user_id: cfg.user_id,
          messages: [{ role: "user", content }],
          metadata: {
            sutra_event_id: event.id,
            app_id: event.app_id,
            window_title: event.window_title,
            observed_at: observedAt,
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok;
    }

    if (cfg.provider === "supermemory") {
      if (!cfg.api_key) return false;
      const res = await fetch(`${cfg.base_url}/v3/documents`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.api_key}`,
        },
        body: JSON.stringify({
          content,
          containerTag: cfg.user_id,
          customId: `sutra:${event.id}`,
          metadata: {
            app_id: event.app_id,
            window_title: event.window_title,
            url: event.url,
            observed_at: observedAt,
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok;
    }

    if (cfg.provider === "zep") {
      if (!cfg.api_key) return false;
      const res = await fetch(`${cfg.base_url}/api/v2/graph`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Api-Key ${cfg.api_key}`,
        },
        body: JSON.stringify({
          user_id: cfg.user_id,
          type: "text",
          data: content,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok;
    }

    if (cfg.provider === "custom") {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (cfg.api_key) headers.Authorization = `Bearer ${cfg.api_key}`;
      const res = await fetch(`${cfg.base_url}/ingest`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: event.id,
          observed_at: observedAt,
          app_id: event.app_id,
          window_title: event.window_title,
          url: event.url,
          content,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Push newly captured local events to the configured external memory provider
 * (e.g., Brainy local, Mem0, Supermemory, Zep, or custom HTTP).
 */
export async function syncEventsToMemoryProvider(
  db: Database.Database,
  limit = 50,
  opts?: MemoryProviderOptions
): Promise<MemoryProviderSyncResult> {
  const cfg = resolveMemoryProviderConfig(opts);

  if (cfg.provider === "local") {
    return { provider: "local", synced: 0 };
  }
  if (cfg.provider === "brainy-cloud") {
    return {
      provider: "brainy-cloud",
      synced: 0,
      coming_soon: true,
      error: "Brainy Cloud API key support is coming soon. Use Brainy (local) today.",
    };
  }

  const watermark = Number(getSetting(db, SYNC_WATERMARK_KEY) ?? 0);
  const since = Number.isFinite(watermark) ? watermark : 0;

  const rows = db
    .prepare(
      `SELECT id, timestamp_start, timestamp_end, source, app_id, window_title, url, ocr_text, transcript
       FROM events
       WHERE timestamp_start > ?
         AND ((ocr_text IS NOT NULL AND length(ocr_text) > 20) OR (transcript IS NOT NULL AND length(transcript) > 20))
       ORDER BY timestamp_start ASC
       LIMIT ?`
    )
    .all(since, Math.max(1, Math.min(limit, 200))) as SyncableEvent[];

  let synced = 0;
  let lastTs = since;
  for (const row of rows) {
    const ok = await ingestOneEvent(cfg, row);
    if (!ok) {
      if (synced === 0) {
        return {
          provider: cfg.provider,
          synced: 0,
          error: `Could not ingest to ${cfg.provider} at ${cfg.base_url}.`,
        };
      }
      break;
    }
    synced += 1;
    if (row.timestamp_start > lastTs) lastTs = row.timestamp_start;
  }

  if (synced > 0) {
    setSetting(db, SYNC_WATERMARK_KEY, String(lastTs));
  }
  return { provider: cfg.provider, synced };
}

/**
 * Query the configured external memory provider (Brainy local, Mem0, Supermemory,
 * Zep, or custom HTTP). Returns [] cleanly if disabled or unreachable.
 */
export async function searchMemoryProvider(
  query: string,
  limit = 10,
  opts?: MemoryProviderOptions
): Promise<ExternalMemoryHit[]> {
  const cfg = resolveMemoryProviderConfig(opts);
  const q = query.trim();
  if (!q || cfg.provider === "local" || cfg.provider === "brainy-cloud") return [];

  try {
    if (cfg.provider === "brainy-local") {
      const url = new URL(`${cfg.base_url}/memories/search`);
      url.searchParams.set("tenant_id", cfg.tenant_id);
      url.searchParams.set("subject_id", cfg.subject_id);
      url.searchParams.set("q", q);
      url.searchParams.set("limit", String(Math.max(1, Math.min(limit, 50))));
      const headers: Record<string, string> = { Accept: "application/json" };
      if (cfg.api_key) headers.Authorization = `Bearer ${cfg.api_key}`;
      const res = await fetch(url.toString(), { headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        results?: Array<Record<string, unknown>>;
        memories?: Array<Record<string, unknown>>;
      };
      const items = data.results ?? data.memories ?? [];
      return items
        .map((item, idx): ExternalMemoryHit | null => {
          const content = String(item.content ?? item.text ?? item.memory ?? "").trim();
          if (!content) return null;
          return {
            id: String(item.id ?? item.memory_id ?? `brainy-${idx}`),
            provider: "brainy-local",
            content,
            score: typeof item.score === "number" ? Number(item.score.toFixed(4)) : null,
            observed_at:
              typeof item.observed_at === "string"
                ? item.observed_at
                : typeof item.created_at === "string"
                  ? item.created_at
                  : null,
            metadata:
              item.metadata && typeof item.metadata === "object"
                ? (item.metadata as Record<string, unknown>)
                : undefined,
          };
        })
        .filter((x): x is ExternalMemoryHit => x !== null);
    }

    if (cfg.provider === "mem0") {
      if (!cfg.api_key) return [];
      const res = await fetch(`${cfg.base_url}/v1/memories/search/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Token ${cfg.api_key}`,
        },
        body: JSON.stringify({ query: q, user_id: cfg.user_id, limit }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return [];
      const raw = (await res.json()) as
        | Array<Record<string, unknown>>
        | { results?: Array<Record<string, unknown>> };
      const items = Array.isArray(raw) ? raw : (raw.results ?? []);
      return items
        .map((item, idx): ExternalMemoryHit | null => {
          const content = String(item.memory ?? item.content ?? "").trim();
          if (!content) return null;
          return {
            id: String(item.id ?? `mem0-${idx}`),
            provider: "mem0",
            content,
            score: typeof item.score === "number" ? Number(item.score.toFixed(4)) : null,
          };
        })
        .filter((x): x is ExternalMemoryHit => x !== null);
    }

    if (cfg.provider === "supermemory") {
      if (!cfg.api_key) return [];
      const res = await fetch(`${cfg.base_url}/v3/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.api_key}`,
        },
        body: JSON.stringify({ q, containerTags: [cfg.user_id], limit }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      return (data.results ?? [])
        .map((item, idx): ExternalMemoryHit | null => {
          const content = String(item.content ?? item.title ?? "").trim();
          if (!content) return null;
          return {
            id: String(item.documentId ?? item.id ?? `sm-${idx}`),
            provider: "supermemory",
            content,
            score: typeof item.score === "number" ? Number(item.score.toFixed(4)) : null,
          };
        })
        .filter((x): x is ExternalMemoryHit => x !== null);
    }

    if (cfg.provider === "zep") {
      if (!cfg.api_key) return [];
      const res = await fetch(`${cfg.base_url}/api/v2/graph/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Api-Key ${cfg.api_key}`,
        },
        body: JSON.stringify({ user_id: cfg.user_id, query: q, limit }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        edges?: Array<Record<string, unknown>>;
        nodes?: Array<Record<string, unknown>>;
      };
      const items = [...(data.edges ?? []), ...(data.nodes ?? [])];
      return items
        .slice(0, limit)
        .map((item, idx): ExternalMemoryHit | null => {
          const content = String(item.fact ?? item.summary ?? item.name ?? "").trim();
          if (!content) return null;
          return {
            id: String(item.uuid ?? item.id ?? `zep-${idx}`),
            provider: "zep",
            content,
            score: typeof item.score === "number" ? Number(item.score.toFixed(4)) : null,
          };
        })
        .filter((x): x is ExternalMemoryHit => x !== null);
    }

    if (cfg.provider === "custom") {
      const url = new URL(`${cfg.base_url}/search`);
      url.searchParams.set("q", q);
      url.searchParams.set("limit", String(limit));
      const headers: Record<string, string> = { Accept: "application/json" };
      if (cfg.api_key) headers.Authorization = `Bearer ${cfg.api_key}`;
      const res = await fetch(url.toString(), { headers, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return [];
      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      return (data.results ?? [])
        .map((item, idx): ExternalMemoryHit | null => {
          const content = String(item.content ?? item.text ?? "").trim();
          if (!content) return null;
          return {
            id: String(item.id ?? `custom-${idx}`),
            provider: "custom",
            content,
            score: typeof item.score === "number" ? Number(item.score.toFixed(4)) : null,
          };
        })
        .filter((x): x is ExternalMemoryHit => x !== null);
    }
  } catch {
    return [];
  }
  return [];
}
