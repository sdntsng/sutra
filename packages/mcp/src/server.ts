import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  WHEN_FORMATS,
  appName,
  formatLocal,
  parseWhen,
  timezoneName,
  utcOffsetLabel,
  type MemoryEngine,
  type SearchFilters,
} from "sutra-memory";
import { z } from "zod";

const INSTRUCTIONS = `Sutra is the user's local ambient memory: periodic screen captures from their Mac, OCR'd and indexed on their own machine. Use it to answer "what was I doing / reading / working on", to find something they saw earlier, and to check what they still owe people.

- All times are in the user's local timezone. Pass time filters as plain expressions (${WHEN_FORMATS}).
- Start with search_memory for "find" questions and get_timeline for "what did I do" questions. Use get_event to read the full text of one capture.
- Text comes from OCR, so expect small recognition errors and partial screens. Quote it as evidence, do not present it as verbatim truth.
- If results look empty or stale, call memory_status: capture may be paused or not yet set up.
- Open tasks are heuristic guesses (commitments the user made, asks they may not have answered, meetings to follow up on). Present them as suggestions.`;

const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;

function ok(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

function fail(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

const DISABLED =
  "Sutra MCP access is switched off. The user can turn it back on in the Sutra " +
  "menu bar app under Settings → MCP access.";

const whenSchema = z
  .string()
  .optional()
  .describe(`Time window in the user's local time. One of: ${WHEN_FORMATS}`);
const appSchema = z
  .string()
  .optional()
  .describe('Only this app: part of its name or bundle id, e.g. "slack", "chrome", "cursor"');

function buildFilters(args: { when?: string; app?: string; source?: string }): SearchFilters {
  const filters: SearchFilters = {};
  if (args.when?.trim()) filters.time_range = parseWhen(args.when);
  if (args.app?.trim()) filters.app = resolveApp(args.app.trim());
  if (args.source?.trim()) filters.source = args.source.trim();
  return filters;
}

/** Let callers say "cursor" or "arc" even though the bundle id says neither. */
const APP_ALIASES: Record<string, string> = {
  cursor: "com.todesktop.230313mzl4w4u92",
  arc: "company.thebrowser.Browser",
  vscode: "com.microsoft.VSCode",
  "vs code": "com.microsoft.VSCode",
  messages: "com.apple.MobileSMS",
  imessage: "com.apple.MobileSMS",
  zoom: "us.zoom.xos",
  notion: "notion.id",
  edge: "com.microsoft.edgemac",
  teams: "com.microsoft.teams",
};

function resolveApp(app: string): string {
  return APP_ALIASES[app.toLowerCase()] ?? app;
}

export function createServer(engine: MemoryEngine, version: string): McpServer {
  const server = new McpServer({ name: "sutra", version }, { instructions: INSTRUCTIONS });

  /** Every tool honours the app's MCP switch and never throws at the client. */
  function guarded<A>(handler: (args: A) => Promise<CallToolResult> | CallToolResult) {
    return async (args: A): Promise<CallToolResult> => {
      try {
        if (!engine.mcpEnabled()) return fail(DISABLED);
        return await handler(args);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    };
  }

  function emptyHint(): string {
    const s = engine.stats();
    if (s.event_count === 0) {
      return (
        "Memory is empty. The Sutra menu bar app has not captured anything yet " +
        "(or run `sutra-mcp seed-demo` to try with sample data)."
      );
    }
    const paused = s.capture_paused ? " Capture is currently paused." : "";
    return `No matches. Memory holds ${s.event_count} captures from ${s.first_event_local} to ${s.last_event_local}.${paused} Try fewer or different words, or a wider time window.`;
  }

  server.registerTool(
    "search_memory",
    {
      title: "Search memory",
      description:
        "Search everything the user has seen on screen (OCR text, window titles, URLs). " +
        "Use for 'find that article / message / error I saw' and 'did I see anything about X'. " +
        "Returns the best-matching captures with the text around the match.",
      inputSchema: {
        query: z.string().describe("Keywords or a short question. Fewer, specific words work best."),
        when: whenSchema,
        app: appSchema,
        source: z
          .string()
          .optional()
          .describe('Only this capture source: "screen" or "browser" (a browser tab with a known URL)'),
        limit: z.number().int().min(1).max(50).optional().describe("Max results (default 10)"),
        mode: z
          .enum(["auto", "keyword", "hybrid"])
          .optional()
          .describe(
            "auto (default): add semantic matching when local embeddings exist. keyword: exact words only."
          ),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(async ({ query, when, app, source, limit, mode }) => {
      const filters = buildFilters({ when, app, source });
      const n = limit ?? 10;
      const result =
        mode === "keyword"
          ? { hits: engine.searchMemory(query, filters, n), mode: "keyword" as const }
          : await engine.searchMemoryHybrid(query, filters, n);
      const ext = await engine.searchExternalMemory(query, Math.min(5, n));
      return ok({
        mode: result.mode,
        count: result.hits.length,
        hits: result.hits.map((h) => ({
          id: h.id,
          time: h.time_local,
          app: h.app_name,
          window_title: h.window_title,
          url: h.url,
          excerpt: h.excerpt,
          relevance: h.relevance_score,
          ...(h.similar_count > 0 ? { similar_captures: h.similar_count } : {}),
        })),
        ...(ext.length > 0 ? { external_memories: ext } : {}),
        ...(result.hits.length === 0 && ext.length === 0 ? { hint: emptyHint() } : {}),
      });
    })
  );

  server.registerTool(
    "get_event",
    {
      title: "Read one capture",
      description:
        "Get the full OCR text of one capture by id (ids come from search_memory or list_open_tasks). " +
        "Set include_screenshot to also see the saved screenshot, when one is still on disk.",
      inputSchema: {
        id: z.string().describe("Capture id"),
        include_screenshot: z.boolean().optional().describe("Attach the screenshot image (default false)"),
        max_chars: z
          .number()
          .int()
          .min(200)
          .max(50_000)
          .optional()
          .describe("Truncate the text to this many characters (default 6000)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(({ id, include_screenshot, max_chars }) => {
      const event = engine.getEvent(id);
      if (!event) return fail(`No capture with id "${id}".`);
      const cap = max_chars ?? 6000;
      const text = [event.ocr_text, event.transcript].filter(Boolean).join("\n\n");
      const result = ok({
        id: event.id,
        time: formatLocal(event.timestamp_start),
        on_screen_seconds: Math.max(0, Math.round(event.timestamp_end - event.timestamp_start)),
        app: appName(event.app_id),
        app_id: event.app_id,
        window_title: event.window_title,
        url: event.url,
        source: event.source,
        text: text.length > cap ? `${text.slice(0, cap)}…` : text,
        truncated: text.length > cap,
        has_screenshot: Boolean(event.screenshot_path),
        // Opens the screenshot in the Mac app when the user clicks it.
        ...(event.screenshot_path ? { open_on_mac: `sutra://event/${event.id}` } : {}),
      });

      if (include_screenshot && event.screenshot_path) {
        // Only ever read image files from inside our own screenshots folder.
        const resolved = path.resolve(event.screenshot_path);
        const root = path.resolve(engine.screenshotsDir) + path.sep;
        try {
          if (resolved.startsWith(root) && fs.statSync(resolved).size <= MAX_SCREENSHOT_BYTES) {
            result.content.push({
              type: "image",
              data: fs.readFileSync(resolved).toString("base64"),
              mimeType: resolved.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
            });
          }
        } catch {
          // Screenshot already removed by retention: the text is still useful.
        }
      }
      return result;
    })
  );

  server.registerTool(
    "get_timeline",
    {
      title: "Activity timeline",
      description:
        "Chronological summary of what the user was doing: per hour (or per day), which apps and " +
        "windows were on screen and for roughly how long. Use for 'what did I do today / yesterday / this week'.",
      inputSchema: {
        when: whenSchema.describe(`Time window (default "today"). One of: ${WHEN_FORMATS}`),
        granularity: z
          .enum(["hour", "day"])
          .optional()
          .describe("Bucket size. Defaults to hour for up to 2 days, day beyond that."),
        app: appSchema,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guarded(({ when, granularity, app }) => {
      const range = parseWhen(when?.trim() || "today");
      const size = granularity ?? (range.end - range.start > 2 * 86400 + 60 ? "day" : "hour");
      const buckets = engine.timeline(range.start, range.end, size, buildFilters({ app }));
      return ok({
        timezone: `${timezoneName()} (UTC${utcOffsetLabel(range.start)})`,
        from: formatLocal(range.start),
        to: formatLocal(Math.min(range.end, Date.now() / 1000)),
        granularity: size,
        total_active_minutes: Math.round(buckets.reduce((sum, b) => sum + b.active_minutes, 0)),
        buckets: buckets.map((b) => ({
          start: b.label,
          active_minutes: b.active_minutes,
          captures: b.event_count,
          apps: b.apps.slice(0, 6).map((a) => ({ app: a.name, minutes: a.minutes })),
          windows: b.sample_titles,
        })),
        ...(buckets.length === 0 ? { hint: emptyHint() } : {}),
      });
    })
  );

  server.registerTool(
    "list_open_tasks",
    {
      title: "Open loops",
      description:
        "Things the user may still owe someone, detected from their screen: commitments they typed " +
        "('I'll send…'), asks they may not have answered, and meetings to follow up on. " +
        "Same list as the Sutra menu bar inbox. Heuristic: treat as suggestions.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().describe("Max tasks (default 20)"),
        kind: z
          .enum(["commitment", "unanswered", "meeting", "waiting"])
          .optional()
          .describe("Only this kind"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    guarded(({ limit, kind }) => {
      engine.detectOpenTasks();
      const tasks = engine
        .listOpenTasks(200)
        .filter((t) => t.kind !== "system" && (!kind || t.kind === kind))
        .slice(0, limit ?? 20);
      return ok({
        count: tasks.length,
        tasks: tasks.map((t) => ({
          id: t.id,
          kind: t.kind,
          title: t.title,
          context: t.context_snippet,
          app: appName(t.app_id),
          first_seen: t.first_seen_local,
          hours_open: t.staleness_hours,
          event_id: t.event_id,
          ...(t.counterparty ? { counterparty: t.counterparty } : {}),
          ...(t.owner ? { owner: t.owner } : {}),
          ...(t.due_hint ? { due_hint: t.due_hint } : {}),
          ...(t.suggested_reply ? { suggested_reply: t.suggested_reply } : {}),
          ...(t.extractor ? { extractor: t.extractor } : {}),
        })),
      });
    })
  );

  server.registerTool(
    "update_open_task",
    {
      title: "Dismiss or snooze an open loop",
      description:
        "Mark an open task as handled (dismiss), hide it for a while (snooze), or bring it back (reopen). " +
        "Only do this when the user asks.",
      inputSchema: {
        id: z.string().describe("Task id from list_open_tasks"),
        action: z.enum(["dismiss", "snooze", "reopen"]),
        snooze_hours: z.number().min(0.25).max(24 * 30).optional().describe("For snooze (default 24)"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    guarded(({ id, action, snooze_hours }) => {
      const done =
        action === "dismiss"
          ? engine.dismissTask(id)
          : action === "snooze"
            ? engine.snoozeTask(id, snooze_hours ?? 24)
            : engine.reopenTask(id);
      return done ? ok({ id, action, ok: true }) : fail(`No open task with id "${id}".`);
    })
  );

  server.registerTool(
    "list_day_summaries",
    {
      title: "Day summaries",
      description:
        "One-paragraph summary per day (time on screen, top apps, main windows) for the last N days. " +
        "Cheaper than get_timeline for 'how was my week' style questions.",
      inputSchema: {
        days_back: z.number().int().min(1).max(60).optional().describe("How many days (default 7)"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    guarded(({ days_back }) => {
      const summaries = engine.ensureDaySummaries(days_back ?? 7);
      return ok({
        timezone: timezoneName(),
        summaries: summaries.map((s) => ({
          day: s.day,
          captures: s.event_count,
          summary: s.summary_text,
        })),
      });
    })
  );

  server.registerTool(
    "embed_recent_memory",
    {
      title: "Build semantic index",
      description:
        "Embed recent captures with the configured embedding provider (local Ollama or BYO OpenAI/Gemini/OpenAI-compatible) " +
        "so search_memory can match by meaning, not just exact words. Optional; degrades cleanly to keyword search.",
      inputSchema: {
        limit: z.number().int().min(1).max(500).optional().describe("Captures to embed now (default 100)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    guarded(async ({ limit }) => {
      const statusBefore = engine.embeddingStatus();
      const available = await engine.embeddingAvailable();
      const embedded = available ? await engine.embedMissing(limit ?? 100) : 0;
      const status = engine.embeddingStatus();
      const ollamaOk = status.provider === "ollama" ? available : await engine.ollamaAvailable();
      return ok({
        provider: status.provider,
        available,
        ollama_available: ollamaOk,
        model: status.model,
        embedded_now: embedded,
        embedded_total: status.embedded,
        pending: status.pending,
        ...(available && embedded > 0
          ? {}
          : {
              hint:
                statusBefore.provider === "none"
                  ? "No embedding provider configured. Run `sutra-mcp setup` or configure Ollama/BYO key in Sutra Settings."
                  : status.provider === "ollama"
                    ? available
                      ? `Ollama is running but returned no embeddings. Run: ollama pull ${status.model}`
                      : `Ollama is not reachable. Install it from https://ollama.com, then run: ollama pull ${status.model}`
                    : available
                      ? `${status.provider} returned no embeddings for ${status.model}. Check that the model is valid.`
                      : `${status.provider} is not reachable or missing its API key. Run \`sutra-mcp setup\` to configure.`,
            }),
      });
    })
  );

  server.registerTool(
    "sync_memory",
    {
      title: "Sync LLM tasks and memory provider",
      description:
        "Run the optional configured LLM open-loop extractor (which refines tasks, distinguishes who owes whom, and auto-closes answered threads) " +
        "and/or push newly captured screens to the configured external memory provider (such as Brainy local, Mem0, Supermemory, or Zep).",
      inputSchema: {
        tasks: z.boolean().optional().describe("Run LLM open-loop extraction/closure (default true)"),
        memory: z.boolean().optional().describe("Sync captures to external memory provider (default true)"),
        limit: z.number().int().min(1).max(200).optional().describe("Max captures to sync (default 50)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    guarded(async ({ tasks = true, memory = true, limit = 50 }) => {
      engine.detectOpenTasks();
      const llm = tasks ? await engine.syncOpenTasksWithLLM() : null;
      const providerSync = memory ? await engine.syncMemoryProvider(limit) : null;
      return ok({
        ...(llm ? { llm_tasks: llm } : {}),
        ...(providerSync ? { memory_provider: providerSync } : {}),
      });
    })
  );

  server.registerTool(
    "memory_status",
    {
      title: "Memory status",
      description:
        "Health of the user's Sutra memory: how much is stored, when the last capture happened, " +
        "whether capture is paused, and configured providers (memory provider, LLM extractor, embeddings). Call this when other tools return nothing.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (): Promise<CallToolResult> => {
      try {
        if (!engine.mcpEnabled()) return ok({ mcp_enabled: false, note: DISABLED });
        const s = engine.stats();
        const emb = engine.embeddingStatus();
        const embAvail = await engine.embeddingAvailable();
        const memHealth = await engine.testMemoryProvider();
        const stale = s.seconds_since_last_event != null && s.seconds_since_last_event > 900;
        return ok({
          version,
          ...s,
          top_apps_last_24h: s.top_apps_last_24h.map((a) => ({
            app: appName(a.app_id),
            captures: a.count,
          })),
          semantic_search: {
            provider: emb.provider,
            available: embAvail,
            ollama_available: emb.provider === "ollama" ? embAvail : await engine.ollamaAvailable(),
            model: emb.model,
            embedded: emb.embedded,
            pending: emb.pending,
          },
          memory_provider: memHealth,
          providers: engine.publicProviders(),
          note:
            s.event_count === 0
              ? "No captures yet. Open the Sutra menu bar app and grant Screen Recording."
              : s.capture_paused
                ? "Capture is paused in the menu bar app; memory is not being updated."
                : stale
                  ? "No capture in the last 15 minutes: the Mac app may not be running, or the Mac was idle."
                  : "Capturing normally.",
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    }
  );

  return server;
}
