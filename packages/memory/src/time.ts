/**
 * Time helpers. Everything user-facing is in the machine's local timezone:
 * "today" means the local calendar day, not the UTC one.
 */

export interface TimeRange {
  /** Unix seconds, inclusive. */
  start: number;
  /** Unix seconds, exclusive. */
  end: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Seconds east of UTC at the given instant (IST = 19800). */
export function utcOffsetSeconds(ts: number): number {
  return -new Date(ts * 1000).getTimezoneOffset() * 60;
}

/** "+05:30" style offset at the given instant. */
export function utcOffsetLabel(ts: number): string {
  const off = utcOffsetSeconds(ts);
  const abs = Math.abs(off);
  return `${off < 0 ? "-" : "+"}${pad(Math.floor(abs / 3600))}:${pad(
    Math.floor((abs % 3600) / 60)
  )}`;
}

export function timezoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  } catch {
    return "local";
  }
}

/** Local calendar day, "YYYY-MM-DD". */
export function localDayKey(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local wall-clock time, "YYYY-MM-DD HH:mm". */
export function formatLocal(ts: number): string {
  const d = new Date(ts * 1000);
  return `${localDayKey(ts)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Midnight-to-midnight bounds of a local calendar day (DST-safe). */
export function localDayBounds(day: string): TimeRange {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new Error(`Invalid day "${day}", expected YYYY-MM-DD`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const start = new Date(y, mo - 1, d, 0, 0, 0, 0);
  if (start.getMonth() !== mo - 1 || start.getDate() !== d) {
    throw new Error(`Invalid day "${day}"`);
  }
  const end = new Date(y, mo - 1, d + 1, 0, 0, 0, 0);
  return { start: start.getTime() / 1000, end: end.getTime() / 1000 };
}

export function formatDuration(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return "<1m";
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

const UNIT_SECONDS: Record<string, number> = {
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
  w: 604800,
  wk: 604800,
  week: 604800,
  weeks: 604800,
};

export const WHEN_FORMATS =
  "today | yesterday | this week | this month | last N minutes/hours/days/weeks " +
  "(e.g. 'last 3 hours', '2d') | YYYY-MM-DD | YYYY-MM-DD..YYYY-MM-DD | " +
  "ISO datetime..ISO datetime";

function parsePoint(text: string, endOfDay: boolean): number | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const b = localDayBounds(text);
    return endOfDay ? b.end : b.start;
  }
  // Datetime: no zone suffix means local time (Date.parse semantics).
  if (/^\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}/i.test(text)) {
    const ms = Date.parse(text.replace(" ", "T"));
    return Number.isNaN(ms) ? null : ms / 1000;
  }
  return null;
}

/**
 * Parse a human time expression into a unix-seconds range in local time.
 * Throws on anything it does not understand, so callers never silently
 * search the wrong window.
 */
export function parseWhen(input: string, nowSec = Date.now() / 1000): TimeRange {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  const now = Math.floor(nowSec) + 1;
  const today = localDayBounds(localDayKey(nowSec));

  if (text === "today") return { start: today.start, end: now };
  if (text === "yesterday") {
    return localDayBounds(localDayKey(today.start - 3600));
  }
  if (text === "this week") {
    const d = new Date(today.start * 1000);
    const sinceMonday = (d.getDay() + 6) % 7;
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - sinceMonday);
    return { start: monday.getTime() / 1000, end: now };
  }
  if (text === "this month") {
    const d = new Date(today.start * 1000);
    return {
      start: new Date(d.getFullYear(), d.getMonth(), 1).getTime() / 1000,
      end: now,
    };
  }

  const rel =
    /^(?:(?:last|past|previous)\s+)?(\d+(?:\.\d+)?)?\s*([a-z]+)$/.exec(text);
  if (rel && UNIT_SECONDS[rel[2]!] && (rel[1] || /^(last|past|previous)\s/.test(text))) {
    const n = rel[1] ? Number(rel[1]) : 1;
    return { start: now - n * UNIT_SECONDS[rel[2]!]!, end: now };
  }

  const parts = text.split(/\s*\.\.\s*|\s+to\s+/);
  if (parts.length === 2) {
    const start = parsePoint(parts[0]!, false);
    const end = parsePoint(parts[1]!, true);
    if (start != null && end != null && end > start) return { start, end };
  } else if (parts.length === 1) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return localDayBounds(text);
  }

  throw new Error(`Could not understand time "${input}". Use: ${WHEN_FORMATS}`);
}
