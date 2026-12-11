import type Database from "better-sqlite3";
import { insertEvents } from "./events.js";
import { localDayBounds, localDayKey } from "./time.js";
import type { MemoryEvent } from "./types.js";

/**
 * Synthetic history so the MCP tools can be tried without the Mac app (or on
 * Linux/Windows). Every row is tagged "demo" and has a "demo-" id, so it can
 * be removed again without touching real captures.
 */

interface Session {
  /** Local start time, "HH:mm". */
  at: string;
  minutes: number;
  app_id: string;
  title: string;
  url?: string;
  /** Screens shown during the session, cycled every capture. */
  screens: string[];
}

const DAY: Session[] = [
  {
    at: "09:05",
    minutes: 14,
    app_id: "com.google.Chrome",
    title: "Inbox (3) - maya@northwind.example - Gmail",
    url: "https://mail.google.com/mail/u/0/#inbox",
    screens: [
      "Inbox\nArjun Mehta  Q3 invoice\nHi Maya, could you share the signed Q3 invoice before Thursday? Finance is closing the books.\nPriya N.  Design review notes\nCalendar: Product sync 11:00",
      "Arjun Mehta  Q3 invoice\nHi Maya, could you share the signed Q3 invoice before Thursday? Finance is closing the books.\nThanks, Arjun\nReply  Forward",
    ],
  },
  {
    at: "09:20",
    minutes: 48,
    app_id: "com.todesktop.230313mzl4w4u92",
    title: "ranking.ts — search-service",
    screens: [
      "ranking.ts\nexport function rankResults(hits: Hit[], query: string) {\n  // bm25 returns negative scores, lower is better\n  return hits.sort((a, b) => a.score - b.score);\n}\nTERMINAL\nnpm test -- ranking\n12 passing",
      "ranking.test.ts\nit('puts title matches above body matches', () => {\n  const hits = rankResults(fixture, 'sqlite fts5');\n  expect(hits[0].field).toBe('title');\n});\nPROBLEMS 0  OUTPUT  TERMINAL",
      "ranking.ts\nfunction reciprocalRankFusion(lists: Hit[][], k = 60) {\n  const scores = new Map<string, number>();\n  for (const list of lists) list.forEach((h, i) => scores.set(h.id, (scores.get(h.id) ?? 0) + 1 / (k + i + 1)));\n}",
    ],
  },
  {
    at: "10:10",
    minutes: 16,
    app_id: "com.google.Chrome",
    title: "SQLite FTS5 Extension",
    url: "https://www.sqlite.org/fts5.html",
    screens: [
      "SQLite FTS5 Extension\n5.1.1. The bm25() function\nThe built-in auxiliary function bm25() returns a real value indicating how well the current row matches the full-text query. The better the match, the numerically smaller the value returned.",
      "5.1.3. The snippet() function\nThe snippet() function is similar to highlight(), except that instead of returning entire column values, it automatically selects and extracts a short fragment of document text to process and return.",
      "4.4.3. External Content Tables\nAn external content FTS5 table is created by setting the content option to the name of a table, virtual table or view within the same database.",
    ],
  },
  {
    at: "10:30",
    minutes: 22,
    app_id: "com.tinyspeck.slackmacgap",
    title: "#launch-planning - Northwind - Slack",
    screens: [
      "# launch-planning\nPriya Nair  10:31\nDo we have the pricing deck for the Acme call?\nMaya Rao  10:33\nNot yet. I'll send the pricing deck to the Acme team by Friday.\nDev Kapoor  10:35\nGreat, thanks Maya",
      "# launch-planning\nDev Kapoor  10:41\nThe staging deploy is green. Release notes draft is in Notion.\nMaya Rao  10:44\nLet me review the release notes after lunch.\nPriya Nair  10:46\nSounds good",
    ],
  },
  {
    at: "11:00",
    minutes: 32,
    app_id: "us.zoom.xos",
    title: "Zoom Meeting - Product sync",
    screens: [
      "Zoom Meeting\nProduct sync\nParticipants (5)\nPriya Nair  Dev Kapoor  Arjun Mehta  Sara Lin  Maya Rao\nSharing: Roadmap Q4 - onboarding redesign, search quality, mobile beta",
      "Zoom Meeting\nProduct sync\nSara Lin is sharing\nOnboarding funnel: signup 62% -> activation 31%\nAction items: Maya - search quality write-up, Dev - mobile beta build",
    ],
  },
  {
    at: "11:40",
    minutes: 35,
    app_id: "notion.id",
    title: "Search quality write-up",
    screens: [
      "Search quality write-up\nProblem\nUsers type questions, not keywords. Requiring every word to match returns nothing.\nProposal\n1. Drop stop words 2. Fall back to OR matching 3. Rank title hits higher",
      "Search quality write-up\nResults\nRecall on the 40-query eval set went from 55% to 88%.\nNext\nHybrid search with local embeddings for paraphrases.",
    ],
  },
  {
    at: "14:05",
    minutes: 40,
    app_id: "com.todesktop.230313mzl4w4u92",
    title: "timeline.ts — search-service",
    screens: [
      "timeline.ts\n// bucket by local hour, not UTC\nconst offset = -new Date(start * 1000).getTimezoneOffset() * 60;\nconst bucket = Math.floor((ts + offset) / 3600) * 3600 - offset;",
      "timeline.test.ts\nit('aligns day buckets to local midnight in Asia/Kolkata', () => {\n  process.env.TZ = 'Asia/Kolkata';\n});\n8 passing (42ms)",
    ],
  },
  {
    at: "14:50",
    minutes: 12,
    app_id: "com.google.Chrome",
    title: "Flights to Bengaluru - Google Flights",
    url: "https://www.google.com/travel/flights",
    screens: [
      "Google Flights\nDelhi (DEL) to Bengaluru (BLR)\nFri 12 Dec  06:15 - 09:05  IndiGo 6E 2135  non-stop  ₹6,480\nFri 12 Dec  08:40 - 11:35  Air India AI 803  non-stop  ₹7,120",
    ],
  },
  {
    at: "15:05",
    minutes: 18,
    app_id: "com.google.Chrome",
    title: "Fix ranking order for bm25 scores by maya-rao · Pull Request #482",
    url: "https://github.com/northwind/search-service/pull/482",
    screens: [
      "Fix ranking order for bm25 scores #482\nmaya-rao wants to merge 3 commits into main\nbm25 scores are negative, so the relevance mapping was inverted.\ndev-kapoor commented\nNice catch. I'll review the hybrid merge part tomorrow morning.",
    ],
  },
];

