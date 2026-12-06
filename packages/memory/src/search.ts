import type Database from "better-sqlite3";
import { appName } from "./apps.js";
import { formatLocal, localDayKey, utcOffsetSeconds } from "./time.js";
import type { MemoryHit, SearchFilters, TimelineBucket } from "./types.js";

/** Words that carry no signal in "what did I see about X" style questions. */
const STOPWORDS = new Set(
  (
    "a an and are as at be been but by can did do does for from had has have " +
    "how i if in into is it its me my of on or our so that the their them then " +
    "there these they this to was we were what when where which who why will " +
    "with would you your about saw seen see looked looking find show tell " +
    "something anything stuff thing things"
  ).split(" ")
);

/** Captures of one window closer together than this collapse into one hit. */
const COLLAPSE_SECONDS = 1800;

function tokenize(query: string): string[] {
  const raw = query
    .toLowerCase()
    .replace(/["'`^*:(){}\[\]]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);
  const meaningful = raw.filter((t) => !STOPWORDS.has(t));
  // "the who" should still search for something.
  return [...new Set(meaningful.length > 0 ? meaningful : raw)];
}

function ftsQuery(terms: string[], joiner: "AND" | "OR"): string {
  return terms.map((t) => `"${t}"*`).join(` ${joiner} `);
}

export function jumpLink(id: string): string {
  return `sutra://event/${id}`;
}

export function excerptFrom(text: string | null | undefined, max = 280): string {
  if (!text) return "";
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max)}…`;
}

export function filterClauses(
  filters: SearchFilters | undefined,
  alias: string
): { where: string[]; params: unknown[] } {
  const p = alias ? `${alias}.` : "";
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters?.time_range?.start != null) {
    where.push(`${p}timestamp_start >= ?`);
    params.push(filters.time_range.start);
  }
  if (filters?.time_range?.end != null) {
    where.push(`${p}timestamp_start < ?`);
    params.push(filters.time_range.end);
  }
  if (filters?.source) {
    where.push(`${p}source = ?`);
    params.push(filters.source);
  }
  if (filters?.app) {
    where.push(`${p}app_id LIKE ? ESCAPE '\\'`);
    params.push(`%${filters.app.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  }
  return { where, params };
}

interface RankedRow {
  id: string;
  timestamp_start: number;
  source: string;
  app_id: string | null;
  window_title: string | null;
  url: string | null;
  snip: string | null;
  rank: number;
}

function runFts(
  db: Database.Database,
  match: string,
  filters: SearchFilters | undefined,
  limit: number
): RankedRow[] {
  const { where, params } = filterClauses(filters, "e");
  // bm25 weights follow the FTS column order: id, ocr_text, window_title, url,
  // transcript. A hit in the window title says more than one buried in OCR.
  return db
    .prepare(
      `
      SELECT
        e.id, e.timestamp_start, e.source, e.app_id, e.window_title, e.url,
        snippet(events_fts, -1, '', '', ' … ', 48) AS snip,
        bm25(events_fts, 0.0, 1.0, 10.0, 5.0, 1.0) AS rank
      FROM events_fts
      JOIN events e ON e.rowid = events_fts.rowid
      WHERE ${["events_fts MATCH ?", ...where].join(" AND ")}
      ORDER BY rank
      LIMIT ?
    `
    )
    .all(match, ...params, limit) as RankedRow[];
}

export function searchKeyword(
  db: Database.Database,
  query: string,
  filters?: SearchFilters,
  limit = 20
): MemoryHit[] {
  const terms = tokenize(query);
  if (terms.length === 0) return [];
  const want = Math.max(1, Math.min(limit, 100));
  // Over-fetch: a screen that stays up for a minute is captured many times.
  const fetch = want * 6;

  let rows = runFts(db, ftsQuery(terms, "AND"), filters, fetch);
  if (rows.length < want && terms.length > 1) {
    // Natural-language questions rarely match every word. Fall back to "any
    // term"; bm25 still puts screens matching more terms first.
    const seen = new Set(rows.map((r) => r.id));
    for (const row of runFts(db, ftsQuery(terms, "OR"), filters, fetch)) {
      if (!seen.has(row.id)) rows.push(row);
    }
  }

  const hits = rows.map((row): MemoryHit => {
    const ts = Number(row.timestamp_start);
    // bm25() is negative and more negative is better; map to 0..1 ascending.
    const strength = Math.abs(Number(row.rank ?? 0));
    return {
      id: String(row.id),
      excerpt: excerptFrom(row.snip ?? row.window_title ?? ""),
      timestamp: ts,
      time_local: formatLocal(ts),
      source: String(row.source),
      app_id: row.app_id ?? null,
      app_name: appName(row.app_id),
      window_title: row.window_title ?? null,
      url: row.url ?? null,
      relevance_score: Number((strength / (1 + strength)).toFixed(4)),
      similar_count: 0,
      jump_link: jumpLink(String(row.id)),
    };
  });
  return collapseHits(hits, want);
}

