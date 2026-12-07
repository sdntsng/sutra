import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getSetting, setSetting } from "./schema.js";
import { formatLocal, localDayKey } from "./time.js";
import type { OpenTask } from "./types.js";

/**
 * Open-loop detection. Heuristic by design (no LLM, nothing leaves the
 * machine) and tuned for precision over recall: a noisy inbox gets ignored.
 *
 * The Swift agent runs the same rules (MemoryStore.swift, detectOpenTasks).
 * Both sides share one scan watermark in `settings`, so each event is looked
 * at once, and derive task ids from the same normalised key, so a loop seen
 * by both still lands on one row. Change the rules on both sides together.
 */

const COMMITMENT_RE =
  /\b(?:i(?:'|’)?ll|i will|i can|let me|we(?:'|’)?ll|we will)\s+(?:send|share|get back|follow up|circle back|draft|review|check|look into|update|ping|email|call|intro|introduce|schedule|set up|forward)\b|\bi promise\b|\bi owe you\b/i;

const ASK_RE =
  /\b(?:can you|could you|would you|will you|let me know|any updates?|following up|follow-up on|gentle reminder|just checking in|circling back|waiting (?:on|for) you|when can (?:you|we)|are you able to)\b/i;

/** Native chat and mail apps (substring match on the lower-cased bundle id). */
const CHAT_APPS = [
  "slack",
  "com.apple.mail",
  "com.apple.mobilesms",
  "whatsapp",
  "discord",
  "com.microsoft.teams",
  "telegram",
  "signal",
  "com.microsoft.outlook",
  "superhuman",
  "sparkdesktop",
  "mimestream",
  "com.facebook.archon",
];

/** Web chat and mail (substring match on the lower-cased URL). */
const CHAT_HOSTS = [
  "mail.google.com",
  "outlook.live.com",
  "outlook.office.com",
  "outlook.office365.com",
  "app.slack.com",
  "web.whatsapp.com",
  "discord.com/channels",
  "teams.microsoft.com",
  "teams.live.com",
  "web.telegram.org",
  "linkedin.com/messaging",
  "x.com/messages",
  "twitter.com/messages",
  "messenger.com",
  "mail.proton.me",
  "app.hey.com",
  "app.intercom.com",
];

/** Places where people also promise things, but not inboxes. */
const COLLAB_HOSTS = ["github.com", "linear.app", "notion.so", "docs.google.com"];
const COLLAB_APPS = ["com.linear", "notion.id"];

const MEETING_APPS = [
  "us.zoom.xos",
  "com.apple.facetime",
  "com.cisco.webexmeetingsapp",
  "com.webex.meetingmanager",
];
const MEETING_HOSTS = ["meet.google.com/", "zoom.us/j/", "zoom.us/wc/", "whereby.com/"];
const MEETING_TITLE_RE = /\b(?:zoom meeting|google meet|meet -|huddle|webex meeting)\b/i;

const BROWSER_APPS = [
  "safari",
  "chrome",
  "thebrowser",
  "firefox",
  "edgemac",
  "brave",
  "vivaldi",
  "opera",
];
/** Fallback when the browser URL is unavailable (no Automation permission). */
const CHAT_TITLE_RE =
  /\b(?:gmail|inbox|slack|whatsapp|outlook|linkedin|messenger|telegram|discord|microsoft teams)\b/i;

const UNANSWERED_AFTER_SECONDS = 4 * 3600;
const MEETING_SETTLE_SECONDS = 3600;
const MEETING_MIN_SPAN_SECONDS = 300;
const EXPIRE_AFTER_SECONDS = 14 * 86400;
const MAX_COMMITMENTS_PER_EVENT = 3;
const WATERMARK_KEY = "tasks_scan_ts";

export type Context = "chat" | "collab" | "meeting" | null;

export function normalizeKey(text: string, max = 80): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

export function taskIdForKey(key: string): string {
  return createHash("sha1").update(key).digest("hex").slice(0, 16);
}

