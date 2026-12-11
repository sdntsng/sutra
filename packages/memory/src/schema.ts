import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Base schema. The Swift capture agent creates the same tables
 * (apps/mac/Sources/Sutra/MemoryStore.swift) — keep the two in sync and
 * bump SCHEMA_VERSION + add a migration on both sides when this changes.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  timestamp_start REAL NOT NULL,
  timestamp_end REAL NOT NULL,
  source TEXT NOT NULL DEFAULT 'screen',
  app_id TEXT,
  window_title TEXT,
  url TEXT,
  file_path TEXT,
  ocr_text TEXT,
  transcript TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  screenshot_path TEXT,
  perceptual_hash TEXT,
  created_at REAL NOT NULL DEFAULT (unixepoch('now'))
);

CREATE INDEX IF NOT EXISTS idx_events_ts ON events(timestamp_start DESC);
CREATE INDEX IF NOT EXISTS idx_events_app ON events(app_id);
CREATE INDEX IF NOT EXISTS idx_events_source ON events(source);
CREATE INDEX IF NOT EXISTS idx_events_phash ON events(perceptual_hash);

CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
  id UNINDEXED,
  ocr_text,
  window_title,
  url,
  transcript,
  content='events',
  content_rowid='rowid'
);

CREATE TRIGGER IF NOT EXISTS events_ai AFTER INSERT ON events BEGIN
  INSERT INTO events_fts(rowid, id, ocr_text, window_title, url, transcript)
  VALUES (new.rowid, new.id, new.ocr_text, new.window_title, new.url, new.transcript);
END;

CREATE TRIGGER IF NOT EXISTS events_ad AFTER DELETE ON events BEGIN
  INSERT INTO events_fts(events_fts, rowid, id, ocr_text, window_title, url, transcript)
  VALUES ('delete', old.rowid, old.id, old.ocr_text, old.window_title, old.url, old.transcript);
END;

CREATE TABLE IF NOT EXISTS open_tasks (
  id TEXT PRIMARY KEY,
  event_id TEXT,
  title TEXT NOT NULL,
  source TEXT,
  app_id TEXT,
  context_snippet TEXT,
  kind TEXT NOT NULL DEFAULT 'commitment',
  staleness_hours REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  snoozed_until REAL,
  created_at REAL NOT NULL DEFAULT (unixepoch('now')),
  updated_at REAL NOT NULL DEFAULT (unixepoch('now')),
  counterparty TEXT,
  owner TEXT,
  due_hint TEXT,
  suggested_reply TEXT,
  extractor TEXT
);

CREATE INDEX IF NOT EXISTS idx_open_tasks_status ON open_tasks(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS embeddings (
  event_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL,
  created_at REAL NOT NULL DEFAULT (unixepoch('now'))
);

CREATE TABLE IF NOT EXISTS day_summaries (
  day TEXT PRIMARY KEY,
  summary_text TEXT NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  apps_json TEXT NOT NULL DEFAULT '[]',
  created_at REAL NOT NULL DEFAULT (unixepoch('now')),
  updated_at REAL NOT NULL DEFAULT (unixepoch('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export const SCHEMA_VERSION = 3;

/**
 * v2: the FTS index is only rewritten when searchable text changes. The
 * capture agent extends timestamp_end every few seconds while the screen is
 * unchanged; re-indexing the full OCR text on each of those would be wasteful.
 */
const MIGRATION_V2 = `
DROP TRIGGER IF EXISTS events_au;
CREATE TRIGGER events_au AFTER UPDATE OF ocr_text, window_title, url, transcript ON events BEGIN
  INSERT INTO events_fts(events_fts, rowid, id, ocr_text, window_title, url, transcript)
  VALUES ('delete', old.rowid, old.id, old.ocr_text, old.window_title, old.url, old.transcript);
  INSERT INTO events_fts(rowid, id, ocr_text, window_title, url, transcript)
  VALUES (new.rowid, new.id, new.ocr_text, new.window_title, new.url, new.transcript);
END;
`;

/**
 * Where memory lives. `SUTRA_DATA_DIR` wins; otherwise the same folder the
 * Mac app writes to, or an XDG data dir on other platforms.
 */
export function defaultDataDir(): string {
  const override = process.env.SUTRA_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "Sutra");
  }
  const xdg = process.env.XDG_DATA_HOME?.trim();
  return path.join(xdg || path.join(os.homedir(), ".local", "share"), "sutra");
}

export function defaultDbPath(): string {
  return path.join(defaultDataDir(), "memory.db");
}

export function ensureDataDirs(dataDir = defaultDataDir()): {
  dataDir: string;
  screenshotsDir: string;
  dbPath: string;
} {
  const screenshotsDir = path.join(dataDir, "screenshots");
  fs.mkdirSync(screenshotsDir, { recursive: true });
  return {
    dataDir,
    screenshotsDir,
    dbPath: path.join(dataDir, "memory.db"),
  };
}

export function openDatabase(dbPath = defaultDbPath()): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  // The Mac app and the MCP server write to the same file from two processes.
  db.pragma("busy_timeout = 5000");
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.exec(SCHEMA_SQL);
  migrate(db);
  return db;
}

function migrateV3(db: Database.Database): void {
  const cols = new Set(
    (db.prepare(`PRAGMA table_info(open_tasks)`).all() as Array<{ name: string }>).map(
      (c) => c.name
    )
  );
  const additions: Array<[string, string]> = [
    ["counterparty", "TEXT"],
    ["owner", "TEXT"],
    ["due_hint", "TEXT"],
    ["suggested_reply", "TEXT"],
    ["extractor", "TEXT"],
  ];
  for (const [name, type] of additions) {
    if (!cols.has(name)) {
      db.exec(`ALTER TABLE open_tasks ADD COLUMN ${name} ${type}`);
    }
  }
}

function migrate(db: Database.Database): void {
  const version = Number(db.pragma("user_version", { simple: true }) ?? 0);
  if (version >= SCHEMA_VERSION) return;
  db.transaction(() => {
    if (version < 2) db.exec(MIGRATION_V2);
    if (version < 3) migrateV3(db);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }).immediate();
}

export function getSetting(db: Database.Database, key: string): string | null {
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setSetting(db: Database.Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, value);
}