/**
 * A window that stays up is captured again and again. Keep the best-ranked
 * capture per window per sitting and count the rest, so one screen cannot
 * fill the whole result list. Expects `hits` best-first.
 */
export function collapseHits(hits: MemoryHit[], want: number): MemoryHit[] {
  const kept: MemoryHit[] = [];
  const byWindow = new Map<string, MemoryHit[]>();
  for (const hit of hits) {
    const key = `${hit.app_id ?? ""}|${hit.window_title ?? ""}`;
    const group = byWindow.get(key) ?? [];
    const near = group.find((g) => Math.abs(g.timestamp - hit.timestamp) < COLLAPSE_SECONDS);
    if (near) {
      near.similar_count += 1;
      continue;
    }
    if (kept.length >= want) continue;
    group.push(hit);
    byWindow.set(key, group);
    kept.push(hit);
  }
  return kept;
}

/** Longest gap we still count as "kept looking at the same thing". */
const DWELL_CAP_SECONDS = 60;
/** Credit for the final capture in a range, which has no successor. */
const TAIL_SECONDS = 5;

export function getTimeline(
  db: Database.Database,
  start: number,
  end: number,
  granularity: "day" | "hour" = "hour",
  filters?: SearchFilters
): TimelineBucket[] {
  const size = granularity === "day" ? 86400 : 3600;
  // Buckets are aligned to local midnight / local hour, not UTC.
  const off = utcOffsetSeconds(start);
  const { where, params } = filterClauses(
    { source: filters?.source, app: filters?.app },
    ""
  );

  const rows = db
    .prepare(
      `
      WITH seq AS (
        SELECT
          timestamp_start AS ts,
          MAX(timestamp_end - timestamp_start, 0) AS held,
          app_id,
          window_title,
          LEAD(timestamp_start) OVER (ORDER BY timestamp_start) AS next_ts
        FROM events
        WHERE ${["timestamp_start >= ?", "timestamp_start < ?", ...where].join(" AND ")}
      )
      SELECT
        CAST((ts + @off) / @size AS INTEGER) * @size - @off AS bucket_start,
        app_id,
        window_title,
        COUNT(*) AS cnt,
        SUM(MIN(COALESCE(next_ts - ts, held + @tail), held + @cap)) AS secs
      FROM seq
      GROUP BY bucket_start, app_id, window_title
      ORDER BY bucket_start ASC, secs DESC
    `
    )
    .all(start, end, ...params, {
      off,
      size,
      tail: TAIL_SECONDS,
      cap: DWELL_CAP_SECONDS,
    }) as Array<{
    bucket_start: number;
    app_id: string | null;
    window_title: string | null;
    cnt: number;
    secs: number;
  }>;

  const maxTitles = granularity === "day" ? 8 : 5;
  const buckets = new Map<number, TimelineBucket & { _secs: Map<string, number> }>();
  for (const row of rows) {
    const bStart = Number(row.bucket_start);
    let bucket = buckets.get(bStart);
    if (!bucket) {
      bucket = {
        start: bStart,
        end: bStart + size,
        label: granularity === "day" ? localDayKey(bStart + 1) : formatLocal(bStart),
        apps: [],
        event_count: 0,
        active_minutes: 0,
        sample_titles: [],
        _secs: new Map(),
      };
      buckets.set(bStart, bucket);
    }
    bucket.event_count += Number(row.cnt);
    const appId = row.app_id || "unknown";
    bucket._secs.set(appId, (bucket._secs.get(appId) ?? 0) + Number(row.secs));
    const existing = bucket.apps.find((a) => a.app_id === appId);
    if (existing) existing.count += Number(row.cnt);
    else {
      bucket.apps.push({
        app_id: appId,
        name: appName(row.app_id),
        count: Number(row.cnt),
        minutes: 0,
      });
    }
    // Rows arrive longest-on-screen first, so these are the titles that mattered.
    if (
      row.window_title &&
      bucket.sample_titles.length < maxTitles &&
      !bucket.sample_titles.includes(row.window_title)
    ) {
      bucket.sample_titles.push(row.window_title);
    }
  }

  return [...buckets.values()]
    .sort((a, b) => a.start - b.start)
    .map(({ _secs, ...bucket }) => {
      let total = 0;
      for (const app of bucket.apps) {
        const secs = _secs.get(app.app_id) ?? 0;
        total += secs;
        app.minutes = Math.round((secs / 60) * 10) / 10;
      }
      bucket.apps.sort((a, b) => b.minutes - a.minutes || b.count - a.count);
      bucket.active_minutes = Math.round((total / 60) * 10) / 10;
      return bucket;
    });
}
