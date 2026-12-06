#!/usr/bin/env node
import { createRequire } from "node:module";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MemoryEngine, formatDuration, parseWhen } from "sutra-memory";
import { createServer } from "./server.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const HELP = `sutra-mcp ${version} - MCP server for Sutra ambient memory

Usage:
  sutra-mcp                    Start the MCP server on stdio (what MCP clients run)
  sutra-mcp status             Show what is in memory and whether capture looks healthy
  sutra-mcp search <query>     Keyword search from the terminal
  sutra-mcp timeline [when]    Activity timeline (default: today)
  sutra-mcp tasks              List open loops
  sutra-mcp seed-demo          Add two days of synthetic history to try the tools
  sutra-mcp clear-demo         Remove the synthetic history again
  sutra-mcp --version | --help

Environment:
  SUTRA_DATA_DIR      Folder holding memory.db (default: the Mac app's folder,
                        ~/Library/Application Support/Sutra)
  SUTRA_OLLAMA_URL    Ollama base URL for optional semantic search
                        (default http://127.0.0.1:11434)
  SUTRA_EMBED_MODEL   Embedding model (default nomic-embed-text)
`;

async function serve(): Promise<void> {
  const engine = MemoryEngine.default();
  const server = createServer(engine, version);
  const shutdown = () => {
    try {
      engine.close();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);
  await server.connect(new StdioServerTransport());
}

async function cli(command: string, rest: string[]): Promise<number> {
  const engine = MemoryEngine.default();
  const print = (line = "") => process.stdout.write(`${line}\n`);
  try {
    switch (command) {
      case "status": {
        const s = engine.stats();
        const emb = engine.embeddingStatus();
        print(`Data dir        ${s.data_dir}`);
        print(`Database        ${(s.db_size_bytes / 1e6).toFixed(1)} MB, schema v${s.schema_version}`);
        print(`Captures        ${s.event_count} (${s.events_last_24h} in the last 24h)`);
        print(`First / last    ${s.first_event_local ?? "-"} / ${s.last_event_local ?? "-"}`);
        print(`Screenshots     ${s.screenshot_count}`);
        print(`Open tasks      ${s.open_task_count}`);
        print(
          `Capture         ${s.capture_paused == null ? "Mac app has not run against this folder" : s.capture_paused ? "paused" : "on"}`
        );
        print(`MCP access      ${s.mcp_enabled ? "on" : "OFF (switched off in the Mac app)"}`);
        print(
          `Semantic search ${(await engine.ollamaAvailable()) ? "Ollama reachable" : "Ollama not reachable"}, ` +
            `${emb.embedded} embedded, ${emb.pending} pending (${emb.model})`
        );
        return 0;
      }
      case "search": {
        const query = rest.join(" ").trim();
        if (!query) {
          process.stderr.write("Usage: sutra-mcp search <query>\n");
          return 2;
        }
        const hits = engine.searchMemory(query, undefined, 10);
        if (hits.length === 0) print("No matches.");
        for (const h of hits) {
          print(`${h.time_local}  ${h.app_name}  ${h.window_title ?? ""}`);
          print(`    ${h.excerpt}`);
        }
        return 0;
      }
      case "timeline": {
        const range = parseWhen(rest.join(" ").trim() || "today");
        const buckets = engine.timeline(range.start, range.end, "hour");
        if (buckets.length === 0) print("No captured activity in that window.");
        for (const b of buckets) {
          const apps = b.apps
            .slice(0, 4)
            .map((a) => `${a.name} ${formatDuration(a.minutes * 60)}`)
            .join(", ");
          print(`${b.label}  ${formatDuration(b.active_minutes * 60).padStart(6)}  ${apps}`);
        }
        return 0;
      }
      case "tasks": {
        engine.detectOpenTasks();
        const tasks = engine.listOpenTasks(50).filter((t) => t.kind !== "system");
        if (tasks.length === 0) print("No open loops.");
        for (const t of tasks) {
          print(`[${t.kind}] ${t.title}  (${t.first_seen_local})`);
          if (t.context_snippet) print(`    ${t.context_snippet}`);
        }
        return 0;
      }
      case "seed-demo": {
        const n = engine.seedDemo();
        engine.detectOpenTasks();
        print(`Added ${n} synthetic captures (tagged "demo") to ${engine.dbPath}`);
        print(`Try: sutra-mcp search "bm25"   ·   sutra-mcp timeline yesterday   ·   sutra-mcp tasks`);
        return 0;
      }
      case "clear-demo": {
        print(`Removed ${engine.clearDemo()} synthetic captures.`);
        return 0;
      }
      default:
        process.stderr.write(`Unknown command "${command}".\n\n${HELP}`);
        return 2;
    }
  } finally {
    engine.close();
  }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "--version" || command === "-v") {
    process.stdout.write(`${version}\n`);
  } else if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(HELP);
  } else if (!command || command === "serve") {
    await serve();
  } else {
    process.exitCode = await cli(command, rest);
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
