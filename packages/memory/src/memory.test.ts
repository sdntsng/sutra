// Pin the zone before any Date is created: half-hour offsets are where
// "bucket by UTC" bugs show up.
process.env.TZ = "Asia/Kolkata";

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  MemoryEngine,
  candidatesFor,
  classifyContext,
  defaultDataDir,
  localDayBounds,
  localDayKey,
  normalizeKey,
  parseWhen,
  setSetting,
  taskIdForKey,
  type MemoryEvent,
} from "./index.js";
import { bufferToFloat32, cosineSimilarity, float32ToBuffer } from "./embeddings.js";

const NOW = Date.now() / 1000;
let seq = 0;

function ev(partial: Partial<MemoryEvent> & { ago: number }): MemoryEvent {
  const { ago, ...rest } = partial;
  const ts = NOW - ago;
  return {
    id: `e${++seq}`,
    timestamp_start: ts,
    timestamp_end: ts,
    source: "screen",
    app_id: "com.apple.Safari",
    ...rest,
  };
}

function tempEngine(): { engine: MemoryEngine; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutra-test-"));
  return { engine: new MemoryEngine(path.join(dir, "memory.db")), dir };
}

describe("data dir", () => {
  it("keeps everything next to the database it was given", () => {
    const { engine, dir } = tempEngine();
    assert.equal(engine.dataDir, dir);
    assert.equal(engine.screenshotsDir, path.join(dir, "screenshots"));
    assert.ok(fs.existsSync(engine.screenshotsDir));
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("honours SUTRA_DATA_DIR", () => {
    const prev = process.env.SUTRA_DATA_DIR;
    process.env.SUTRA_DATA_DIR = "/tmp/somewhere/else";
    try {
      assert.equal(defaultDataDir(), "/tmp/somewhere/else");
    } finally {
      if (prev === undefined) delete process.env.SUTRA_DATA_DIR;
      else process.env.SUTRA_DATA_DIR = prev;
    }
  });
});

describe("time", () => {
  const noon = new Date(2026, 11, 6, 12, 0, 0).getTime() / 1000;

  it("uses local calendar days", () => {
    // 01:00 IST on 6 Dec is still 5 Dec in UTC.
    const early = new Date(2026, 11, 6, 1, 0, 0).getTime() / 1000;
    assert.equal(localDayKey(early), "2026-12-06");
    const b = localDayBounds("2026-12-06");
    assert.equal(b.end - b.start, 86400);
    assert.ok(early >= b.start && early < b.end);
  });

  it("parses the documented vocabulary", () => {
    const day = localDayBounds("2026-12-06");
    assert.equal(parseWhen("today", noon).start, day.start);
    assert.deepEqual(parseWhen("yesterday", noon), localDayBounds("2026-12-05"));
    assert.deepEqual(parseWhen("2026-12-01", noon), localDayBounds("2026-12-01"));
    assert.deepEqual(parseWhen("2026-12-01..2026-12-03", noon), {
      start: localDayBounds("2026-12-01").start,
      end: localDayBounds("2026-12-03").end,
    });
    assert.equal(Math.round(noon - parseWhen("last 3 hours", noon).start), 3 * 3600 - 1);
    assert.equal(Math.round(noon - parseWhen("2d", noon).start), 2 * 86400 - 1);
    assert.equal(Math.round(noon - parseWhen("last week", noon).start), 7 * 86400 - 1);
    // 6 Dec 2026 is a Sunday; the week started Monday 30 Nov.
    assert.equal(parseWhen("this week", noon).start, localDayBounds("2026-11-30").start);
    const range = parseWhen("2026-12-06 09:00..2026-12-06 10:30", noon);
    assert.equal(range.end - range.start, 5400);
  });

  it("refuses to guess", () => {
    assert.throws(() => parseWhen("sometime recently", noon), /Could not understand/);
    assert.throws(() => parseWhen("2026-13-40", noon));
  });
});

describe("search", () => {
  let engine: MemoryEngine;
  let dir: string;

  before(() => {
    ({ engine, dir } = tempEngine());
    engine.insertEvents([
      ev({
        ago: 4000,
        window_title: "Rust lifetimes explained - Blog",
        url: "https://example.com/rust-lifetimes",
        ocr_text:
          "Navigation Home About\n".repeat(20) +
          "A lifetime is a construct the borrow checker uses to ensure all borrows are valid.\n" +
          "Footer links\n".repeat(20),
      }),
      ev({
        ago: 3000,
        app_id: "com.tinyspeck.slackmacgap",
        window_title: "#general - Slack",
        ocr_text: "Someone mentioned rust on the old bike. Unrelated lifetimes of batteries.",
      }),
      ev({
        ago: 2000,
        window_title: "Pasta recipe",
        ocr_text: "Boil water. Add salt. Cook the pasta for nine minutes.",
      }),
    ]);
    // The same screen captured five more times within a minute.
    engine.insertEvents(
      Array.from({ length: 5 }, (_, i) =>
        ev({
          ago: 2000 - (i + 1) * 5,
          window_title: "Pasta recipe",
          ocr_text: `Boil water. Add salt. Cook the pasta for nine minutes. ${i}`,
        })
      )
    );
  });
  after(() => {
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("ranks better matches higher (bm25 is negative; do not invert it)", () => {
    const hits = engine.searchMemory("rust lifetimes");
    assert.equal(hits[0]!.window_title, "Rust lifetimes explained - Blog");
    assert.ok(hits.length >= 2);
    assert.ok(hits[0]!.relevance_score > hits[1]!.relevance_score);
    for (const h of hits) assert.ok(h.relevance_score > 0 && h.relevance_score <= 1);
  });

  it("excerpts the matching text, not the top of the screen", () => {
    const [hit] = engine.searchMemory("borrow checker");
    assert.match(hit!.excerpt, /borrow checker/);
    assert.ok(hit!.excerpt.length < 600);
  });

  it("answers natural-language questions that do not match every word", () => {
    assert.equal(engine.searchMemory("lifetimes zebra").length > 0, true);
    const hits = engine.searchMemory("what was that article I saw about rust lifetimes?");
    assert.equal(hits[0]!.window_title, "Rust lifetimes explained - Blog");
  });

  it("collapses repeated captures of one window", () => {
    const hits = engine.searchMemory("pasta");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]!.similar_count, 5);
  });

  it("filters by app, source and time", () => {
    const slack = engine.searchMemory("rust", { app: "slack" });
    assert.equal(slack.length, 1);
    assert.equal(slack[0]!.app_name, "Slack");
    assert.equal(engine.searchMemory("rust", { source: "call" }).length, 0);
    const recent = engine.searchMemory("rust", { time_range: { start: NOW - 3500 } });
    assert.deepEqual(
      recent.map((h) => h.app_id),
      ["com.tinyspeck.slackmacgap"]
    );
    assert.equal(engine.searchMemory("rust", { app: "100%" }).length, 0);
  });

  it("survives hostile query syntax", () => {
    for (const q of ['"', "AND OR NOT", "a:b (c", "*", "NEAR(x y)", "-", "col:^x"]) {
      assert.doesNotThrow(() => engine.searchMemory(q));
    }
    assert.deepEqual(engine.searchMemory("   "), []);
  });

  it("keeps the FTS index consistent when an event id is re-inserted", () => {
    const id = "reinsert-me";
    const base = { id, timestamp_start: NOW - 100, timestamp_end: NOW - 100, source: "screen" };
    engine.insertEvents([{ ...base, ocr_text: "quokka sighting" }]);
    engine.insertEvents([{ ...base, ocr_text: "wombat sighting" }]);
    assert.equal(engine.searchMemory("quokka").length, 0);
    assert.equal(engine.searchMemory("wombat").length, 1);
    engine.db.exec(`INSERT INTO events_fts(events_fts) VALUES ('integrity-check')`);
  });

  it("does not reindex when only timestamp_end moves", () => {
    engine.db.prepare(`UPDATE events SET timestamp_end = timestamp_end + 30`).run();
    assert.equal(engine.searchMemory("wombat").length, 1);
    engine.db.exec(`INSERT INTO events_fts(events_fts) VALUES ('integrity-check')`);
    const sql = engine.db
      .prepare(`SELECT sql FROM sqlite_master WHERE name = 'events_au'`)
      .pluck()
      .get() as string;
    assert.match(sql, /UPDATE OF ocr_text/);
  });
});

describe("timeline", () => {
  it("buckets by local hour and day, and estimates time per app", () => {
    const { engine, dir } = tempEngine();
    const day = localDayBounds("2026-12-01");
    const at = (h: number, m: number, s = 0) => day.start + h * 3600 + m * 60 + s;
    const events: MemoryEvent[] = [];
    // 00:10–00:20 local (still the previous day in UTC), a capture every 10s.
    for (let i = 0; i < 60; i++) {
      events.push({
        id: `night-${i}`,
        timestamp_start: at(0, 10, i * 10),
        timestamp_end: at(0, 10, i * 10),
        source: "screen",
        app_id: "com.apple.Safari",
        window_title: "Late reading",
      });
    }
    // 10:00 local: one static screen held for 20 minutes, then a 3h gap.
    events.push({
      id: "held",
      timestamp_start: at(10, 0),
      timestamp_end: at(10, 20),
      source: "screen",
      app_id: "com.tinyspeck.slackmacgap",
      window_title: "#general - Slack",
    });
    events.push({
      id: "later",
      timestamp_start: at(13, 30),
      timestamp_end: at(13, 30),
      source: "screen",
      app_id: "com.apple.Safari",
      window_title: "Afternoon",
    });
    engine.insertEvents(events);

    const hours = engine.timeline(day.start, day.end, "hour");
    assert.deepEqual(
      hours.map((b) => b.label),
      ["2026-12-01 00:00", "2026-12-01 10:00", "2026-12-01 13:00"]
    );
    assert.equal(hours[0]!.start, day.start);
    assert.equal(hours[0]!.event_count, 60);
    // ~10 minutes of continuous captures.
    assert.ok(Math.abs(hours[0]!.active_minutes - 10.8) < 0.2, String(hours[0]!.active_minutes));
    // Held 20 min, plus at most the dwell cap; the 3h gap is not counted.
    assert.ok(hours[1]!.active_minutes >= 20 && hours[1]!.active_minutes <= 21.1);
    assert.equal(hours[1]!.apps[0]!.name, "Slack");

    const days = engine.timeline(day.start, day.end, "day");
    assert.equal(days.length, 1);
    assert.equal(days[0]!.label, "2026-12-01");
    assert.equal(days[0]!.start, day.start);
    assert.equal(days[0]!.event_count, 62);
    assert.equal(days[0]!.apps[0]!.app_id, "com.tinyspeck.slackmacgap");

    const onlySlack = engine.timeline(day.start, day.end, "day", { app: "slack" });
    assert.equal(onlySlack[0]!.event_count, 1);

    const summary = engine.buildDaySummary("2026-12-01");
    assert.equal(summary.event_count, 62);
    assert.match(summary.summary_text, /between 00:10 and 13:30/);
    assert.match(summary.summary_text, /Slack \(2\dm\)/);
    assert.equal(engine.buildDaySummary("2026-11-30").summary_text, "No captured activity on 2026-11-30.");

    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("open tasks", () => {
  it("classifies where a screen came from", () => {
    assert.equal(classifyContext({ app_id: "com.tinyspeck.slackmacgap" }), "chat");
    assert.equal(
      classifyContext({ app_id: "com.google.Chrome", url: "https://mail.google.com/mail/u/0/" }),
      "chat"
    );
    assert.equal(
      classifyContext({ app_id: "com.google.Chrome", url: "https://meet.google.com/abc-defg-hij" }),
      "meeting"
    );
    assert.equal(classifyContext({ app_id: "us.zoom.xos", window_title: "Zoom Meeting" }), "meeting");
    assert.equal(
      classifyContext({ app_id: "com.apple.Safari", url: "https://github.com/a/b/pull/1" }),
      "collab"
    );
    // No URL (Automation permission denied): fall back to the tab title.
    assert.equal(classifyContext({ app_id: "com.apple.Safari", window_title: "Inbox - Gmail" }), "chat");
    // Ordinary pages are nothing, whatever words they contain.
    assert.equal(
      classifyContext({
        app_id: "com.apple.Safari",
        url: "https://example.com/async-teams",
        window_title: "How async teams sync in a meeting",
      }),
      null
    );
  });

  it("derives stable ids the Swift agent can reproduce", () => {
    assert.equal(normalizeKey("  I'll SEND the deck — by Friday!! "), "i ll send the deck by friday");
    assert.equal(taskIdForKey("commitment|i ll send the deck by friday"), "a31bbdad02c51f25");
  });

  it("ignores promises on ordinary web pages", () => {
    const found = candidatesFor({
      id: "x",
      timestamp_start: NOW,
      timestamp_end: NOW,
      source: "browser",
      app_id: "com.apple.Safari",
      url: "https://example.com/article",
      window_title: "Ten tips, could you believe it?",
      ocr_text: "I'll send you my thoughts in the next post. Can you believe it? Please subscribe.",
      transcript: null,
    });
    assert.deepEqual(found, []);
  });

  it("creates one task per commitment, however often it is on screen", () => {
    const { engine, dir } = tempEngine();
    const screen = (i: number) =>
      `# launch\nPriya 10:31\nDo we have the deck?\nMaya 10:33\nI'll send the pricing deck by Friday.\nscroll ${i}`;
    engine.insertEvents(
      Array.from({ length: 40 }, (_, i) =>
        ev({
          ago: 3000 - i * 5,
          app_id: "com.tinyspeck.slackmacgap",
          window_title: "#launch - Slack",
          ocr_text: screen(i),
        })
      )
    );
    assert.equal(engine.detectOpenTasks(), 1);
    let tasks = engine.listOpenTasks();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0]!.kind, "commitment");
    assert.match(tasks[0]!.title, /I'll send the pricing deck by Friday/);
    assert.ok(tasks[0]!.staleness_hours >= 0.8 && tasks[0]!.staleness_hours <= 0.9);

    // Nothing new to scan: the watermark means old events are not re-read.
    assert.equal(engine.detectOpenTasks(), 0);

    // Dismissed stays dismissed when the same line shows up again.
    engine.dismissTask(tasks[0]!.id);
    engine.insertEvents([
      ev({
        ago: 10,
        app_id: "com.tinyspeck.slackmacgap",
        window_title: "#launch - Slack",
        ocr_text: screen(99),
      }),
    ]);
    assert.equal(engine.detectOpenTasks(), 0);
    assert.equal(engine.listOpenTasks().length, 0);

    assert.equal(engine.reopenTask(tasks[0]!.id), true);
    tasks = engine.listOpenTasks();
    assert.equal(tasks.length, 1);
    assert.equal(engine.snoozeTask(tasks[0]!.id, 1), true);
    assert.equal(engine.listOpenTasks().length, 0);
    assert.equal(engine.dismissTask("nope"), false);

    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("holds asks until the thread has gone cold, and meetings until they are over", () => {
    const { engine, dir } = tempEngine();
    const gmail = {
      app_id: "com.google.Chrome",
      url: "https://mail.google.com/mail/u/0/#inbox",
      window_title: "Q3 invoice - Gmail",
    };
    engine.insertEvents([
      // Asked five hours ago: cold.
      ev({ ago: 5 * 3600, ...gmail, ocr_text: "Arjun\nCould you share the signed Q3 invoice before Thursday?" }),
      // Asked ten minutes ago: too fresh to nag about.
      ev({ ago: 600, ...gmail, window_title: "Offsite - Gmail", ocr_text: "Sara\nCan you confirm the offsite dates by Monday?" }),
      // A 30-minute meeting that ended two hours ago.
      ...Array.from({ length: 30 }, (_, i) =>
        ev({ ago: 2.5 * 3600 - i * 60, app_id: "us.zoom.xos", window_title: "Zoom Meeting - Product sync", ocr_text: `slide ${i}` })
      ),
      // A meeting still going on.
      ...Array.from({ length: 10 }, (_, i) =>
        ev({ ago: 600 - i * 60, app_id: "us.zoom.xos", window_title: "Zoom Meeting - Board", ocr_text: `slide ${i}` })
      ),
      // A two-second glance at Zoom yesterday is not a meeting.
      ev({ ago: 30 * 3600, app_id: "us.zoom.xos", window_title: "Zoom Meeting - Glance", ocr_text: "x" }),
    ]);
    engine.detectOpenTasks();
    const tasks = engine.listOpenTasks();
    assert.deepEqual(
      tasks.map((t) => `${t.kind}:${t.title}`).sort(),
      [
        "meeting:Meeting follow-up: Zoom Meeting - Product sync",
        "unanswered:Possible unanswered ask: Q3 invoice - Gmail",
      ]
    );
    const ask = tasks.find((t) => t.kind === "unanswered")!;
    assert.match(ask.context_snippet!, /Could you share the signed Q3 invoice/);
    assert.ok(Math.abs(ask.staleness_hours - 5) < 0.2);

    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("only looks back as far as asked, and expires stale loops", () => {
    const { engine, dir } = tempEngine();
    const slack = { app_id: "com.tinyspeck.slackmacgap", window_title: "DM - Slack" };
    engine.insertEvents([
      ev({ ago: 100 * 3600, ...slack, ocr_text: "I'll draft the proposal next week." }),
      ev({ ago: 2 * 3600, ...slack, ocr_text: "Let me follow up with the vendor today." }),
    ]);
    assert.equal(engine.detectOpenTasks(72), 1);
    engine.db.prepare(`UPDATE open_tasks SET created_at = ?`).run(NOW - 15 * 86400);
    assert.equal(engine.listOpenTasks().length, 0);

    engine.ensureWelcomeTask(); // table is not empty: no welcome
    assert.equal(engine.listOpenTasks().length, 0);
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });

    const fresh = tempEngine();
    fresh.engine.ensureWelcomeTask();
    fresh.engine.ensureWelcomeTask();
    assert.deepEqual(
      fresh.engine.listOpenTasks().map((t) => t.kind),
      ["system"]
    );
    fresh.engine.close();
    fs.rmSync(fresh.dir, { recursive: true, force: true });
  });
});

describe("retention", () => {
  it("deletes old events with their screenshots and embeddings, and nothing else", () => {
    const { engine, dir } = tempEngine();
    const shot = (name: string) => {
      const p = path.join(engine.screenshotsDir, name);
      fs.writeFileSync(p, "jpeg");
      return p;
    };
    const outside = path.join(dir, "not-a-screenshot.txt");
    fs.writeFileSync(outside, "keep me");

    engine.insertEvents([
      ev({ id: "old", ago: 100 * 86400, ocr_text: "ancient history", screenshot_path: shot("old.jpg") } as never),
      ev({ id: "evil", ago: 100 * 86400, ocr_text: "path escape", screenshot_path: outside } as never),
      ev({ id: "mid", ago: 10 * 86400, ocr_text: "last week or so", screenshot_path: shot("mid.jpg") } as never),
      ev({ id: "new", ago: 3600, ocr_text: "just now", screenshot_path: shot("new.jpg") } as never),
    ]);
    engine.db
      .prepare(`INSERT INTO embeddings (event_id, model, dim, vector) VALUES ('old', 'm', 1, x'00000000')`)
      .run();

    const result = engine.applyRetention(90, 7);
    assert.deepEqual(result, { deletedEvents: 2, deletedScreenshots: 2 });
    assert.equal(fs.existsSync(path.join(engine.screenshotsDir, "old.jpg")), false);
    assert.equal(fs.existsSync(path.join(engine.screenshotsDir, "mid.jpg")), false);
    assert.equal(fs.existsSync(path.join(engine.screenshotsDir, "new.jpg")), true);
    assert.equal(fs.existsSync(outside), true, "never unlink outside the screenshots dir");
    assert.equal(engine.getEvent("old"), null);
    assert.equal(engine.getEvent("mid")!.screenshot_path, null);
    assert.equal(engine.getEvent("mid")!.ocr_text, "last week or so");
    assert.equal(engine.searchMemory("ancient").length, 0);
    assert.equal((engine.db.prepare(`SELECT COUNT(*) AS n FROM embeddings`).get() as { n: number }).n, 0);
    assert.deepEqual(engine.applyRetention(0), { deletedEvents: 0, deletedScreenshots: 0 });

    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("upgrade from v0.1", () => {
  it("migrates a database created by the 0.1 schema", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutra-test-"));
    const dbPath = path.join(dir, "memory.db");
    const { default: Database } = await import("better-sqlite3");
    const old = new Database(dbPath);
    old.exec(`
      CREATE TABLE events (id TEXT PRIMARY KEY, timestamp_start REAL NOT NULL, timestamp_end REAL NOT NULL,
        source TEXT NOT NULL DEFAULT 'screen', app_id TEXT, window_title TEXT, url TEXT, file_path TEXT,
        ocr_text TEXT, transcript TEXT, tags TEXT NOT NULL DEFAULT '[]', screenshot_path TEXT,
        perceptual_hash TEXT, created_at REAL NOT NULL DEFAULT (unixepoch('now')));
      CREATE VIRTUAL TABLE events_fts USING fts5(id UNINDEXED, ocr_text, window_title, url, transcript,
        content='events', content_rowid='rowid');
      CREATE TRIGGER events_ai AFTER INSERT ON events BEGIN
        INSERT INTO events_fts(rowid, id, ocr_text, window_title, url, transcript)
        VALUES (new.rowid, new.id, new.ocr_text, new.window_title, new.url, new.transcript); END;
      CREATE TRIGGER events_au AFTER UPDATE ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, id, ocr_text, window_title, url, transcript)
        VALUES ('delete', old.rowid, old.id, old.ocr_text, old.window_title, old.url, old.transcript);
        INSERT INTO events_fts(rowid, id, ocr_text, window_title, url, transcript)
        VALUES (new.rowid, new.id, new.ocr_text, new.window_title, new.url, new.transcript); END;
      INSERT INTO events (id, timestamp_start, timestamp_end, ocr_text) VALUES ('legacy', 1, 1, 'legacy capture');
    `);
    old.close();

    const engine = new MemoryEngine(dbPath);
    assert.equal(engine.stats().schema_version, 3);
    assert.equal(engine.searchMemory("legacy").length, 1);
    const cols = (
      engine.db.prepare(`PRAGMA table_info(open_tasks)`).all() as Array<{ name: string }>
    ).map((c) => c.name);
    assert.ok(cols.includes("counterparty"));
    assert.ok(cols.includes("suggested_reply"));
    engine.close();
    new MemoryEngine(dbPath).close(); // reopening is a no-op
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("status and demo data", () => {
  it("reports what the menu-bar app has switched off", () => {
    const { engine, dir } = tempEngine();
    assert.equal(engine.mcpEnabled(), true);
    assert.equal(engine.stats().capture_paused, null);
    setSetting(engine.db, "mcp_enabled", "0");
    setSetting(engine.db, "capture_paused", "1");
    assert.equal(engine.mcpEnabled(), false);
    assert.equal(engine.stats().capture_paused, true);
    assert.match(engine.stats().timezone, /^Asia\/(Kolkata|Calcutta)$/);
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("seeds a believable history and removes it without touching real rows", () => {
    const { engine, dir } = tempEngine();
    engine.insertEvents([ev({ id: "real", ago: 60, ocr_text: "my real capture" } as never)]);
    const n = engine.seedDemo();
    assert.ok(n > 500);
    assert.equal(engine.seedDemo(), n, "seeding twice does not duplicate");
    assert.equal(engine.stats().event_count, n + 1);

    assert.ok(engine.searchMemory("bm25 negative scores").length > 0);
    engine.detectOpenTasks();
    const kinds = new Set(engine.listOpenTasks().map((t) => t.kind));
    assert.deepEqual([...kinds].sort(), ["commitment", "meeting", "unanswered"]);
    const summaries = engine.ensureDaySummaries(3);
    assert.equal(summaries.length, 3);
    assert.match(summaries[1]!.summary_text, /Cursor/);

    assert.equal(engine.clearDemo(), n);
    assert.equal(engine.stats().event_count, 1);
    assert.equal(engine.searchMemory("real capture").length, 1);
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("embeddings", () => {
  it("round-trips vectors and compares them", () => {
    const v = [0.25, -1.5, 3];
    assert.deepEqual([...bufferToFloat32(float32ToBuffer(v))], v);
    assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
    assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
    assert.equal(cosineSimilarity([1, 0], [1, 0, 0]), 0, "different models never compare");
  });

  it("falls back to keyword search when Ollama is not there", async () => {
    const { engine, dir } = tempEngine();
    engine.insertEvents([ev({ ago: 60, ocr_text: "keyword only fallback works fine here" })]);
    const prev = process.env.SUTRA_OLLAMA_URL;
    process.env.SUTRA_OLLAMA_URL = "http://127.0.0.1:9";
    try {
      const result = await engine.searchMemoryHybrid("fallback");
      assert.equal(result.mode, "keyword");
      assert.equal(result.hits.length, 1);
      assert.equal(await engine.embedMissing(5), 0);
      assert.deepEqual(engine.embeddingStatus(), {
        provider: "ollama",
        model: "nomic-embed-text",
        embedded: 0,
        pending: 1,
      });
    } finally {
      if (prev === undefined) delete process.env.SUTRA_OLLAMA_URL;
      else process.env.SUTRA_OLLAMA_URL = prev;
    }
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fuses keyword and semantic results against a fake Ollama", async () => {
    const http = await import("node:http");
    // Deterministic 3-d "embeddings": one axis per topic.
    const vec = (text: string) => {
      const t = text.toLowerCase();
      return [/(cat|kitten|feline)/.test(t) ? 1 : 0, /(tax|invoice)/.test(t) ? 1 : 0, 0.01];
    };
    const seen: string[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/version") return res.end(JSON.stringify({ version: "test" }));
        if (req.url !== "/api/embed") return res.writeHead(404).end();
        const { input } = JSON.parse(body) as { input: string };
        seen.push(input);
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ embeddings: [vec(input)] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const prev = process.env.SUTRA_OLLAMA_URL;
    process.env.SUTRA_OLLAMA_URL = `http://127.0.0.1:${port}/`;

    const { engine, dir } = tempEngine();
    try {
      engine.insertEvents([
        ev({ id: "kitten", ago: 300, window_title: "Pets", ocr_text: "A small kitten sleeping on the sofa all day" }),
        ev({ id: "taxes", ago: 200, window_title: "Finance", ocr_text: "Quarterly tax filing deadline and invoice list" }),
      ]);
      assert.equal(await engine.ollamaAvailable(), true);
      assert.equal(await engine.embedMissing(), 2);
      assert.equal(engine.embeddingStatus().pending, 0);
      assert.ok(seen.every((s) => s.startsWith("search_document: ")));

      // "feline" appears nowhere in the text: only the semantic side can find it.
      assert.equal(engine.searchMemory("feline").length, 0);
      const result = await engine.searchMemoryHybrid("feline");
      assert.equal(result.mode, "hybrid");
      assert.deepEqual(result.hits.map((h) => h.id), ["kitten"]);
      assert.ok(seen.at(-1)!.startsWith("search_query: "));
    } finally {
      if (prev === undefined) delete process.env.SUTRA_OLLAMA_URL;
      else process.env.SUTRA_OLLAMA_URL = prev;
      engine.close();
      fs.rmSync(dir, { recursive: true, force: true });
      await new Promise((r) => server.close(r));
    }
  });

  it("supports BYO OpenAI-compatible embeddings without mixing models", async () => {
    const http = await import("node:http");
    let authHeader: string | undefined;
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url !== "/v1/embeddings") return res.writeHead(404).end();
        authHeader = req.headers.authorization;
        const { input } = JSON.parse(body) as { input: string };
        const vec = [input.includes("ocean") ? 1 : 0, input.includes("mountain") ? 1 : 0, 0.05];
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ data: [{ embedding: vec }] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const { engine, dir } = tempEngine();
    try {
      const cfg = engine.providers();
      cfg.embedding = {
        provider: "openai",
        base_url: `http://127.0.0.1:${port}/v1`,
        model: "text-embedding-3-small",
        api_key: "sk-test-secret",
      };
      engine.saveProviders(cfg);
      engine.insertEvents([
        ev({ id: "sea", ago: 120, window_title: "Notes", ocr_text: "Deep ocean waves and coral reef research" }),
        ev({ id: "peak", ago: 60, window_title: "Notes", ocr_text: "High mountain trail map for the weekend" }),
      ]);
      assert.equal(await engine.embeddingAvailable(), true);
      assert.equal(await engine.embedMissing(10), 2);
      assert.equal(authHeader, "Bearer sk-test-secret");
      const out = await engine.searchMemoryHybrid("ocean");
      assert.equal(out.mode, "hybrid");
      assert.equal(out.hits[0]?.id, "sea");
    } finally {
      engine.close();
      fs.rmSync(dir, { recursive: true, force: true });
      await new Promise((r) => server.close(r));
    }
  });
});

describe("providers, LLM task extraction, and Brainy local memory", () => {
  it("persists providers.json with 0600 permissions and redacts API keys", () => {
    const { engine, dir } = tempEngine();
    try {
      const cfg = engine.providers();
      cfg.onboarding_completed = true;
      cfg.llm = { provider: "openai", model: "gpt-4o-mini", api_key: "sk-super-secret" };
      cfg.memory = {
        provider: "brainy-local",
        base_url: "http://127.0.0.1:8080",
        tenant_id: "sutra",
        subject_id: "siddhant",
        api_key: "sutra:secret",
      };
      const file = engine.saveProviders(cfg);
      const mode = fs.statSync(file).mode & 0o777;
      assert.equal(mode, 0o600);

      const loaded = engine.providers();
      assert.equal(loaded.onboarding_completed, true);
      assert.equal(loaded.llm.api_key, "sk-super-secret");
      assert.equal(loaded.memory.provider, "brainy-local");

      const pub = engine.publicProviders();
      assert.equal(pub.llm.has_api_key, true);
      assert.equal(pub.memory.has_api_key, true);
      assert.equal(JSON.stringify(pub).includes("sk-super-secret"), false);
      assert.equal(JSON.stringify(pub).includes("sutra:secret"), false);
    } finally {
      engine.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts structured tasks and auto-closes answered ones via LLM provider", async () => {
    const http = await import("node:http");
    let capturedPrompt = "";
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url !== "/api/chat") return res.writeHead(404).end();
        const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
        capturedPrompt = parsed.messages.find((m) => m.role === "user")?.content ?? "";
        const idMatch = capturedPrompt.match(/id=([a-f0-9]+)/);
        const existingId = idMatch?.[1];
        const responseJson = {
          tasks: [
            {
              title: "Send updated contract to Priya",
              kind: "commitment",
              owner: "me",
              counterparty: "Priya Nair",
              due_hint: "Thursday",
              context_snippet: "I will send the updated contract before Thursday.",
              suggested_reply: "Hi Priya, sending over the updated contract now.",
            },
            {
              title: "Waiting on Ravi for design assets",
              kind: "waiting",
              owner: "them",
              counterparty: "Ravi",
              due_hint: "Friday",
              context_snippet: "Ravi: I'll share the final SVG assets by Friday.",
              suggested_reply: null,
            },
          ],
          close_task_ids: existingId ? [existingId] : [],
        };
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ message: { content: JSON.stringify(responseJson) } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const { engine, dir } = tempEngine();
    try {
      const cfg = engine.providers();
      cfg.llm = {
        provider: "ollama",
        base_url: `http://127.0.0.1:${port}`,
        model: "qwen2.5:3b",
      };
      engine.saveProviders(cfg);

      // Seed an initial rule-detected task, then a later capture showing it resolved.
      engine.insertEvents([
        ev({
          id: "slack-1",
          ago: 600,
          app_id: "com.tinyspeck.slackmacgap",
          window_title: "#deals - Slack",
          ocr_text: "Priya: I will send the invoice draft soon.\nMe: I'll send the deck by Friday.",
        }),
      ]);
      engine.detectOpenTasks();
      const before = engine.listOpenTasks().filter((t) => t.kind !== "system");
      assert.ok(before.length >= 1);

      engine.insertEvents([
        ev({
          id: "slack-2",
          ago: 120,
          app_id: "com.tinyspeck.slackmacgap",
          window_title: "#deals - Slack",
          ocr_text: "Me: Just sent the deck! Also I will send the updated contract before Thursday.\nRavi: I'll share the final SVG assets by Friday.",
        }),
      ]);

      const sync = await engine.syncOpenTasksWithLLM();
      assert.equal(sync.ran, true);
      assert.equal(sync.created, 2);
      assert.equal(sync.closed, 1);

      const after = engine.listOpenTasks().filter((t) => t.kind !== "system");
      const mine = after.find((t) => t.title.includes("updated contract"));
      const theirs = after.find((t) => t.kind === "waiting");
      assert.ok(mine);
      assert.equal(mine.owner, "me");
      assert.equal(mine.counterparty, "Priya Nair");
      assert.equal(mine.due_hint, "Thursday");
      assert.match(mine.suggested_reply ?? "", /updated contract/);
      assert.equal(mine.extractor, "llm");
      assert.ok(theirs);
      assert.equal(theirs.owner, "them");
    } finally {
      engine.close();
      fs.rmSync(dir, { recursive: true, force: true });
      await new Promise((r) => server.close(r));
    }
  });

  it("connects to Brainy (local) for health, ingest, and search, and marks Brainy Cloud coming soon", async () => {
    const http = await import("node:http");
    const ingested: Array<Record<string, unknown>> = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/healthz") {
          res.writeHead(200, { "Content-Type": "text/plain" });
          return res.end("ok");
        }
        if (req.url === "/ingest" && req.method === "POST") {
          ingested.push(JSON.parse(body) as Record<string, unknown>);
          res.setHeader("Content-Type", "application/json");
          return res.end(JSON.stringify({ ok: true, id: `b-${ingested.length}` }));
        }
        if (req.url?.startsWith("/memories/search")) {
          res.setHeader("Content-Type", "application/json");
          return res.end(
            JSON.stringify({
              results: [
                {
                  id: "mem-42",
                  content: "Acme enterprise pricing agreed at $12k/yr",
                  score: 0.91,
                  observed_at: "2026-12-06T10:00:00Z",
                },
              ],
            })
          );
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const { engine, dir } = tempEngine();
    try {
      // 1. Brainy Cloud is marked coming soon cleanly
      const cloudCfg = engine.providers();
      cloudCfg.memory = { provider: "brainy-cloud" };
      engine.saveProviders(cloudCfg);
      const cloudHealth = await engine.testMemoryProvider();
      assert.equal(cloudHealth.coming_soon, true);
      assert.equal(cloudHealth.available, false);
      const cloudSync = await engine.syncMemoryProvider(10);
      assert.equal(cloudSync.coming_soon, true);

      // 2. Brainy (local) works end to end
      const localCfg = engine.providers();
      localCfg.memory = {
        provider: "brainy-local",
        base_url: `http://127.0.0.1:${port}`,
        tenant_id: "sutra",
        subject_id: "siddhant",
      };
      engine.saveProviders(localCfg);

      const health = await engine.testMemoryProvider();
      assert.equal(health.available, true);
      assert.equal(health.provider, "brainy-local");

      engine.insertEvents([
        ev({
          id: "ev-b1",
          ago: 300,
          app_id: "com.tinyspeck.slackmacgap",
          window_title: "#pricing - Slack",
          ocr_text: "Acme enterprise pricing agreed at $12k/yr after legal sign-off.",
        }),
      ]);
      const sync = await engine.syncMemoryProvider(10);
      assert.equal(sync.synced, 1);
      assert.equal(ingested.length, 1);
      assert.equal(ingested[0]?.tenant_id, "sutra");
      assert.equal(ingested[0]?.subject_id, "siddhant");
      assert.equal(ingested[0]?.idempotency_key, "sutra:ev-b1");

      // Second sync is idempotent via watermark
      const sync2 = await engine.syncMemoryProvider(10);
      assert.equal(sync2.synced, 0);

      const hits = await engine.searchExternalMemory("Acme pricing", 5);
      assert.equal(hits.length, 1);
      assert.equal(hits[0]?.provider, "brainy-local");
      assert.match(hits[0]?.content ?? "", /\$12k\/yr/);
    } finally {
      engine.close();
      fs.rmSync(dir, { recursive: true, force: true });
      await new Promise((r) => server.close(r));
    }
  });
});