function clip(text: string, max: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max)}…`;
}

export function classifyContext(event: {
  source?: string | null;
  app_id?: string | null;
  url?: string | null;
  window_title?: string | null;
}): Context {
  const app = (event.app_id ?? "").toLowerCase();
  const url = (event.url ?? "").toLowerCase();
  const title = event.window_title ?? "";
  const has = (list: string[], hay: string) => hay !== "" && list.some((x) => hay.includes(x));

  if (has(MEETING_APPS, app) || has(MEETING_HOSTS, url) || MEETING_TITLE_RE.test(title)) {
    return "meeting";
  }
  if (event.source === "call") return "meeting";
  if (event.source === "chat" || has(CHAT_APPS, app) || has(CHAT_HOSTS, url)) return "chat";
  if (has(COLLAB_APPS, app) || has(COLLAB_HOSTS, url)) return "collab";
  if (url === "" && has(BROWSER_APPS, app) && CHAT_TITLE_RE.test(title)) return "chat";
  return null;
}

function mapTask(row: Record<string, unknown>, now: number): OpenTask {
  const created = Number(row.created_at);
  return {
    id: String(row.id),
    event_id: (row.event_id as string | null) ?? null,
    title: String(row.title),
    source: (row.source as string | null) ?? null,
    app_id: (row.app_id as string | null) ?? null,
    context_snippet: (row.context_snippet as string | null) ?? null,
    kind: String(row.kind),
    staleness_hours: Math.round(Math.max(0, (now - created) / 3600) * 10) / 10,
    status: String(row.status),
    snoozed_until: row.snoozed_until == null ? null : Number(row.snoozed_until),
    created_at: created,
    updated_at: Number(row.updated_at),
    first_seen_local: formatLocal(created),
    counterparty: (row.counterparty as string | null) ?? null,
    owner: (row.owner as string | null) ?? null,
    due_hint: (row.due_hint as string | null) ?? null,
    suggested_reply: (row.suggested_reply as string | null) ?? null,
    extractor: (row.extractor as string | null) ?? "rules",
  };
}

export function listOpenTasks(db: Database.Database, limit = 50): OpenTask[] {
  const now = Date.now() / 1000;

  db.transaction(() => {
    // Snoozes that have come due (this is also how "wait until the thread has
    // gone cold" and "wait until the meeting is over" resolve).
    db.prepare(
      `UPDATE open_tasks SET status = 'open'
       WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?`
    ).run(now);
    // A glance at the Zoom window is not a meeting.
    db.prepare(
      `UPDATE open_tasks SET status = 'expired'
       WHERE status = 'open' AND kind = 'meeting' AND updated_at - created_at < ?`
    ).run(MEETING_MIN_SPAN_SECONDS);
    db.prepare(
      `UPDATE open_tasks SET status = 'expired'
       WHERE status = 'open' AND kind != 'system' AND created_at < ?`
    ).run(now - EXPIRE_AFTER_SECONDS);
  })();

  const rows = db
    .prepare(
      `SELECT * FROM open_tasks
       WHERE status = 'open'
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(Math.max(1, Math.min(limit, 200))) as Array<Record<string, unknown>>;
  return rows.map((row) => mapTask(row, now));
}

export function dismissTask(db: Database.Database, id: string): boolean {
  return (
    db.prepare(`UPDATE open_tasks SET status = 'dismissed' WHERE id = ?`).run(id).changes > 0
  );
}

export function snoozeTask(db: Database.Database, id: string, hours = 24): boolean {
  const until = Date.now() / 1000 + hours * 3600;
  return (
    db
      .prepare(`UPDATE open_tasks SET status = 'snoozed', snoozed_until = ? WHERE id = ?`)
      .run(until, id).changes > 0
  );
}

export function reopenTask(db: Database.Database, id: string): boolean {
  return (
    db
      .prepare(`UPDATE open_tasks SET status = 'open', snoozed_until = NULL WHERE id = ?`)
      .run(id).changes > 0
  );
}

interface Candidate {
  kind: "commitment" | "unanswered" | "meeting";
  key: string;
  title: string;
  snippet: string;
  /** Hold the task back until this time (unix seconds), or null to show now. */
  holdUntil: number | null;
}

interface ScanEvent {
  id: string;
  timestamp_start: number;
  timestamp_end: number;
  source: string;
  app_id: string | null;
  window_title: string | null;
  ocr_text: string | null;
  transcript: string | null;
  url: string | null;
}

