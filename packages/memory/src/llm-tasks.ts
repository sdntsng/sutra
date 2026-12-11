import type Database from "better-sqlite3";
import { appName } from "./apps.js";
import { classifyContext, listOpenTasks, normalizeKey, taskIdForKey } from "./open-tasks.js";
import { LLM_PROVIDERS, loadProviderConfig } from "./providers.js";
import { getSetting, setSetting } from "./schema.js";
import { formatLocal } from "./time.js";
import type { LlmProviderConfig, LlmProviderKind } from "./types.js";

/**
 * Optional LLM-powered open-loop extraction & auto-closure.
 *
 * When the user enables Ollama or a BYO LLM key, Sutra groups recent chat, mail,
 * collab, and meeting captures by window/thread, asks the model for structured
 * open loops (who owes whom, counterparty, due hint, optional suggested reply),
 * and closes previously open tasks when a later capture shows the thread was
 * resolved. When disabled ("none") or unreachable, Sutra stays on built-in rules.
 */

export interface LlmTaskOptions {
  provider?: LlmProviderKind;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  dataDir?: string;
  lookbackHours?: number;
  maxThreads?: number;
}

export interface LlmTaskSyncResult {
  provider: LlmProviderKind;
  model: string | null;
  ran: boolean;
  threads_scanned: number;
  created: number;
  closed: number;
  error?: string;
}

