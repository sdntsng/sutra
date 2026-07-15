import type Database from "better-sqlite3";
import {
  applyRetention,
  insertEvents,
  recentDuplicateHash,
  rowToEvent,
} from "./events.js";
import {
  embedMissingEvents,
  hybridSearch,
  upsertEventEmbedding,
} from "./embeddings.js";
import {
  detectOpenTasks,
  dismissTask,
  listOpenTasks,
  snoozeTask,
} from "./open-tasks.js";
import {
  defaultDbPath,
  ensureDataDirs,
  openDatabase,
} from "./schema.js";
import { getTimeline, searchKeyword } from "./search.js";
import {
  buildDaySummary,
  ensureRecentDaySummaries,
  listDaySummaries,
} from "./summaries.js";
import type {
  DaySummary,
  MemoryEvent,
  MemoryHit,
  OpenTask,
  SearchFilters,
  TimelineBucket,
} from "./types.js";

export class MemoryEngine {
  readonly db: Database.Database;
  readonly dbPath: string;
  readonly dataDir: string;
  readonly screenshotsDir: string;

  constructor(dbPath = defaultDbPath()) {
    const dirs = ensureDataDirs();
    this.dataDir = dirs.dataDir;
    this.screenshotsDir = dirs.screenshotsDir;
    this.dbPath = dbPath;
    this.db = openDatabase(dbPath);
  }

  static default(): MemoryEngine {
    return new MemoryEngine(ensureDataDirs().dbPath);
  }

  insertEvents(events: MemoryEvent[]): number {
    return insertEvents(this.db, events);
  }

  isRecentDuplicate(hash: string, withinSeconds = 30): boolean {
    return recentDuplicateHash(this.db, hash, withinSeconds);
  }

  searchMemory(
    query: string,
    filters?: SearchFilters,
    limit = 20
  ): MemoryHit[] {
    return searchKeyword(this.db, query, filters, limit);
  }

  async searchMemoryHybrid(
    query: string,
    filters?: SearchFilters,
    limit = 20
  ): Promise<{ hits: MemoryHit[]; mode: "hybrid" | "keyword" }> {
    return hybridSearch(this.db, query, filters, limit);
  }

  timeline(
    start: number,
    end: number,
    granularity: "day" | "hour" = "hour",
    filters?: SearchFilters
  ): TimelineBucket[] {
    return getTimeline(this.db, start, end, granularity, filters);
  }

  listOpenTasks(limit = 50): OpenTask[] {
    return listOpenTasks(this.db, limit);
  }

  detectOpenTasks(lookbackHours = 72): number {
    return detectOpenTasks(this.db, lookbackHours);
  }

  dismissTask(id: string): boolean {
    return dismissTask(this.db, id);
  }

  snoozeTask(id: string, hours = 24): boolean {
    return snoozeTask(this.db, id, hours);
  }

  applyRetention(days: number) {
    return applyRetention(this.db, days);
  }

  async embedEvent(event: MemoryEvent): Promise<boolean> {
    const text = [event.window_title, event.ocr_text, event.transcript]
      .filter(Boolean)
      .join("\n");
    return upsertEventEmbedding(this.db, event.id, text);
  }

  async embedMissing(limit = 50): Promise<number> {
    return embedMissingEvents(this.db, limit);
  }

  buildDaySummary(day?: string): DaySummary {
    return buildDaySummary(this.db, day);
  }

  ensureDaySummaries(daysBack = 7): DaySummary[] {
    return ensureRecentDaySummaries(this.db, daysBack);
  }

  listDaySummaries(limit = 30): DaySummary[] {
    return listDaySummaries(this.db, limit);
  }

  close(): void {
    this.db.close();
  }
}

export {
  defaultDbPath,
  ensureDataDirs,
  openDatabase,
  SCHEMA_SQL,
} from "./schema.js";
export type * from "./types.js";
export { rowToEvent, insertEvents } from "./events.js";
export { searchKeyword, getTimeline } from "./search.js";
export {
  listOpenTasks,
  detectOpenTasks,
  dismissTask,
  snoozeTask,
} from "./open-tasks.js";
export {
  hybridSearch,
  embedText,
  embedMissingEvents,
  upsertEventEmbedding,
} from "./embeddings.js";
export {
  buildDaySummary,
  ensureRecentDaySummaries,
  listDaySummaries,
} from "./summaries.js";
