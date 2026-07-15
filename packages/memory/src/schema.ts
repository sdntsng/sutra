import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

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

CREATE TRIGGER IF NOT EXISTS events_au AFTER UPDATE ON events BEGIN
  INSERT INTO events_fts(events_fts, rowid, id, ocr_text, window_title, url, transcript)
  VALUES ('delete', old.rowid, old.id, old.ocr_text, old.window_title, old.url, old.transcript);
  INSERT INTO events_fts(rowid, id, ocr_text, window_title, url, transcript)
  VALUES (new.rowid, new.id, new.ocr_text, new.window_title, new.url, new.transcript);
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
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_open_tasks_status ON open_tasks(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS embeddings (
  event_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector BLOB NOT NULL,
  created_at REAL NOT NULL DEFAULT (unixepoch('now')),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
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

export function defaultDataDir(): string {
  return path.join(os.homedir(), "Library", "Application Support", "Sutrana");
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
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA_SQL);
  return db;
}
