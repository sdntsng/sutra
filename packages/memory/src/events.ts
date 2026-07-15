import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { MemoryEvent } from "./types.js";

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
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO events (
      id, timestamp_start, timestamp_end, source, app_id, window_title, url,
      file_path, ocr_text, transcript, tags, screenshot_path, perceptual_hash
    ) VALUES (
      @id, @timestamp_start, @timestamp_end, @source, @app_id, @window_title, @url,
      @file_path, @ocr_text, @transcript, @tags, @screenshot_path, @perceptual_hash
    )
  `);

  const run = db.transaction((batch: MemoryEvent[]) => {
    let n = 0;
    for (const event of batch) {
      stmt.run({
        id: event.id || randomUUID(),
        timestamp_start: event.timestamp_start,
        timestamp_end: event.timestamp_end,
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
        AND timestamp_start > unixepoch('now') - ?
      LIMIT 1
    `
    )
    .get(perceptualHash, withinSeconds);
  return Boolean(row);
}

export function applyRetention(
  db: Database.Database,
  retentionDays: number
): { deletedEvents: number } {
  if (retentionDays <= 0) return { deletedEvents: 0 };
  const cutoff = Date.now() / 1000 - retentionDays * 86400;
  const info = db
    .prepare(`DELETE FROM events WHERE timestamp_start < ?`)
    .run(cutoff);
  return { deletedEvents: info.changes };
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
