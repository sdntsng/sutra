import type Database from "better-sqlite3";
import type { MemoryHit, SearchFilters, TimelineBucket } from "./types.js";

function escapeFts(query: string): string {
  return query
    .trim()
    .replace(/["']/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `"${t}"*`)
    .join(" ");
}

function excerptFrom(text: string | null | undefined, max = 240): string {
  if (!text) return "";
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max)}…`;
}

function jumpLink(id: string, ts: number): string {
  return `sutrana://event/${id}?t=${Math.floor(ts)}`;
}

export function searchKeyword(
  db: Database.Database,
  query: string,
  filters?: SearchFilters,
  limit = 20
): MemoryHit[] {
  const fts = escapeFts(query);
  if (!fts) return [];

  const where = ["events_fts MATCH ?"];
  const params: unknown[] = [fts];

  if (filters?.time_range?.start != null) {
    where.push("e.timestamp_start >= ?");
    params.push(filters.time_range.start);
  }
  if (filters?.time_range?.end != null) {
    where.push("e.timestamp_start <= ?");
    params.push(filters.time_range.end);
  }
  if (filters?.source) {
    where.push("e.source = ?");
    params.push(filters.source);
  }
  if (filters?.app) {
    where.push("e.app_id LIKE ?");
    params.push(`%${filters.app}%`);
  }

  params.push(Math.max(1, Math.min(limit, 100)));

  const rows = db
    .prepare(
      `
      SELECT
        e.id,
        e.timestamp_start,
        e.source,
        e.app_id,
        e.window_title,
        e.url,
        e.ocr_text,
        e.transcript,
        bm25(events_fts) AS rank
      FROM events_fts
      JOIN events e ON e.rowid = events_fts.rowid
      WHERE ${where.join(" AND ")}
      ORDER BY rank
      LIMIT ?
    `
    )
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map((row) => {
    const ts = Number(row.timestamp_start);
    const text =
      (row.ocr_text as string) ||
      (row.transcript as string) ||
      (row.window_title as string) ||
      "";
    const rank = Number(row.rank ?? 0);
    return {
      id: String(row.id),
      excerpt: excerptFrom(text),
      timestamp: ts,
      source: String(row.source),
      app_id: (row.app_id as string | null) ?? null,
      window_title: (row.window_title as string | null) ?? null,
      url: (row.url as string | null) ?? null,
      relevance_score: 1 / (1 + Math.abs(rank)),
      jump_link: jumpLink(String(row.id), ts),
    };
  });
}

export function getTimeline(
  db: Database.Database,
  start: number,
  end: number,
  granularity: "day" | "hour" = "hour",
  filters?: SearchFilters
): TimelineBucket[] {
  const bucketSeconds = granularity === "day" ? 86400 : 3600;
  const where = ["timestamp_start >= ?", "timestamp_start <= ?"];
  const params: unknown[] = [start, end];

  if (filters?.source) {
    where.push("source = ?");
    params.push(filters.source);
  }
  if (filters?.app) {
    where.push("app_id LIKE ?");
    params.push(`%${filters.app}%`);
  }

  const rows = db
    .prepare(
      `
      SELECT
        CAST(timestamp_start / ? AS INTEGER) * ? AS bucket_start,
        app_id,
        window_title,
        COUNT(*) AS cnt
      FROM events
      WHERE ${where.join(" AND ")}
      GROUP BY bucket_start, app_id, window_title
      ORDER BY bucket_start ASC
    `
    )
    .all(bucketSeconds, bucketSeconds, ...params) as Array<{
    bucket_start: number;
    app_id: string | null;
    window_title: string | null;
    cnt: number;
  }>;

  const buckets = new Map<number, TimelineBucket>();
  for (const row of rows) {
    const bStart = Number(row.bucket_start);
    let bucket = buckets.get(bStart);
    if (!bucket) {
      const label =
        granularity === "day"
          ? new Date(bStart * 1000).toISOString().slice(0, 10)
          : new Date(bStart * 1000).toISOString().slice(0, 16).replace("T", " ");
      bucket = {
        start: bStart,
        end: bStart + bucketSeconds,
        label,
        apps: [],
        event_count: 0,
        sample_titles: [],
      };
      buckets.set(bStart, bucket);
    }
    bucket.event_count += Number(row.cnt);
    const appId = row.app_id || "unknown";
    const existing = bucket.apps.find((a) => a.app_id === appId);
    if (existing) existing.count += Number(row.cnt);
    else bucket.apps.push({ app_id: appId, count: Number(row.cnt) });
    if (row.window_title && bucket.sample_titles.length < 5) {
      if (!bucket.sample_titles.includes(row.window_title)) {
        bucket.sample_titles.push(row.window_title);
      }
    }
  }

  for (const bucket of buckets.values()) {
    bucket.apps.sort((a, b) => b.count - a.count);
  }

  return [...buckets.values()].sort((a, b) => a.start - b.start);
}
