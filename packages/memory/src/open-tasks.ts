import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { OpenTask } from "./types.js";

const COMMITMENT_RE =
  /\b(i('|’)?ll\s+(send|share|get back|follow up|circle back|draft|review)|i promise|let me (send|share|get back)|will send|going to send)\b/i;

const MESSAGING_APPS = [
  "com.tinyspeck.slackmacgap",
  "com.apple.mail",
  "com.google.Chrome",
  "company.thebrowser.Browser",
  "com.apple.Safari",
  "net.whatsapp.WhatsApp",
  "com.hnc.Discord",
  "com.microsoft.teams2",
];

function snippet(text: string, max = 200): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max)}…`;
}

function taskIdFor(kind: string, eventId: string, title: string): string {
  return createHash("sha1").update(`${kind}:${eventId}:${title}`).digest("hex").slice(0, 16);
}

function mapTask(row: Record<string, unknown>): OpenTask {
  return {
    id: String(row.id),
    event_id: (row.event_id as string | null) ?? null,
    title: String(row.title),
    source: (row.source as string | null) ?? null,
    app_id: (row.app_id as string | null) ?? null,
    context_snippet: (row.context_snippet as string | null) ?? null,
    kind: String(row.kind),
    staleness_hours: Number(row.staleness_hours ?? 0),
    status: String(row.status),
    snoozed_until: row.snoozed_until == null ? null : Number(row.snoozed_until),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

export function listOpenTasks(
  db: Database.Database,
  limit = 50
): OpenTask[] {
  const now = Date.now() / 1000;
  const rows = db
    .prepare(
      `
      SELECT * FROM open_tasks
      WHERE status = 'open'
         OR (status = 'snoozed' AND (snoozed_until IS NULL OR snoozed_until <= ?))
      ORDER BY staleness_hours DESC, updated_at DESC
      LIMIT ?
    `
    )
    .all(now, Math.max(1, Math.min(limit, 200))) as Array<Record<string, unknown>>;

  // Reactivate due snoozes
  db.prepare(
    `
    UPDATE open_tasks
    SET status = 'open', updated_at = ?
    WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?
  `
  ).run(now, now);

  return rows.map(mapTask);
}

export function dismissTask(db: Database.Database, id: string): boolean {
  const now = Date.now() / 1000;
  const info = db
    .prepare(
      `UPDATE open_tasks SET status = 'dismissed', updated_at = ? WHERE id = ?`
    )
    .run(now, id);
  return info.changes > 0;
}

export function snoozeTask(
  db: Database.Database,
  id: string,
  hours = 24
): boolean {
  const now = Date.now() / 1000;
  const until = now + hours * 3600;
  const info = db
    .prepare(
      `
      UPDATE open_tasks
      SET status = 'snoozed', snoozed_until = ?, updated_at = ?
      WHERE id = ?
    `
    )
    .run(until, now, id);
  return info.changes > 0;
}

export function detectOpenTasks(
  db: Database.Database,
  lookbackHours = 72
): number {
  const now = Date.now() / 1000;
  const since = now - lookbackHours * 3600;
  const events = db
    .prepare(
      `
      SELECT id, timestamp_start, source, app_id, window_title, ocr_text, url
      FROM events
      WHERE timestamp_start >= ?
      ORDER BY timestamp_start DESC
      LIMIT 500
    `
    )
    .all(since) as Array<{
    id: string;
    timestamp_start: number;
    source: string;
    app_id: string | null;
    window_title: string | null;
    ocr_text: string | null;
    url: string | null;
  }>;

  const upsert = db.prepare(`
    INSERT INTO open_tasks (
      id, event_id, title, source, app_id, context_snippet, kind,
      staleness_hours, status, created_at, updated_at
    ) VALUES (
      @id, @event_id, @title, @source, @app_id, @context_snippet, @kind,
      @staleness_hours, 'open', @created_at, @updated_at
    )
    ON CONFLICT(id) DO UPDATE SET
      staleness_hours = excluded.staleness_hours,
      context_snippet = excluded.context_snippet,
      updated_at = excluded.updated_at
    WHERE open_tasks.status = 'open'
  `);

  let created = 0;
  const tx = db.transaction(() => {
    for (const event of events) {
      const text = `${event.window_title ?? ""}\n${event.ocr_text ?? ""}`;
      const ageHours = Math.max(0, (now - event.timestamp_start) / 3600);

      if (COMMITMENT_RE.test(text)) {
        const title = `Follow up on commitment${event.window_title ? `: ${event.window_title}` : ""}`;
        const id = taskIdFor("commitment", event.id, title);
        const info = upsert.run({
          id,
          event_id: event.id,
          title: title.slice(0, 160),
          source: event.source,
          app_id: event.app_id,
          context_snippet: snippet(text),
          kind: "commitment",
          staleness_hours: ageHours,
          created_at: now,
          updated_at: now,
        });
        created += info.changes;
        continue;
      }

      const isMessaging =
        !!event.app_id &&
        MESSAGING_APPS.some((a) => event.app_id!.includes(a) || a.includes(event.app_id!));
      const hasQuestion =
        /\?/.test(event.window_title ?? "") ||
        /\b(can you|could you|please|let me know)\b/i.test(event.ocr_text ?? "");

      if (isMessaging && hasQuestion && ageHours >= 4) {
        const title = `Possible unanswered thread${event.window_title ? `: ${event.window_title}` : ""}`;
        const id = taskIdFor("unanswered", event.id, title);
        const info = upsert.run({
          id,
          event_id: event.id,
          title: title.slice(0, 160),
          source: event.source,
          app_id: event.app_id,
          context_snippet: snippet(text),
          kind: "unanswered",
          staleness_hours: ageHours,
          created_at: now,
          updated_at: now,
        });
        created += info.changes;
        continue;
      }

      const meetingLike =
        /\b(zoom|meet\.google|teams|webex|facetime)\b/i.test(
          `${event.window_title ?? ""} ${event.url ?? ""} ${event.app_id ?? ""}`
        ) || /meeting|standup|sync/i.test(event.window_title ?? "");

      if (meetingLike && ageHours >= 2) {
        const title = `Meeting follow-up${event.window_title ? `: ${event.window_title}` : ""}`;
        const id = taskIdFor("meeting", event.id, title);
        const info = upsert.run({
          id,
          event_id: event.id,
          title: title.slice(0, 160),
          source: event.source,
          app_id: event.app_id,
          context_snippet: snippet(text),
          kind: "meeting",
          staleness_hours: ageHours,
          created_at: now,
          updated_at: now,
        });
        created += info.changes;
      }
    }
  });

  tx();
  return created;
}

export function seedDemoTask(db: Database.Database): OpenTask {
  const now = Date.now() / 1000;
  const id = randomUUID();
  db.prepare(
    `
    INSERT INTO open_tasks (
      id, event_id, title, source, app_id, context_snippet, kind,
      staleness_hours, status, created_at, updated_at
    ) VALUES (?, NULL, ?, 'system', 'sutrana', ?, 'system', 0, 'open', ?, ?)
  `
  ).run(
    id,
    "Welcome to Sutrana",
    "Capture is ready. Open tasks will appear here as memory accumulates.",
    now,
    now
  );
  return listOpenTasks(db, 1)[0]!;
}