export function candidatesFor(event: ScanEvent): Candidate[] {
  const context = classifyContext(event);
  if (!context) return [];
  const title = (event.window_title ?? "").trim();
  const out: Candidate[] = [];

  if (context === "meeting") {
    const name = title || "Meeting";
    out.push({
      kind: "meeting",
      key: `meeting|${normalizeKey(name)}|${localDayKey(event.timestamp_start)}`,
      title: clip(`Meeting follow-up: ${name}`, 160),
      snippet: clip(`You were in “${name}”. Any notes or follow-ups to send?`, 200),
      holdUntil: Math.max(event.timestamp_end, event.timestamp_start) + MEETING_SETTLE_SECONDS,
    });
  }

  const lines = `${event.ocr_text ?? ""}\n${event.transcript ?? ""}`
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= 12 && l.length <= 400);

  let commitments = 0;
  let asked = false;
  for (const line of lines) {
    if (commitments < MAX_COMMITMENTS_PER_EVENT && COMMITMENT_RE.test(line)) {
      const norm = normalizeKey(line);
      if (norm.length >= 10) {
        commitments += 1;
        out.push({
          kind: "commitment",
          key: `commitment|${norm}`,
          title: clip(`Follow up: “${clip(line, 110)}”`, 160),
          snippet: clip(title ? `${title}: ${line}` : line, 200),
          holdUntil: null,
        });
      }
      continue;
    }
    if (!asked && context === "chat" && ASK_RE.test(line)) {
      const norm = normalizeKey(line);
      if (norm.length >= 10) {
        asked = true;
        out.push({
          kind: "unanswered",
          key: `unanswered|${normalizeKey(title, 60)}|${norm}`,
          title: clip(`Possible unanswered ask${title ? `: ${title}` : ""}`, 160),
          snippet: clip(line, 200),
          holdUntil: event.timestamp_start + UNANSWERED_AFTER_SECONDS,
        });
      }
    }
  }
  return out;
}

/**
 * Scan events captured since the last scan and upsert open loops.
 * Returns the number of new tasks created.
 */
export function detectOpenTasks(db: Database.Database, lookbackHours = 72): number {
  const now = Date.now() / 1000;
  const floor = now - lookbackHours * 3600;
  const watermark = Number(getSetting(db, WATERMARK_KEY) ?? 0);
  const since = Math.max(floor, Number.isFinite(watermark) ? watermark : 0);

  const events = db
    .prepare(
      `SELECT id, timestamp_start, timestamp_end, source, app_id, window_title,
              ocr_text, transcript, url
       FROM events
       WHERE timestamp_start > ?
       ORDER BY timestamp_start ASC`
    )
    .iterate(since) as IterableIterator<ScanEvent>;

  const insert = db.prepare(`
    INSERT INTO open_tasks (
      id, event_id, title, source, app_id, context_snippet, kind,
      staleness_hours, status, snoozed_until, created_at, updated_at
    ) VALUES (
      @id, @event_id, @title, @source, @app_id, @context_snippet, @kind,
      0, @status, @snoozed_until, @seen_start, @seen_end
    )
    ON CONFLICT(id) DO NOTHING
  `);
  // Seen again: remember when, and for meetings keep pushing the "it's over"
  // time out while the detector (not the user) is the one holding it back.
  const touch = db.prepare(`
    UPDATE open_tasks SET
      updated_at = MAX(updated_at, @seen_end),
      event_id = @event_id,
      snoozed_until = CASE
        WHEN kind = 'meeting' AND status = 'snoozed' AND snoozed_until IS NOT NULL
          THEN MAX(snoozed_until, @snoozed_until)
        ELSE snoozed_until
      END
    WHERE id = @id AND status IN ('open', 'snoozed')
  `);

  let created = 0;
  let latest = since;
  // Collect first: better-sqlite3 will not run writes while a read cursor is open.
  const pending: Array<{ event: ScanEvent; candidate: Candidate }> = [];
  for (const event of events) {
    latest = Math.max(latest, event.timestamp_start);
    for (const candidate of candidatesFor(event)) pending.push({ event, candidate });
  }

  db.transaction(() => {
    for (const { event, candidate } of pending) {
      const params = {
        id: taskIdForKey(candidate.key),
        event_id: event.id,
        title: candidate.title,
        source: event.source,
        app_id: event.app_id,
        context_snippet: candidate.snippet,
        kind: candidate.kind,
        status: candidate.holdUntil == null ? "open" : "snoozed",
        snoozed_until: candidate.holdUntil,
      };
      const seen_start = event.timestamp_start;
      const seen_end = Math.max(event.timestamp_end, event.timestamp_start);
      if (insert.run({ ...params, seen_start, seen_end }).changes > 0) created += 1;
      else {
        touch.run({
          id: params.id,
          event_id: params.event_id,
          snoozed_until: params.snoozed_until,
          seen_end,
        });
      }
    }
    setSetting(db, WATERMARK_KEY, String(latest));
  })();

  return created;
}

export function ensureWelcomeTask(db: Database.Database): void {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM open_tasks`).get() as { n: number };
  if (row.n > 0) return;
  const now = Date.now() / 1000;
  db.prepare(
    `INSERT INTO open_tasks (
       id, event_id, title, source, app_id, context_snippet, kind,
       staleness_hours, status, created_at, updated_at
     ) VALUES (?, NULL, ?, 'system', 'sutra', ?, 'system', 0, 'open', ?, ?)`
  ).run(
    randomUUID(),
    "Welcome to Sutra",
    "Capture is ready. Commitments, unanswered asks and meetings to follow up on will appear here.",
    now,
    now
  );
}