interface RawEventRow {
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

interface ExtractedTask {
  title: string;
  kind?: "commitment" | "unanswered" | "meeting" | "waiting";
  owner?: "me" | "them";
  counterparty?: string | null;
  due_hint?: string | null;
  context_snippet?: string | null;
  suggested_reply?: string | null;
}

interface ExtractionEnvelope {
  tasks?: ExtractedTask[];
  close_task_ids?: string[];
}

const LLM_WATERMARK_KEY = "llm_tasks_scan_ts";

function defaultUrlFor(provider: LlmProviderKind): string {
  return (
    LLM_PROVIDERS.find((p) => p.id === provider)?.defaultBaseUrl ?? "http://127.0.0.1:11434"
  );
}

function defaultModelFor(provider: LlmProviderKind): string {
  return LLM_PROVIDERS.find((p) => p.id === provider)?.defaultModel ?? "qwen2.5:3b";
}

export function resolveLlmConfig(opts?: LlmTaskOptions): Required<Pick<LlmProviderConfig, "provider" | "base_url" | "model">> & { api_key?: string } {
  const cfg = loadProviderConfig(opts?.dataDir).llm;
  const provider = opts?.provider ?? cfg.provider;
  const base_url = (provider === "openrouter" ? defaultUrlFor(provider) :
    opts?.baseUrl ?? cfg.base_url ?? defaultUrlFor(provider)).replace(/\/+$/, "");
  const model = opts?.model ?? cfg.model ?? defaultModelFor(provider);
  const api_key = opts?.apiKey ?? cfg.api_key;
  return { provider, base_url, model, api_key };
}

export async function testLlmConnection(opts?: LlmTaskOptions): Promise<{
  ok: boolean;
  provider: LlmProviderKind;
  model: string;
  detail: string;
}> {
  const cfg = resolveLlmConfig(opts);
  if (cfg.provider === "none") {
    return { ok: true, provider: "none", model: "rules", detail: "Built-in rules (no LLM)" };
  }
  if (cfg.provider === "ollama") {
    try {
      const res = await fetch(`${cfg.base_url}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) {
        return { ok: false, provider: "ollama", model: cfg.model, detail: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as { models?: Array<{ name?: string }> };
      const names = (data.models ?? []).map((m) => m.name ?? "");
      const hasModel = names.some((n) => n === cfg.model || n.startsWith(`${cfg.model}:`));
      return {
        ok: true,
        provider: "ollama",
        model: cfg.model,
        detail: hasModel
          ? `Ollama ready (${cfg.model})`
          : `Ollama reachable; pull model with: ollama pull ${cfg.model}`,
      };
    } catch (err) {
      return {
        ok: false,
        provider: "ollama",
        model: cfg.model,
        detail: err instanceof Error ? err.message : "Ollama not reachable",
      };
    }
  }
  if (LLM_PROVIDERS.find((p) => p.id === cfg.provider)?.needsApiKey && !cfg.api_key) {
    return { ok: false, provider: cfg.provider, model: cfg.model,
      detail: cfg.provider === "openrouter" ? "Mac browser sign-in uses Keychain. Set SUTRA_LLM_API_KEY for the CLI." : "API key missing" };
  }
  const reply = await callLlm(
    cfg,
    "Reply with a JSON object {\"ok\":true}.",
    "Health check."
  );
  if (!reply) {
    return {
      ok: false,
      provider: cfg.provider,
      model: cfg.model,
      detail: "Model request failed (check base URL, API key, and model name)",
    };
  }
  return { ok: true, provider: cfg.provider, model: cfg.model, detail: `Connected (${cfg.model})` };
}

async function callLlm(
  cfg: { provider: LlmProviderKind; base_url: string; model: string; api_key?: string },
  systemPrompt: string,
  userPrompt: string
): Promise<string | null> {
  try {
    if (cfg.provider === "ollama") {
      const res = await fetch(`${cfg.base_url}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: cfg.model,
          stream: false,
          format: "json",
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { message?: { content?: string } };
      return data.message?.content ?? null;
    }

    if (cfg.provider === "openai" || cfg.provider === "openai-compatible" || cfg.provider === "openrouter") {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (cfg.api_key) headers.Authorization = `Bearer ${cfg.api_key}`;
      const url = cfg.base_url.endsWith("/chat/completions")
        ? cfg.base_url
        : `${cfg.base_url}/chat/completions`;
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: cfg.model,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content ?? null;
    }

    if (cfg.provider === "anthropic") {
      if (!cfg.api_key) return null;
      const url = cfg.base_url.endsWith("/v1/messages")
        ? cfg.base_url
        : `${cfg.base_url}/v1/messages`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": cfg.api_key,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: 1024,
          temperature: 0.1,
          system: systemPrompt,
          messages: [{ role: "user", content: userPrompt }],
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      const block = data.content?.find((c) => c.type === "text");
      return block?.text ?? null;
    }

    if (cfg.provider === "gemini") {
      if (!cfg.api_key) return null;
      const modelPath = cfg.model.startsWith("models/") ? cfg.model : `models/${cfg.model}`;
      const url = `${cfg.base_url}/${modelPath}:generateContent?key=${encodeURIComponent(cfg.api_key)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: "application/json",
          },
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export function parseExtractionJson(raw: string): ExtractionEnvelope | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1)) as ExtractionEnvelope;
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = `You extract actionable open loops from chronological OCR screen captures of one thread/window (chat, email, docs, or meetings).
Rules:
1. Distinguish WHO owes WHOM. If the user promised/agreed to do something or someone asked the user a question that is still unanswered, owner is "me". If someone else promised to send/do something for the user, owner is "them" and kind is "waiting".
2. Only output genuinely actionable tasks. Ignore UI chrome, menus, timestamps, or chatter already resolved in a later capture.
3. If an existing open task ID listed in the prompt has clearly been replied to, sent, or completed in the captures, add its exact ID to "close_task_ids".
4. Keep titles crisp and action-oriented (under 100 chars). Include "suggested_reply" only when a brief reply in chat/email would close the loop.
Return strict JSON with this schema:
{
  "tasks": [
    {
      "title": "Send pricing deck to Priya",
      "kind": "commitment" | "unanswered" | "meeting" | "waiting",
      "owner": "me" | "them",
      "counterparty": "Priya Nair" | null,
      "due_hint": "Friday" | null,
      "context_snippet": "Short quote or summary (under 180 chars)",
      "suggested_reply": "Short optional draft reply" | null
    }
  ],
  "close_task_ids": ["existing_task_id"]
}`;

function clip(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  const cleaned = s.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max)}…`;
}

/**
 * Scan recent chat/mail/collab/meeting captures with the configured LLM provider
 * to create structured open loops and auto-close resolved ones.
 */
export async function extractOpenTasksWithLLM(
  db: Database.Database,
  opts?: LlmTaskOptions
): Promise<LlmTaskSyncResult> {
  const cfg = resolveLlmConfig(opts);
  if (cfg.provider === "none") {
    return {
      provider: "none",
      model: null,
      ran: false,
      threads_scanned: 0,
      created: 0,
      closed: 0,
    };
  }
  if (LLM_PROVIDERS.find((p) => p.id === cfg.provider)?.needsApiKey && !cfg.api_key) {
    return {
      provider: cfg.provider,
      model: cfg.model,
      ran: false,
      threads_scanned: 0,
      created: 0,
      closed: 0,
      error: cfg.provider === "openrouter" ? "Mac browser sign-in uses Keychain. Set SUTRA_LLM_API_KEY for the CLI." :
        `${cfg.provider} API key is not configured.`,
    };
  }

  const now = Date.now() / 1000;
  const lookbackHours = opts?.lookbackHours ?? 48;
  const maxThreads = opts?.maxThreads ?? 8;
  const floor = now - lookbackHours * 3600;
  const watermark = Number(getSetting(db, LLM_WATERMARK_KEY) ?? 0);
  const since = Math.max(floor, Number.isFinite(watermark) ? watermark : 0);

  const rows = db
    .prepare(
      `SELECT id, timestamp_start, timestamp_end, source, app_id, window_title, url, ocr_text, transcript
       FROM events
       WHERE timestamp_start > ?
       ORDER BY timestamp_start ASC
       LIMIT 400`
    )
    .all(since) as RawEventRow[];

  // Group relevant captures by (app_id, window_title) so the model sees thread progression.
  const groups = new Map<string, RawEventRow[]>();
  let maxTs = since;
  for (const row of rows) {
    if (row.timestamp_start > maxTs) maxTs = row.timestamp_start;
    const ctx = classifyContext(row);
    if (!ctx) continue;
    const text = `${row.ocr_text ?? ""}\n${row.transcript ?? ""}`.trim();
    if (text.length < 20) continue;
    const key = `${row.app_id ?? ""}|${(row.window_title ?? "").trim().toLowerCase()}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  const openTasks = listOpenTasks(db, 100).filter((t) => t.kind !== "system");
  const openIds = new Set(openTasks.map((t) => t.id));

  const upsertTask = db.prepare(`
    INSERT INTO open_tasks (
      id, event_id, title, source, app_id, context_snippet, kind,
      staleness_hours, status, snoozed_until, created_at, updated_at,
      counterparty, owner, due_hint, suggested_reply, extractor
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'open', NULL, ?, ?, ?, ?, ?, ?, 'llm')
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      context_snippet = COALESCE(excluded.context_snippet, open_tasks.context_snippet),
      counterparty = COALESCE(excluded.counterparty, open_tasks.counterparty),
      owner = COALESCE(excluded.owner, open_tasks.owner),
      due_hint = COALESCE(excluded.due_hint, open_tasks.due_hint),
      suggested_reply = COALESCE(excluded.suggested_reply, open_tasks.suggested_reply),
      extractor = 'llm',
      updated_at = MAX(open_tasks.updated_at, excluded.updated_at)
  `);

  let scanned = 0;
  let created = 0;
  let closed = 0;
  let failedCalls = 0;

  for (const [, events] of [...groups.entries()].slice(-maxThreads)) {
    const first = events[0]!;
    const last = events[events.length - 1]!;
    const appLabel = appName(last.app_id);
    const winTitle = last.window_title ?? "Untitled window";

    // Matching open tasks for this app/window so the LLM can auto-close resolved ones.
    const relatedOpen = openTasks.filter(
      (t) =>
        (t.app_id && last.app_id && t.app_id === last.app_id) ||
        (t.context_snippet &&
          winTitle &&
          t.context_snippet.toLowerCase().includes(winTitle.toLowerCase().slice(0, 24)))
    );

    const timelineText = events
      .slice(-6)
      .map((e) => {
        const body = `${e.ocr_text ?? ""}\n${e.transcript ?? ""}`.trim().slice(0, 1200);
        return `[${formatLocal(e.timestamp_start)}]\n${body}`;
      })
      .join("\n---\n");

    const existingBlock =
      relatedOpen.length > 0
        ? relatedOpen
            .map(
              (t) =>
                `- id=${t.id} | kind=${t.kind} | title=${t.title} | snippet=${t.context_snippet ?? ""}`
            )
            .join("\n")
        : "(none)";

    const userPrompt = `App: ${appLabel} (${last.app_id ?? "unknown"})
Window: ${winTitle}
URL: ${last.url ?? "none"}

Existing open tasks for this app/thread:
${existingBlock}

Chronological screen captures:
${timelineText}`;

    const raw = await callLlm(cfg, SYSTEM_PROMPT, userPrompt);
    if (!raw) {
      failedCalls += 1;
      if (scanned === 0) break; // Provider unreachable; bail early
      continue;
    }
    scanned += 1;
    const envelope = parseExtractionJson(raw);
    if (!envelope) continue;

    db.transaction(() => {
      for (const taskId of envelope.close_task_ids ?? []) {
        if (typeof taskId === "string" && openIds.has(taskId)) {
          const r = db
            .prepare(`UPDATE open_tasks SET status = 'dismissed', updated_at = ? WHERE id = ? AND status = 'open'`)
            .run(now, taskId);
          if (r.changes > 0) closed += 1;
        }
      }

      for (const t of (envelope.tasks ?? []).slice(0, 5)) {
        const title = clip(t.title, 160);
        if (!title || title.length < 4) continue;
        const kind =
          t.kind === "commitment" ||
          t.kind === "unanswered" ||
          t.kind === "meeting" ||
          t.kind === "waiting"
            ? t.kind
            : t.owner === "them"
              ? "waiting"
              : "commitment";
        const owner = t.owner === "them" ? "them" : "me";
        const key = `llm|${kind}|${normalizeKey(title, 70)}|${normalizeKey(t.counterparty ?? "", 30)}`;
        const id = taskIdForKey(key);
        const existed = db.prepare(`SELECT 1 FROM open_tasks WHERE id = ?`).get(id);
        upsertTask.run(
          id,
          last.id,
          title,
          last.source,
          last.app_id,
          clip(t.context_snippet, 200),
          kind,
          first.timestamp_start,
          last.timestamp_end,
          clip(t.counterparty, 80),
          owner,
          clip(t.due_hint, 60),
          clip(t.suggested_reply, 280)
        );
        if (!existed) created += 1;
      }
    })();
  }

  if (scanned > 0 || (groups.size === 0 && maxTs > since)) {
    setSetting(db, LLM_WATERMARK_KEY, String(maxTs));
  }

  return {
    provider: cfg.provider,
    model: cfg.model,
    ran: scanned > 0 || (groups.size === 0 && failedCalls === 0),
    threads_scanned: scanned,
    created,
    closed,
    ...(failedCalls > 0 && scanned === 0
      ? { error: `Could not reach ${cfg.provider} (${cfg.model}). Fell back to built-in rules.` }
      : {}),
  };
}