function hhmmToSeconds(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 3600 + m! * 60;
}

export function demoEvents(nowSec = Date.now() / 1000, days = 2): MemoryEvent[] {
  const out: MemoryEvent[] = [];
  const today = localDayBounds(localDayKey(nowSec)).start;
  for (let d = days; d >= 1; d--) {
    // Whole days ending yesterday, so nothing is ever in the future.
    const dayStart = localDayBounds(localDayKey(today - d * 86400 + 3600)).start;
    DAY.forEach((session, s) => {
      const begin = dayStart + hhmmToSeconds(session.at);
      const captures = Math.max(1, Math.floor((session.minutes * 60) / 30));
      for (let i = 0; i < captures; i++) {
        const ts = begin + i * 30;
        out.push({
          id: `demo-${d}-${s}-${i}`,
          timestamp_start: ts,
          timestamp_end: ts + 25,
          source: session.url ? "browser" : "screen",
          app_id: session.app_id,
          window_title: session.title,
          url: session.url ?? null,
          ocr_text: session.screens[i % session.screens.length]!,
          tags: ["demo"],
        });
      }
    });
  }
  return out;
}

export function seedDemo(db: Database.Database, nowSec = Date.now() / 1000): number {
  clearDemo(db);
  return insertEvents(db, demoEvents(nowSec));
}

export function clearDemo(db: Database.Database): number {
  return db.transaction(() => {
    db.prepare(`DELETE FROM embeddings WHERE event_id LIKE 'demo-%'`).run();
    db.prepare(`DELETE FROM open_tasks WHERE event_id LIKE 'demo-%'`).run();
    db.prepare(`DELETE FROM day_summaries`).run();
    return db.prepare(`DELETE FROM events WHERE id LIKE 'demo-%'`).run().changes;
  })();
}
