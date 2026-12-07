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
  embeddingProviderAvailable,
  embeddingStatus,
  hybridSearch,
  ollamaAvailable,
  upsertEventEmbedding,
} from "./embeddings.js";
import { extractOpenTasksWithLLM, testLlmConnection } from "./llm-tasks.js";
import {
  searchMemoryProvider,
  syncEventsToMemoryProvider,
  testMemoryProvider,
} from "./memory-providers.js";
import {
  loadProviderConfig,
  redactProviderConfig,
  saveProviderConfig,
} from "./providers.js";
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

  /** Keyword + semantic when embeddings exist and provider answers; keyword otherwise. */
  async searchMemoryHybrid(
    query: string,
    filters?: SearchFilters,
    limit = 20
  ): Promise<{ hits: MemoryHit[]; mode: "hybrid" | "keyword" }> {
    return hybridSearch(this.db, query, filters, limit, { dataDir: this.dataDir });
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
    return upsertEventEmbedding(this.db, event.id, text, { dataDir: this.dataDir });
  }

  async embedMissing(limit = 50): Promise<number> {
    return embedMissingEvents(this.db, limit, { dataDir: this.dataDir });
  }

  embeddingStatus() {
    return embeddingStatus(this.db, { dataDir: this.dataDir });
  }

  ollamaAvailable(): Promise<boolean> {
    return ollamaAvailable();
  }

  embeddingAvailable(): Promise<boolean> {
    return embeddingProviderAvailable({ dataDir: this.dataDir });
  }

  providers() {
    return loadProviderConfig(this.dataDir);
  }

  publicProviders() {
    return redactProviderConfig(this.providers());
  }

  saveProviders(config: ReturnType<typeof loadProviderConfig>): string {
    return saveProviderConfig(config, this.dataDir);
  }

  syncOpenTasksWithLLM(lookbackHours = 48, maxThreads = 8) {
    return extractOpenTasksWithLLM(this.db, {
      dataDir: this.dataDir,
      lookbackHours,
      maxThreads,
    });
  }

  testLlmProvider() {
    return testLlmConnection({ dataDir: this.dataDir });
  }

  testMemoryProvider() {
    return testMemoryProvider({ dataDir: this.dataDir });
  }

  syncMemoryProvider(limit = 50) {
    return syncEventsToMemoryProvider(this.db, limit, { dataDir: this.dataDir });
  }

  searchExternalMemory(query: string, limit = 10) {
    return searchMemoryProvider(query, limit, { dataDir: this.dataDir });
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
  embeddingProviderAvailable,
  embeddingStatus,
  hybridSearch,
  ollamaAvailable,
  resolveEmbedConfig,
  upsertEventEmbedding,
} from "./embeddings.js";
export {
  extractOpenTasksWithLLM,
  parseExtractionJson,
  resolveLlmConfig,
  testLlmConnection,
} from "./llm-tasks.js";
export type { LlmTaskOptions, LlmTaskSyncResult } from "./llm-tasks.js";
export {
  resolveMemoryProviderConfig,
  searchMemoryProvider,
  syncEventsToMemoryProvider,
  testMemoryProvider,
} from "./memory-providers.js";
export type {
  ExternalMemoryHit,
  MemoryProviderHealth,
  MemoryProviderOptions,
  MemoryProviderSyncResult,
} from "./memory-providers.js";
export {
  defaultProviderConfig,
  EMBEDDING_PROVIDERS,
  LLM_PROVIDERS,
  loadProviderConfig,
  MEMORY_PROVIDERS,
  PROVIDER_CONFIG_VERSION,
  providersConfigPath,
  redactProviderConfig,
  saveProviderConfig,
} from "./providers.js";
export type { ProviderOption } from "./providers.js";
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
