import type Database from "better-sqlite3";
import type { DaySummary } from "./types.js";

function dayKeyFromUnix(ts: number): string {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

function dayBounds(day: string): { start: number; end: number } {
  const start = Date.parse(`${day}T00:00:00.000Z`) / 1000;
  return { start, end: start + 86400 };
}

export function listDaySummaries(
  db: Database.Database,
  limit = 30
): DaySummary[] {
  const rows = db
    .prepare(
      `
      SELECT * FROM day_summaries
      ORDER BY day DESC
      LIMIT ?
    `
    )
    .all(limit) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    day: String(row.day),
    summary_text: String(row.summary_text),
    event_count: Number(row.event_count),
    apps: (() => {
      try {
        const parsed = JSON.parse(String(row.apps_json || "[]"));
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    })(),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  }));
}

export function getDaySummary(
  db: Database.Database,
  day: string
): DaySummary | null {
  return listDaySummaries(db, 1000).find((s) => s.day === day) ?? null;
}

export function buildDaySummary(
  db: Database.Database,
  day?: string
): DaySummary {
  const target = day ?? dayKeyFromUnix(Date.now() / 1000 - 3600);
  const { start, end } = dayBounds(target);

  const stats = db
    .prepare(
      `
      SELECT
        COUNT(*) AS event_count,
        COUNT(DISTINCT app_id) AS app_count
      FROM events
      WHERE timestamp_start >= ? AND timestamp_start < ?
    `
    )
    .get(start, end) as { event_count: number; app_count: number };

  const apps = db
    .prepare(
      `
      SELECT app_id, COUNT(*) AS cnt
      FROM events
      WHERE timestamp_start >= ? AND timestamp_start < ?
        AND app_id IS NOT NULL
      GROUP BY app_id
      ORDER BY cnt DESC
      LIMIT 12
    `
    )
    .all(start, end) as Array<{ app_id: string; cnt: number }>;

  const titles = db
    .prepare(
      `
      SELECT window_title, COUNT(*) AS cnt
      FROM events
      WHERE timestamp_start >= ? AND timestamp_start < ?
        AND window_title IS NOT NULL AND length(window_title) > 2
      GROUP BY window_title
      ORDER BY cnt DESC
      LIMIT 8
    `
    )
    .all(start, end) as Array<{ window_title: string; cnt: number }>;

  const appNames = apps.map((a) => a.app_id);
  const topApps = apps
    .map((a) => `${a.app_id.split(".").pop()} (${a.cnt})`)
    .join(", ");
  const topTitles = titles.map((t) => t.window_title).join("; ");

  const summaryText =
    stats.event_count === 0
      ? `No captured activity on ${target}.`
      : [
          `${target}: ${stats.event_count} memory events across ${stats.app_count} apps.`,
          topApps ? `Top apps: ${topApps}.` : "",
          topTitles ? `Notable windows: ${topTitles}.` : "",
        ]
          .filter(Boolean)
          .join(" ");

  const now = Date.now() / 1000;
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
  ).run(target, summaryText, stats.event_count, JSON.stringify(appNames), now, now);

  return {
    day: target,
    summary_text: summaryText,
    event_count: stats.event_count,
    apps: appNames,
    created_at: now,
    updated_at: now,
  };
}

export function ensureRecentDaySummaries(
  db: Database.Database,
  daysBack = 7
): DaySummary[] {
  const out: DaySummary[] = [];
  const now = Date.now();
  for (let i = 0; i < daysBack; i++) {
    const day = new Date(now - i * 86400000).toISOString().slice(0, 10);
    out.push(buildDaySummary(db, day));
  }
  return out;
}
