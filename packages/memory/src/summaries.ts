import type Database from "better-sqlite3";
import { getTimeline } from "./search.js";
import { formatDuration, formatLocal, localDayBounds, localDayKey } from "./time.js";
import type { DaySummary } from "./types.js";

function parseApps(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw || "[]"));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function mapSummary(row: Record<string, unknown>): DaySummary {
  return {
    day: String(row.day),
    summary_text: String(row.summary_text),
    event_count: Number(row.event_count),
    apps: parseApps(row.apps_json),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

export function listDaySummaries(db: Database.Database, limit = 30): DaySummary[] {
  const rows = db
    .prepare(`SELECT * FROM day_summaries ORDER BY day DESC LIMIT ?`)
    .all(Math.max(1, limit)) as Array<Record<string, unknown>>;
  return rows.map(mapSummary);
}

export function getDaySummary(db: Database.Database, day: string): DaySummary | null {
  const row = db.prepare(`SELECT * FROM day_summaries WHERE day = ?`).get(day) as
    | Record<string, unknown>
    | undefined;
  return row ? mapSummary(row) : null;
}

/** Build (or rebuild) the summary for one local calendar day. Defaults to today. */
export function buildDaySummary(db: Database.Database, day?: string): DaySummary {
  const target = day ?? localDayKey(Date.now() / 1000);
  const { start, end } = localDayBounds(target);
  const bucket = getTimeline(db, start, end, "day")[0];
  const now = Date.now() / 1000;

  let summaryText = `No captured activity on ${target}.`;
  let apps: string[] = [];
  let eventCount = 0;

  if (bucket && bucket.event_count > 0) {
    const span = db
      .prepare(
        `SELECT MIN(timestamp_start) AS first_ts, MAX(timestamp_end) AS last_ts
         FROM events WHERE timestamp_start >= ? AND timestamp_start < ?`
      )
      .get(start, end) as { first_ts: number; last_ts: number };
    eventCount = bucket.event_count;
    apps = bucket.apps.filter((a) => a.app_id !== "unknown").map((a) => a.app_id);
    const topApps = bucket.apps
      .slice(0, 8)
      .map((a) => `${a.name} (${formatDuration(a.minutes * 60)})`)
      .join(", ");
    summaryText = [
      `${target}: about ${formatDuration(bucket.active_minutes * 60)} of screen activity ` +
        `between ${formatLocal(span.first_ts).slice(11)} and ${formatLocal(span.last_ts).slice(11)} ` +
        `(${eventCount} captures, ${bucket.apps.length} apps).`,
      topApps ? `Most time in: ${topApps}.` : "",
      bucket.sample_titles.length
        ? `Main windows: ${bucket.sample_titles.join("; ")}.`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
  }

  db.prepare(
    `
    INSERT INTO day_summaries (day, summary_text, event_count, apps_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET
      summary_text = excluded.summary_text,
      event_count = excluded.event_count,
      apps_json = excluded.apps_json,
      updated_at = excluded.updated_at
  `
  ).run(target, summaryText, eventCount, JSON.stringify(apps), now, now);

  return getDaySummary(db, target)!;
}

/**
 * Make sure the last `daysBack` local days have summaries. Past days are only
 * rebuilt when their event count changed (e.g. retention ran).
 */
export function ensureRecentDaySummaries(db: Database.Database, daysBack = 7): DaySummary[] {
  const out: DaySummary[] = [];
  const today = localDayKey(Date.now() / 1000);
  let cursor = localDayBounds(today).start;
  for (let i = 0; i < daysBack; i++) {
    const day = localDayKey(cursor + 1);
    const existing = getDaySummary(db, day);
    const { start, end } = localDayBounds(day);
    const count = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM events WHERE timestamp_start >= ? AND timestamp_start < ?`
        )
        .get(start, end) as { n: number }
    ).n;
    out.push(
      day !== today && existing && existing.event_count === count
        ? existing
        : buildDaySummary(db, day)
    );
    cursor = localDayBounds(localDayKey(cursor - 3600)).start;
  }
  return out;
}
