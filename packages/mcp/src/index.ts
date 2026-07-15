#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MemoryEngine } from "@sutrana/memory";
import { z } from "zod";

const engine = MemoryEngine.default();

function parseDateOrRange(input: string): { start: number; end: number } {
  const now = Date.now() / 1000;
  const trimmed = input.trim().toLowerCase();

  if (trimmed === "today") {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return { start: d.getTime() / 1000, end: now };
  }
  if (trimmed === "yesterday") {
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    const start = new Date(end);
    start.setDate(start.getDate() - 1);
    return { start: start.getTime() / 1000, end: end.getTime() / 1000 };
  }

  const rangeMatch = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})\s*\.\.\s*(\d{4}-\d{2}-\d{2})$/
  );
  if (rangeMatch) {
    const start = Date.parse(`${rangeMatch[1]}T00:00:00`) / 1000;
    const end = Date.parse(`${rangeMatch[2]}T23:59:59`) / 1000;
    return { start, end };
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const start = Date.parse(`${trimmed}T00:00:00`) / 1000;
    return { start, end: start + 86400 };
  }

  // default: last 24h
  return { start: now - 86400, end: now };
}

const filtersSchema = z
  .object({
    time_range: z
      .object({
        start: z.number().optional(),
        end: z.number().optional(),
      })
      .optional(),
    source: z.string().optional(),
    app: z.string().optional(),
  })
  .optional();

const server = new McpServer({
  name: "sutrana",
  version: "0.1.0",
});

server.tool(
  "search_memory",
  "Search local Sutrana ambient memory (screen OCR, app context). Prefer this for 'find what I saw/did' questions.",
  {
    query: z.string().describe("Natural language or keyword query"),
    filters: filtersSchema,
    limit: z.number().int().min(1).max(50).optional(),
    hybrid: z
      .boolean()
      .optional()
      .describe("If true, try Ollama embeddings hybrid search when available"),
  },
  async ({ query, filters, limit, hybrid }) => {
    if (hybrid) {
      const result = await engine.searchMemoryHybrid(query, filters, limit ?? 20);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              { mode: result.mode, hits: result.hits },
              null,
              2
            ),
          },
        ],
      };
    }
    const hits = engine.searchMemory(query, filters, limit ?? 20);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ mode: "keyword", hits }, null, 2),
        },
      ],
    };
  }
);

server.tool(
  "get_timeline",
  "Get a chronological activity timeline from Sutrana memory for a date or range.",
  {
    date_or_range: z
      .string()
      .describe("today | yesterday | YYYY-MM-DD | YYYY-MM-DD..YYYY-MM-DD"),
    granularity: z.enum(["day", "hour"]).optional(),
    filters: filtersSchema,
  },
  async ({ date_or_range, granularity, filters }) => {
    const { start, end } = parseDateOrRange(date_or_range);
    const buckets = engine.timeline(
      start,
      end,
      granularity ?? "hour",
      filters
    );
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ start, end, buckets }, null, 2),
        },
      ],
    };
  }
);

server.tool(
  "list_open_tasks",
  "List Sutrana open tasks / cold-loop candidates (same feed as the menu bar).",
  {
    limit: z.number().int().min(1).max(100).optional(),
    refresh: z
      .boolean()
      .optional()
      .describe("Re-run heuristic detection before listing"),
  },
  async ({ limit, refresh }) => {
    if (refresh) engine.detectOpenTasks();
    const tasks = engine.listOpenTasks(limit ?? 30);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ tasks }, null, 2),
        },
      ],
    };
  }
);

server.tool(
  "suggest_followups",
  "Suggest follow-ups from Sutrana open-task heuristics over recent memory.",
  {
    limit: z.number().int().min(1).max(50).optional(),
  },
  async ({ limit }) => {
    engine.detectOpenTasks();
    const tasks = engine.listOpenTasks(limit ?? 20);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              suggestions: tasks.map((t) => ({
                id: t.id,
                title: t.title,
                kind: t.kind,
                staleness_hours: t.staleness_hours,
                context: t.context_snippet,
                app_id: t.app_id,
              })),
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

server.tool(
  "list_day_summaries",
  "List condensed long-term day summaries from Sutrana memory.",
  {
    days_back: z.number().int().min(1).max(30).optional(),
    rebuild: z.boolean().optional(),
  },
  async ({ days_back, rebuild }) => {
    if (rebuild !== false) {
      engine.ensureDaySummaries(days_back ?? 7);
    }
    const summaries = engine.listDaySummaries(days_back ?? 7);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ summaries }, null, 2),
        },
      ],
    };
  }
);

server.tool(
  "embed_recent_memory",
  "Optionally embed recent events via local Ollama for hybrid semantic search.",
  {
    limit: z.number().int().min(1).max(200).optional(),
  },
  async ({ limit }) => {
    const embedded = await engine.embedMissing(limit ?? 50);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ embedded }, null, 2),
        },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
