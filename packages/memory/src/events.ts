import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { getSetting } from "./schema.js";
import { formatLocal, timezoneName } from "./time.js";
import type { MemoryEvent, MemoryStats } from "./types.js";

function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function rowToEvent(row: Record<string, unknown>): MemoryEvent {
  return {
    id: String(row.id),
    timestamp_start: Number(row.timestamp_start),
    timestamp_end: Number(row.timestamp_end),
    source: String(row.source ?? "screen"),
    app_id: (row.app_id as string | null) ?? null,
    window_title: (row.window_title as string | null) ?? null,
    url: (row.url as string | null) ?? null,
    file_path: (row.file_path as string | null) ?? null,
    ocr_text: (row.ocr_text as string | null) ?? null,
    transcript: (row.transcript as string | null) ?? null,
    tags: parseTags(row.tags),
    screenshot_path: (row.screenshot_path as string | null) ?? null,
    perceptual_hash: (row.perceptual_hash as string | null) ?? null,
  };
}

export function insertEvents(db: Database.Database, events: MemoryEvent[]): number {
  // Upsert, not INSERT OR REPLACE: REPLACE deletes the old row without firing
  // the delete trigger, which leaves stale entries in the FTS index.
  const stmt = db.prepare(`
    INSERT INTO events (
      id, timestamp_start, timestamp_end, source, app_id, window_title, url,
      file_path, ocr_text, transcript, tags, screenshot_path, perceptual_hash
    ) VALUES (
      @id, @timestamp_start, @timestamp_end, @source, @app_id, @window_title, @url,
      @file_path, @ocr_text, @transcript, @tags, @screenshot_path, @perceptual_hash
    )
    ON CONFLICT(id) DO UPDATE SET
      timestamp_start = excluded.timestamp_start,
      timestamp_end = excluded.timestamp_end,
      source = excluded.source,
      app_id = excluded.app_id,
      window_title = excluded.window_title,
      url = excluded.url,
      file_path = excluded.file_path,
      ocr_text = excluded.ocr_text,
      transcript = excluded.transcript,
      tags = excluded.tags,
      screenshot_path = excluded.screenshot_path,
      perceptual_hash = excluded.perceptual_hash
  `);

  const run = db.transaction((batch: MemoryEvent[]) => {
    let n = 0;
    for (const event of batch) {
      stmt.run({
        id: event.id || randomUUID(),
        timestamp_start: event.timestamp_start,
        timestamp_end: Math.max(event.timestamp_end, event.timestamp_start),
        source: event.source || "screen",
        app_id: event.app_id ?? null,
        window_title: event.window_title ?? null,
        url: event.url ?? null,
        file_path: event.file_path ?? null,
        ocr_text: event.ocr_text ?? null,
        transcript: event.transcript ?? null,
        tags: JSON.stringify(event.tags ?? []),
        screenshot_path: event.screenshot_path ?? null,
        perceptual_hash: event.perceptual_hash ?? null,
      });
      n += 1;
    }
    return n;
  });

  return run(events);
}

export function recentDuplicateHash(
  db: Database.Database,
  perceptualHash: string,
  withinSeconds = 30
): boolean {
  const row = db
    .prepare(
      `
      SELECT 1 AS hit FROM events
      WHERE perceptual_hash = ?
        AND timestamp_start > ?
      LIMIT 1
    `
    )
    .get(perceptualHash, Date.now() / 1000 - withinSeconds);
  return Boolean(row);
}

