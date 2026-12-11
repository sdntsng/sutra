#!/usr/bin/env node
import { createRequire } from "node:module";
import { createInterface } from "node:readline/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  EMBEDDING_PROVIDERS,
  LLM_PROVIDERS,
  MEMORY_PROVIDERS,
  MemoryEngine,
  formatDuration,
  parseWhen,
  type EmbeddingProviderKind,
  type LlmProviderKind,
  type MemoryProviderKind,
} from "sutra-memory";
import { createServer } from "./server.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

const HELP = `sutra-mcp ${version} - MCP server for Sutra ambient memory

Usage:
  sutra-mcp                    Start the MCP server on stdio (what MCP clients run)
  sutra-mcp setup              Interactive onboarding for memory, LLM, and embedding providers
  sutra-mcp providers          Show configured providers (keys redacted) and check health
  sutra-mcp sync               Run LLM open-loop extraction/closure and memory provider sync
  sutra-mcp status             Show what is in memory and whether capture looks healthy
  sutra-mcp search <query>     Keyword search from the terminal
  sutra-mcp timeline [when]    Activity timeline (default: today)
  sutra-mcp tasks              List open loops
  sutra-mcp seed-demo          Add two days of synthetic history to try the tools
  sutra-mcp clear-demo         Remove the synthetic history again
  sutra-mcp --version | --help

Environment:
  SUTRA_DATA_DIR          Folder holding memory.db & providers.json
                          (default: ~/Library/Application Support/Sutra)
  SUTRA_MEMORY_PROVIDER   local | brainy-local | mem0 | supermemory | zep | custom
  SUTRA_BRAINY_URL        Local Brainy URL (default http://127.0.0.1:8080)
  SUTRA_LLM_PROVIDER      none | ollama | openai | anthropic | gemini | openrouter | openai-compatible
  SUTRA_EMBED_PROVIDER    none | ollama | openai | gemini | openai-compatible
  SUTRA_OLLAMA_URL        Ollama base URL (default http://127.0.0.1:11434)
  SUTRA_EMBED_MODEL       Embedding model (default nomic-embed-text)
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

async function runSetupWizard(engine: MemoryEngine): Promise<number> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const print = (line = "") => process.stdout.write(`${line}\n`);

  async function ask(prompt: string, fallback = ""): Promise<string> {
    const suffix = fallback ? ` [${fallback}]` : "";
    const answer = (await rl.question(`${prompt}${suffix}: `)).trim();
    return answer || fallback;
  }

  async function pick<K extends string>(
    title: string,
    options: readonly {
      id: K;
      label: string;
      description: string;
      comingSoon?: boolean;
    }[],
    current: K
  ): Promise<K> {
    print();
    print(title);
    options.forEach((opt, i) => {
      const marker = opt.id === current ? " (current)" : "";
      const soon = opt.comingSoon ? " [COMING SOON]" : "";
      print(`  ${i + 1}. ${opt.label}${soon}${marker}`);
      print(`     ${opt.description}`);
    });
    const defaultIndex = Math.max(1, options.findIndex((o) => o.id === current) + 1);
    while (true) {
      const raw = await ask("Choose a number", String(defaultIndex));
      const idx = Number(raw) - 1;
      const chosen = options[idx];
      if (!chosen) {
        print(`Please enter a number from 1 to ${options.length}.`);
        continue;
      }
      if (chosen.comingSoon) {
        print(`${chosen.label} is coming soon. Pick another option for now (e.g. Brainy (local)).`);
        continue;
      }
      return chosen.id;
    }
  }

  try {
    const cfg = engine.providers();
    print(`Sutra setup (${engine.dataDir})`);
    print("Base defaults stay 100% local (SQLite + FTS5 + rule-based open loops).");
    print("Press Enter at any prompt to keep the default.");

    // 1. Memory provider
    const memId = await pick<MemoryProviderKind>(
      "Step 1/3 — Memory provider:",
      MEMORY_PROVIDERS,
      cfg.memory.provider === "brainy-cloud" ? "local" : cfg.memory.provider
    );
    const memMeta = MEMORY_PROVIDERS.find((p) => p.id === memId);
    cfg.memory.provider = memId;
    if (memId !== "local") {
      cfg.memory.base_url = await ask("Memory provider base URL", cfg.memory.base_url || memMeta?.defaultBaseUrl || "");
      if (memId === "brainy-local") {
        cfg.memory.tenant_id = await ask("Brainy tenant_id", cfg.memory.tenant_id || "sutra");
        cfg.memory.subject_id = await ask("Brainy subject_id", cfg.memory.subject_id || "local");
        const key = await ask("Brainy API key (optional for local Compose)", "");
        if (key) cfg.memory.api_key = key;
      } else {
        cfg.memory.user_id = await ask("User / container ID", cfg.memory.user_id || "sutra-user");
        const key = await ask(`${memMeta?.label ?? memId} API key (leave blank to keep existing)`, "");
        if (key) cfg.memory.api_key = key;
      }
    }

    // 2. LLM task extractor
    const llmId = await pick<LlmProviderKind>(
      "Step 2/3 — Open-loop task intelligence (who owes whom, auto-close on reply, reply drafts):",
      LLM_PROVIDERS,
      cfg.llm.provider
    );
    const llmMeta = LLM_PROVIDERS.find((p) => p.id === llmId);
    if (cfg.llm.provider !== llmId) delete cfg.llm.api_key;
    cfg.llm.provider = llmId;
    if (llmId !== "none") {
      cfg.llm.base_url = llmId === "openrouter" ? llmMeta?.defaultBaseUrl : await ask(
        "LLM base URL",
        llmMeta?.defaultBaseUrl ?? cfg.llm.base_url ?? ""
      );
      cfg.llm.model = await ask("LLM model", llmMeta?.defaultModel ?? cfg.llm.model ?? "");
      if (llmId === "openrouter") {
        print("To use OpenRouter from this CLI, set SUTRA_LLM_API_KEY in your environment.");
      } else if (llmMeta?.needsApiKey || llmId === "openai-compatible") {
        const key = await ask("LLM API key (leave blank to use env var or keep existing)", "");
        if (key) cfg.llm.api_key = key;
      }
    }

    // 3. Embeddings
    const embId = await pick<EmbeddingProviderKind>(
      "Step 3/3 — Embedding model for semantic search:",
      EMBEDDING_PROVIDERS,
      cfg.embedding.provider
    );
    const embMeta = EMBEDDING_PROVIDERS.find((p) => p.id === embId);
    cfg.embedding.provider = embId;
    if (embId !== "none") {
      cfg.embedding.base_url = await ask(
        "Embedding base URL",
        embMeta?.defaultBaseUrl ?? cfg.embedding.base_url ?? ""
      );
      cfg.embedding.model = await ask(
        "Embedding model",
        embMeta?.defaultModel ?? cfg.embedding.model ?? ""
      );
      if (embMeta?.needsApiKey || embId === "openai-compatible") {
        const key = await ask("Embedding API key (leave blank to use env var or keep existing)", "");
        if (key) cfg.embedding.api_key = key;
      }
    }

    cfg.onboarding_completed = true;
    const savedPath = engine.saveProviders(cfg);
    print();
    print(`Saved ${savedPath} (mode 0600).`);

    const memHealth = await engine.testMemoryProvider();
    const llmHealth = await engine.testLlmProvider();
    const embOk = await engine.embeddingAvailable();
    print(`Memory provider : ${memHealth.provider} — ${memHealth.detail}`);
    print(`Open-loop LLM   : ${llmHealth.provider} — ${llmHealth.detail}`);
    print(`Embeddings      : ${cfg.embedding.provider} (${embOk ? "ready" : "not configured/reachable"})`);
    print();
    print("Connect Claude Code:  claude mcp add sutra -- npx -y sutra-mcp");
    return 0;
  } finally {
    rl.close();
  }
}

async function cli(command: string, rest: string[]): Promise<number> {
  const engine = MemoryEngine.default();
  const print = (line = "") => process.stdout.write(`${line}\n`);
  try {
    switch (command) {
      case "setup":
        return await runSetupWizard(engine);
      case "providers": {
        const pub = engine.publicProviders();
        const memHealth = await engine.testMemoryProvider();
        const llmHealth = await engine.testLlmProvider();
        const embAvail = await engine.embeddingAvailable();
        print(`Onboarding      ${pub.onboarding_completed ? "completed" : "not run yet (run: sutra-mcp setup)"}`);
        print(
          `Memory provider ${pub.memory.provider}  ${memHealth.available ? "OK" : memHealth.coming_soon ? "COMING SOON" : "UNAVAILABLE"}  (${memHealth.detail})`
        );
        print(
          `Open-loop LLM   ${pub.llm.provider}  ${llmHealth.ok ? "OK" : "UNAVAILABLE"}  (${llmHealth.detail})`
        );
        print(
          `Embeddings      ${pub.embedding.provider}  ${embAvail ? "OK" : "OFF/UNAVAILABLE"}  (${pub.embedding.model ?? "-"})`
        );
        return 0;
      }
      case "sync": {
        const ruleAdded = engine.detectOpenTasks();
        const llm = await engine.syncOpenTasksWithLLM();
        const mem = await engine.syncMemoryProvider(50);
        print(`Rules scan      +${ruleAdded} open task(s)`);
        print(
          `LLM extractor   ${llm.provider}: ${llm.ran ? `${llm.threads_scanned} thread(s), +${llm.created} created, ${llm.closed} auto-closed` : llm.error ?? "disabled"}`
        );
        print(
          `Memory sync     ${mem.provider}: ${mem.error ? mem.error : `${mem.synced} event(s) synced`}`
        );
        return 0;
      }
      case "status": {
        const s = engine.stats();
        const emb = engine.embeddingStatus();
        const pub = engine.publicProviders();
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
        print(`Memory provider ${pub.memory.provider}`);
        print(`Open-loop LLM   ${pub.llm.provider}${pub.llm.provider !== "none" ? ` (${pub.llm.model})` : ""}`);
        print(
          `Semantic search ${emb.provider} (${(await engine.embeddingAvailable()) ? "ready" : "not reachable/configured"}), ` +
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
          const meta = [t.owner === "them" ? "waiting" : null, t.counterparty, t.due_hint]
            .filter(Boolean)
            .join(" · ");
          print(`[${t.kind}] ${t.title}${meta ? `  (${meta})` : ""}  [${t.first_seen_local}]`);
          if (t.context_snippet) print(`    ${t.context_snippet}`);
          if (t.suggested_reply) print(`    Draft reply: ${t.suggested_reply}`);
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
