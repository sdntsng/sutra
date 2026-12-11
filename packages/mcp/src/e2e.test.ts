/**
 * End to end: start the real server binary over stdio, the way Claude Desktop
 * or Cursor does, and drive every tool through the MCP client SDK.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MemoryEngine, setSetting } from "sutra-memory";

const BIN = fileURLToPath(new URL("./index.js", import.meta.url));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sutra-e2e-"));
const env = {
  ...(process.env as Record<string, string>),
  SUTRA_DATA_DIR: dataDir,
  SUTRA_OLLAMA_URL: "http://127.0.0.1:9", // nothing listens here
  TZ: "Asia/Kolkata",
};
const run = (...args: string[]) =>
  execFileSync(process.execPath, [BIN, ...args], { env, encoding: "utf8" });

let client: Client;

type ToolResult = {
  isError?: boolean;
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
};

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  const text = result.content.find((c) => c.type === "text")?.text ?? "";
  return { result, text, json: () => JSON.parse(text) };
}

before(async () => {
  assert.match(run("seed-demo"), /Added \d+ synthetic captures/);
  client = new Client({ name: "sutra-e2e", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN], env }));
});

after(async () => {
  await client.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("cli", () => {
  it("prints version, help and status without starting a server", () => {
    assert.match(run("--version"), /^\d+\.\d+\.\d+\n$/);
    assert.match(run("--help"), /SUTRA_DATA_DIR/);
    const status = run("status");
    assert.ok(status.includes(dataDir));
    assert.match(status, /Captures\s+\d{3,}/);
  });

  it("searches, lists and rejects unknown commands", () => {
    assert.match(run("search", "pricing", "deck"), /Slack/);
    assert.match(run("timeline", "yesterday"), /\d{4}-\d{2}-\d{2} 09:00/);
    assert.match(run("tasks"), /\[commitment\]/);
    assert.throws(() => run("nonsense"), /Unknown command/);
  });
});

describe("mcp server over stdio", () => {
  it("advertises its tools with schemas and instructions", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      "embed_recent_memory",
      "get_event",
      "get_timeline",
      "list_day_summaries",
      "list_open_tasks",
      "memory_status",
      "search_memory",
      "sync_memory",
      "update_open_task",
    ]);
    for (const tool of tools) {
      assert.ok(tool.description && tool.description.length > 40, tool.name);
      assert.equal(tool.inputSchema.type, "object");
    }
    assert.equal(tools.find((t) => t.name === "search_memory")!.annotations?.readOnlyHint, true);
    assert.match(client.getInstructions() ?? "", /local timezone/);
    assert.equal(client.getServerVersion()?.name, "sutra");
  });

  it("search_memory finds a screen and get_event reads it back", async () => {
    const search = (await call("search_memory", { query: "what did the docs say about bm25?" })).json();
    assert.equal(search.mode, "keyword");
    assert.ok(search.count >= 1);
    const hit = search.hits[0];
    assert.match(hit.excerpt, /bm25/i);
    assert.match(hit.time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

    const event = (await call("get_event", { id: hit.id, include_screenshot: true })).json();
    assert.equal(event.id, hit.id);
    assert.match(event.text, /bm25/i);
    assert.equal(event.has_screenshot, false);

    const missing = await call("get_event", { id: "does-not-exist" });
    assert.equal(missing.result.isError, true);
  });

  it("search_memory applies time and app filters", async () => {
    const slack = (await call("search_memory", { query: "pricing deck", app: "slack", when: "last 3 days" })).json();
    assert.ok(slack.count >= 1);
    assert.ok(slack.hits.every((h: { app: string }) => h.app === "Slack"));

    const cursor = (await call("search_memory", { query: "rankResults", app: "cursor" })).json();
    assert.ok(cursor.count >= 1);
    assert.equal(cursor.hits[0].app, "Cursor");

    // Demo data ends yesterday, so "last 10 minutes" has nothing, and says why.
    const none = (await call("search_memory", { query: "pricing deck", when: "last 10 minutes" })).json();
    assert.equal(none.count, 0);
    assert.match(none.hint, /Memory holds \d+ captures/);

    const bad = await call("search_memory", { query: "x", when: "the other day" });
    assert.equal(bad.result.isError, true);
    assert.match(bad.text, /Could not understand time/);
  });

  it("get_event attaches a screenshot only from the screenshots folder", async () => {
    const engine = new MemoryEngine(path.join(dataDir, "memory.db"));
    const inside = path.join(engine.screenshotsDir, "shot.jpg");
    const outside = path.join(dataDir, "secret.jpg");
    fs.writeFileSync(inside, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    fs.writeFileSync(outside, "not yours");
    const now = Date.now() / 1000;
    engine.insertEvents([
      { id: "with-shot", timestamp_start: now - 5, timestamp_end: now, source: "screen", ocr_text: "has a screenshot", screenshot_path: inside },
      { id: "escape", timestamp_start: now - 5, timestamp_end: now, source: "screen", ocr_text: "points elsewhere", screenshot_path: outside },
    ]);
    engine.close();

    const good = await call("get_event", { id: "with-shot", include_screenshot: true });
    const image = good.result.content.find((c) => c.type === "image");
    assert.equal(image?.mimeType, "image/jpeg");
    assert.equal(image?.data, "/9j/2Q==");
    assert.equal(good.json().on_screen_seconds, 5);

    const noImageAsked = await call("get_event", { id: "with-shot" });
    assert.equal(noImageAsked.result.content.length, 1);

    const escaped = await call("get_event", { id: "escape", include_screenshot: true });
    assert.equal(escaped.result.content.filter((c) => c.type === "image").length, 0);
  });

  it("get_timeline reports local hours and time per app", async () => {
    const tl = (await call("get_timeline", { when: "yesterday" })).json();
    assert.match(tl.timezone, /UTC\+05:30/);
    assert.equal(tl.granularity, "hour");
    assert.ok(tl.total_active_minutes > 200);
    assert.match(tl.buckets[0].start, / 09:00$/);
    const apps = tl.buckets.flatMap((b: { apps: { app: string }[] }) => b.apps.map((a) => a.app));
    for (const name of ["Chrome", "Cursor", "Slack", "Zoom", "Notion"]) assert.ok(apps.includes(name), name);

    const week = (await call("get_timeline", { when: "last 7 days" })).json();
    assert.equal(week.granularity, "day");
    assert.equal(week.buckets.length, 3); // two demo days + today's two rows

    const onlyZoom = (await call("get_timeline", { when: "yesterday", app: "zoom" })).json();
    assert.equal(onlyZoom.buckets.length, 1);
    assert.match(onlyZoom.buckets[0].start, / 11:00$/);
  });

  it("list_open_tasks surfaces each kind once and update_open_task changes it", async () => {
    const all = (await call("list_open_tasks")).json();
    const kinds = all.tasks.map((t: { kind: string }) => t.kind);
    for (const kind of ["commitment", "unanswered", "meeting"]) assert.ok(kinds.includes(kind), kind);
    const titles = all.tasks.map((t: { title: string }) => t.title);
    // The same standing meeting on two days is two loops; nothing else repeats.
    const perDay = all.tasks.map(
      (t: { title: string; first_seen: string }) => `${t.title}|${t.first_seen.slice(0, 10)}`
    );
    assert.equal(new Set(perDay).size, perDay.length, "no duplicate loops");
    assert.equal(all.count, 6);
    assert.ok(titles.some((t: string) => /pricing deck to the Acme team/.test(t)));

    const commitments = (await call("list_open_tasks", { kind: "commitment" })).json();
    assert.ok(commitments.tasks.every((t: { kind: string }) => t.kind === "commitment"));

    const target = commitments.tasks[0];
    assert.equal((await call("update_open_task", { id: target.id, action: "dismiss" })).json().ok, true);
    const afterDismiss = (await call("list_open_tasks")).json();
    assert.equal(afterDismiss.count, all.count - 1);
    await call("update_open_task", { id: target.id, action: "reopen" });
    await call("update_open_task", { id: target.id, action: "snooze", snooze_hours: 2 });
    assert.equal((await call("list_open_tasks")).json().count, all.count - 1);
    await call("update_open_task", { id: target.id, action: "reopen" });
    assert.equal((await call("list_open_tasks")).json().count, all.count);

    const unknown = await call("update_open_task", { id: "nope", action: "dismiss" });
    assert.equal(unknown.result.isError, true);
  });

  it("list_day_summaries and memory_status describe the store", async () => {
    const days = (await call("list_day_summaries", { days_back: 3 })).json();
    assert.equal(days.summaries.length, 3);
    assert.match(days.summaries[1].summary, /Most time in: .*Cursor/);

    const status = (await call("memory_status")).json();
    assert.equal(status.data_dir, dataDir);
    assert.ok(status.event_count > 500);
    assert.equal(status.mcp_enabled, true);
    assert.equal(status.semantic_search.ollama_available, false);
    assert.equal(status.providers.memory.provider, "local");
    assert.equal(status.providers.llm.provider, "none");
    assert.equal(status.providers.llm.has_api_key, false);
    assert.equal(status.memory_provider.available, true);
    assert.match(status.version, /^\d+\.\d+\.\d+$/);

    const synced = (await call("sync_memory", {})).json();
    assert.equal(synced.llm_tasks.provider, "none");
    assert.equal(synced.llm_tasks.ran, false);
    assert.equal(synced.memory_provider.provider, "local");
    assert.equal(synced.memory_provider.synced, 0);
  });

  it("embed_recent_memory explains itself when Ollama is absent", async () => {
    const out = (await call("embed_recent_memory", { limit: 5 })).json();
    assert.equal(out.ollama_available, false);
    assert.equal(out.embedded_now, 0);
    assert.ok(out.pending > 0);
    assert.match(out.hint, /ollama pull nomic-embed-text/);
  });

  it("rejects malformed arguments instead of crashing", async () => {
    const bad = await call("search_memory", { query: 42 });
    assert.equal(bad.result.isError, true);
    const stillUp = await call("memory_status");
    assert.equal(stillUp.result.isError, undefined);
  });

  it("goes dark when MCP access is switched off in the app, live", async () => {
    const engine = new MemoryEngine(path.join(dataDir, "memory.db"));
    setSetting(engine.db, "mcp_enabled", "0");
    try {
      for (const [name, args] of [
        ["search_memory", { query: "pricing" }],
        ["get_timeline", {}],
        ["list_open_tasks", {}],
        ["list_day_summaries", {}],
        ["get_event", { id: "with-shot" }],
        ["sync_memory", {}],
      ] as const) {
        const res = await call(name, args);
        assert.equal(res.result.isError, true, name);
        assert.match(res.text, /switched off/);
        assert.doesNotMatch(res.text, /pricing deck|Slack/);
      }
      const status = (await call("memory_status")).json();
      assert.deepEqual(Object.keys(status).sort(), ["mcp_enabled", "note"]);
    } finally {
      setSetting(engine.db, "mcp_enabled", "1");
      engine.close();
    }
    assert.ok((await call("search_memory", { query: "pricing" })).json().count >= 1);
  });
});