export function getEventById(
  db: Database.Database,
  id: string
): MemoryEvent | null {
  const row = db.prepare(`SELECT * FROM events WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToEvent(row) : null;
}

/** Only ever unlink files that live inside our own screenshots folder. */
function unlinkScreenshots(paths: string[], screenshotsDir: string): number {
  const root = path.resolve(screenshotsDir) + path.sep;
  let removed = 0;
  for (const p of paths) {
    if (!path.resolve(p).startsWith(root)) continue;
    try {
      fs.unlinkSync(p);
      removed += 1;
    } catch {
      // already gone
    }
  }
  return removed;
}

/**
 * Delete events older than `retentionDays`, together with their screenshots
 * and embeddings. `screenshotRetentionDays` (when smaller) drops just the
 * image files earlier and keeps the searchable text.
 */
export function applyRetention(
  db: Database.Database,
  retentionDays: number,
  opts: { screenshotsDir: string; screenshotRetentionDays?: number }
): { deletedEvents: number; deletedScreenshots: number } {
  const now = Date.now() / 1000;
  let deletedEvents = 0;
  let deletedScreenshots = 0;

  const paths = (rows: unknown[]) =>
    (rows as Array<{ screenshot_path: string }>).map((r) => r.screenshot_path);

  if (retentionDays > 0) {
    const cutoff = now - retentionDays * 86400;
    const doomed = db
      .prepare(
        `SELECT screenshot_path FROM events
         WHERE timestamp_start < ? AND screenshot_path IS NOT NULL`
      )
      .all(cutoff);
    db.transaction(() => {
      db.prepare(
        `DELETE FROM embeddings WHERE event_id IN
           (SELECT id FROM events WHERE timestamp_start < ?)`
      ).run(cutoff);
      deletedEvents = db
        .prepare(`DELETE FROM events WHERE timestamp_start < ?`)
        .run(cutoff).changes;
    })();
    deletedScreenshots += unlinkScreenshots(paths(doomed), opts.screenshotsDir);
  }

  const shotDays = opts.screenshotRetentionDays ?? 0;
  if (shotDays > 0 && (retentionDays <= 0 || shotDays < retentionDays)) {
    const cutoff = now - shotDays * 86400;
    const old = db
      .prepare(
        `SELECT screenshot_path FROM events
         WHERE timestamp_start < ? AND screenshot_path IS NOT NULL`
      )
      .all(cutoff);
    db.prepare(
      `UPDATE events SET screenshot_path = NULL
       WHERE timestamp_start < ? AND screenshot_path IS NOT NULL`
    ).run(cutoff);
    deletedScreenshots += unlinkScreenshots(paths(old), opts.screenshotsDir);
  }

  return { deletedEvents, deletedScreenshots };
}

export function getStats(
  db: Database.Database,
  dirs: { dataDir: string; dbPath: string }
): MemoryStats {
  const now = Date.now() / 1000;
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS n, MIN(timestamp_start) AS first_ts,
              MAX(timestamp_end) AS last_ts,
              COUNT(screenshot_path) AS shots
       FROM events`
    )
    .get() as { n: number; first_ts: number | null; last_ts: number | null; shots: number };
  const last24 = db
    .prepare(`SELECT COUNT(*) AS n FROM events WHERE timestamp_start >= ?`)
    .get(now - 86400) as { n: number };
  const topApps = db
    .prepare(
      `SELECT app_id, COUNT(*) AS count FROM events
       WHERE timestamp_start >= ? AND app_id IS NOT NULL
       GROUP BY app_id ORDER BY count DESC LIMIT 8`
    )
    .all(now - 86400) as { app_id: string; count: number }[];
  const embeddings = db.prepare(`SELECT COUNT(*) AS n FROM embeddings`).get() as {
    n: number;
  };
  const tasks = db
    .prepare(`SELECT COUNT(*) AS n FROM open_tasks WHERE status = 'open'`)
    .get() as { n: number };

  let dbSize = 0;
  for (const suffix of ["", "-wal"]) {
    try {
      dbSize += fs.statSync(dirs.dbPath + suffix).size;
    } catch {
      // in-memory or not yet written
    }
  }

  const paused = getSetting(db, "capture_paused");
  return {
    data_dir: dirs.dataDir,
    db_path: dirs.dbPath,
    db_size_bytes: dbSize,
    schema_version: Number(db.pragma("user_version", { simple: true }) ?? 0),
    event_count: totals.n,
    events_last_24h: last24.n,
    first_event_local: totals.first_ts == null ? null : formatLocal(totals.first_ts),
    last_event_local: totals.last_ts == null ? null : formatLocal(totals.last_ts),
    seconds_since_last_event:
      totals.last_ts == null ? null : Math.max(0, Math.round(now - totals.last_ts)),
    screenshot_count: totals.shots,
    embedding_count: embeddings.n,
    open_task_count: tasks.n,
    top_apps_last_24h: topApps,
    capture_paused: paused == null ? null : paused === "1",
    mcp_enabled: getSetting(db, "mcp_enabled") !== "0",
    timezone: timezoneName(),
  };
}
