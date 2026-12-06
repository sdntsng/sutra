import path from "node:path";
import type Database from "better-sqlite3";
import { clearDemo, seedDemo } from "./demo.js";
import {
  applyRetention,
  getEventById,
  getStats,
  insertEvents,
  recentDuplicateHash,
} from "./events.js";
import {
  embedMissingEvents,
  embeddingStatus,
  hybridSearch,
  ollamaAvailable,
  upsertEventEmbedding,
} from "./embeddings.js";
import {
  detectOpenTasks,
  dismissTask,
  ensureWelcomeTask,
  listOpenTasks,
  reopenTask,
  snoozeTask,
} from "./open-tasks.js";
import { defaultDbPath, ensureDataDirs, getSetting, openDatabase } from "./schema.js";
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
  MemoryStats,
  OpenTask,
  SearchFilters,
  TimelineBucket,
} from "./types.js";

export class MemoryEngine {
  readonly db: Database.Database;
  readonly dbPath: string;
  readonly dataDir: string;
  readonly screenshotsDir: string;

  /** Opens (and creates if needed) the database; its folder is the data dir. */
  constructor(dbPath = defaultDbPath()) {
    this.dbPath = path.resolve(dbPath);
    const dirs = ensureDataDirs(path.dirname(this.dbPath));
    this.dataDir = dirs.dataDir;
    this.screenshotsDir = dirs.screenshotsDir;
    this.db = openDatabase(this.dbPath);
  }

  static default(): MemoryEngine {
    return new MemoryEngine(defaultDbPath());
  }

  insertEvents(events: MemoryEvent[]): number {
    return insertEvents(this.db, events);
  }

  getEvent(id: string): MemoryEvent | null {
    return getEventById(this.db, id);
  }

  isRecentDuplicate(hash: string, withinSeconds = 30): boolean {
    return recentDuplicateHash(this.db, hash, withinSeconds);
  }

  searchMemory(query: string, filters?: SearchFilters, limit = 20): MemoryHit[] {
    return searchKeyword(this.db, query, filters, limit);
  }

  /** Keyword + semantic when embeddings exist and Ollama answers; keyword otherwise. */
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

  reopenTask(id: string): boolean {
    return reopenTask(this.db, id);
  }

  ensureWelcomeTask(): void {
    ensureWelcomeTask(this.db);
  }

  applyRetention(days: number, screenshotDays?: number) {
    return applyRetention(this.db, days, {
      screenshotsDir: this.screenshotsDir,
      screenshotRetentionDays: screenshotDays,
    });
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

  embeddingStatus() {
    return embeddingStatus(this.db);
  }

  ollamaAvailable(): Promise<boolean> {
    return ollamaAvailable();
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

  stats(): MemoryStats {
    return getStats(this.db, { dataDir: this.dataDir, dbPath: this.dbPath });
  }

  /** The menu-bar app's "MCP access" switch. On unless explicitly turned off. */
  mcpEnabled(): boolean {
    return getSetting(this.db, "mcp_enabled") !== "0";
  }

  seedDemo(): number {
    return seedDemo(this.db);
  }

  clearDemo(): number {
    return clearDemo(this.db);
  }

  close(): void {
    this.db.close();
  }
}

export {
  defaultDataDir,
  defaultDbPath,
  ensureDataDirs,
  getSetting,
  openDatabase,
  setSetting,
  SCHEMA_SQL,
  SCHEMA_VERSION,
} from "./schema.js";
export type * from "./types.js";
export {
  applyRetention,
  getEventById,
  getStats,
  insertEvents,
  rowToEvent,
} from "./events.js";
export { getTimeline, searchKeyword } from "./search.js";
export {
  candidatesFor,
  classifyContext,
  detectOpenTasks,
  dismissTask,
  ensureWelcomeTask,
  listOpenTasks,
  normalizeKey,
  reopenTask,
  snoozeTask,
  taskIdForKey,
} from "./open-tasks.js";
export {
  embedMissingEvents,
  embedText,
  embeddingStatus,
  hybridSearch,
  ollamaAvailable,
  upsertEventEmbedding,
} from "./embeddings.js";
export {
  buildDaySummary,
  ensureRecentDaySummaries,
  listDaySummaries,
} from "./summaries.js";
export {
  formatDuration,
  formatLocal,
  localDayBounds,
  localDayKey,
  parseWhen,
  timezoneName,
  utcOffsetLabel,
  WHEN_FORMATS,
} from "./time.js";
export type { TimeRange } from "./time.js";
export { clearDemo, demoEvents, seedDemo } from "./demo.js";
export { appName } from "./apps.js";
