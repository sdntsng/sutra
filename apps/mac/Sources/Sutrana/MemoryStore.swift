import Foundation
import SQLite3

final class MemoryStore {
    private var db: OpaquePointer?

    init() {
        Paths.ensureDirectories()
        let path = Paths.dbPath.path
        if sqlite3_open_v2(path, &db, SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX, nil) != SQLITE_OK {
            db = nil
        }
        sqlite3_exec(db, "PRAGMA journal_mode=WAL;", nil, nil, nil)
        sqlite3_exec(db, "PRAGMA foreign_keys=ON;", nil, nil, nil)
    }

    func migrate() {
        let schema = """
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
          updated_at REAL NOT NULL DEFAULT (unixepoch('now'))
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
        """
        _ = exec(schema)
    }

    func close() {
        if let db {
            sqlite3_close(db)
            self.db = nil
        }
    }

    func insert(_ event: MemoryEventRecord) {
        if let hash = event.perceptualHash, isRecentDuplicate(hash: hash) {
            return
        }
        let sql = """
        INSERT OR REPLACE INTO events (
          id, timestamp_start, timestamp_end, source, app_id, window_title, url,
          ocr_text, tags, screenshot_path, perceptual_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, 1, event.id)
        sqlite3_bind_double(stmt, 2, event.timestampStart)
        sqlite3_bind_double(stmt, 3, event.timestampEnd)
        bindText(stmt, 4, event.source)
        bindText(stmt, 5, event.appId)
        bindText(stmt, 6, event.windowTitle)
        bindText(stmt, 7, event.url)
        bindText(stmt, 8, event.ocrText)
        bindText(stmt, 9, String(data: try! JSONEncoder().encode(event.tags), encoding: .utf8) ?? "[]")
        bindText(stmt, 10, event.screenshotPath)
        bindText(stmt, 11, event.perceptualHash)
        sqlite3_step(stmt)
    }

    func isRecentDuplicate(hash: String, withinSeconds: Double = 30) -> Bool {
        let sql = """
        SELECT 1 FROM events
        WHERE perceptual_hash = ? AND timestamp_start > unixepoch('now') - ?
        LIMIT 1;
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return false }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, 1, hash)
        sqlite3_bind_double(stmt, 2, withinSeconds)
        return sqlite3_step(stmt) == SQLITE_ROW
    }

    func eventCount() -> Int {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT COUNT(*) FROM events;", -1, &stmt, nil) == SQLITE_OK else { return 0 }
        defer { sqlite3_finalize(stmt) }
        if sqlite3_step(stmt) == SQLITE_ROW {
            return Int(sqlite3_column_int(stmt, 0))
        }
        return 0
    }

    func applyRetention(days: Int) {
        guard days > 0 else { return }
        let cutoff = Date().timeIntervalSince1970 - Double(days) * 86400
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "DELETE FROM events WHERE timestamp_start < ?;", -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_double(stmt, 1, cutoff)
        sqlite3_step(stmt)
    }

    func listOpenTasks(limit: Int = 50) -> [OpenTaskRow] {
        let now = Date().timeIntervalSince1970
        _ = exec("""
        UPDATE open_tasks SET status='open', updated_at=\(now)
        WHERE status='snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= \(now);
        """)
        let sql = """
        SELECT id, title, source, app_id, context_snippet, kind, staleness_hours, status
        FROM open_tasks
        WHERE status = 'open' OR (status = 'snoozed' AND (snoozed_until IS NULL OR snoozed_until <= ?))
        ORDER BY staleness_hours DESC, updated_at DESC
        LIMIT ?;
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_double(stmt, 1, now)
        sqlite3_bind_int(stmt, 2, Int32(limit))
        var rows: [OpenTaskRow] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            rows.append(
                OpenTaskRow(
                    id: columnText(stmt, 0) ?? UUID().uuidString,
                    title: columnText(stmt, 1) ?? "",
                    source: columnText(stmt, 2),
                    appId: columnText(stmt, 3),
                    contextSnippet: columnText(stmt, 4),
                    kind: columnText(stmt, 5) ?? "commitment",
                    stalenessHours: sqlite3_column_double(stmt, 6),
                    status: columnText(stmt, 7) ?? "open"
                )
            )
        }
        return rows
    }

    func dismissTask(id: String) {
        let now = Date().timeIntervalSince1970
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "UPDATE open_tasks SET status='dismissed', updated_at=? WHERE id=?;", -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_double(stmt, 1, now)
        bindText(stmt, 2, id)
        sqlite3_step(stmt)
    }

    func snoozeTask(id: String, hours: Double) {
        let now = Date().timeIntervalSince1970
        let until = now + hours * 3600
        var stmt: OpaquePointer?
        let sql = "UPDATE open_tasks SET status='snoozed', snoozed_until=?, updated_at=? WHERE id=?;"
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_double(stmt, 1, until)
        sqlite3_bind_double(stmt, 2, now)
        bindText(stmt, 3, id)
        sqlite3_step(stmt)
    }

    func ensureWelcomeTask() {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT COUNT(*) FROM open_tasks;", -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        var count = 0
        if sqlite3_step(stmt) == SQLITE_ROW {
            count = Int(sqlite3_column_int(stmt, 0))
        }
        guard count == 0 else { return }
        let now = Date().timeIntervalSince1970
        let id = UUID().uuidString
        let insert = """
        INSERT INTO open_tasks (id, title, source, app_id, context_snippet, kind, staleness_hours, status, created_at, updated_at)
        VALUES (?, 'Welcome to Sutrana', 'system', 'sutrana', 'Capture is ready. Open tasks will appear here as memory accumulates.', 'system', 0, 'open', ?, ?);
        """
        var ins: OpaquePointer?
        guard sqlite3_prepare_v2(db, insert, -1, &ins, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(ins) }
        bindText(ins, 1, id)
        sqlite3_bind_double(ins, 2, now)
        sqlite3_bind_double(ins, 3, now)
        sqlite3_step(ins)
    }

    func detectOpenTasks(lookbackHours: Double = 72) {
        let now = Date().timeIntervalSince1970
        let since = now - lookbackHours * 3600
        let sql = """
        SELECT id, timestamp_start, source, app_id, window_title, ocr_text, url
        FROM events WHERE timestamp_start >= ? ORDER BY timestamp_start DESC LIMIT 400;
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_double(stmt, 1, since)

        let commitment = try! NSRegularExpression(
            pattern: #"(?i)\b(i('ll| will)\s+(send|share|get back|follow up)|i promise|let me (send|share|get back)|will send)\b"#
        )
        let messaging = [
            "slack", "mail", "chrome", "safari", "whatsapp", "discord", "teams", "arc"
        ]

        while sqlite3_step(stmt) == SQLITE_ROW {
            guard let eventId = columnText(stmt, 0) else { continue }
            let ts = sqlite3_column_double(stmt, 1)
            let source = columnText(stmt, 2) ?? "screen"
            let appId = columnText(stmt, 3)
            let title = columnText(stmt, 4)
            let ocr = columnText(stmt, 5)
            let url = columnText(stmt, 6)
            let text = "\(title ?? "")\n\(ocr ?? "")"
            let age = max(0, (now - ts) / 3600)

            let range = NSRange(text.startIndex..<text.endIndex, in: text)
            if commitment.firstMatch(in: text, range: range) != nil {
                upsertTask(
                    kind: "commitment",
                    eventId: eventId,
                    title: "Follow up on commitment\(title.map { ": \($0)" } ?? "")",
                    source: source,
                    appId: appId,
                    snippet: String(text.prefix(200)),
                    age: age,
                    now: now
                )
                continue
            }

            let appLower = (appId ?? "").lowercased()
            let isMessaging = messaging.contains { appLower.contains($0) }
            let hasQuestion = (title ?? "").contains("?") || (ocr ?? "").range(of: #"(?i)\b(can you|could you|please|let me know)\b"#, options: .regularExpression) != nil
            if isMessaging && hasQuestion && age >= 4 {
                upsertTask(
                    kind: "unanswered",
                    eventId: eventId,
                    title: "Possible unanswered thread\(title.map { ": \($0)" } ?? "")",
                    source: source,
                    appId: appId,
                    snippet: String(text.prefix(200)),
                    age: age,
                    now: now
                )
                continue
            }

            let hay = "\(title ?? "") \(url ?? "") \(appId ?? "")"
            let meeting = hay.range(of: #"(?i)(zoom|meet\.google|teams|webex|facetime|meeting|standup|sync)"#, options: .regularExpression) != nil
            if meeting && age >= 2 {
                upsertTask(
                    kind: "meeting",
                    eventId: eventId,
                    title: "Meeting follow-up\(title.map { ": \($0)" } ?? "")",
                    source: source,
                    appId: appId,
                    snippet: String(text.prefix(200)),
                    age: age,
                    now: now
                )
            }
        }
    }

    func ensureDaySummaries(daysBack: Int = 7) {
        let cal = Calendar.current
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withFullDate]
        for i in 0..<daysBack {
            guard let dayDate = cal.date(byAdding: .day, value: -i, to: Date()) else { continue }
            let day = formatter.string(from: dayDate).prefix(10).description
            buildDaySummary(day: day)
        }
    }

    private func buildDaySummary(day: String) {
        guard let start = ISO8601DateFormatter().date(from: "\(day)T00:00:00Z")?.timeIntervalSince1970 else { return }
        let end = start + 86400
        var countStmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT COUNT(*), COUNT(DISTINCT app_id) FROM events WHERE timestamp_start >= ? AND timestamp_start < ?;", -1, &countStmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(countStmt) }
        sqlite3_bind_double(countStmt, 1, start)
        sqlite3_bind_double(countStmt, 2, end)
        var eventCount = 0
        var appCount = 0
        if sqlite3_step(countStmt) == SQLITE_ROW {
            eventCount = Int(sqlite3_column_int(countStmt, 0))
            appCount = Int(sqlite3_column_int(countStmt, 1))
        }

        var apps: [String] = []
        var appStmt: OpaquePointer?
        if sqlite3_prepare_v2(db, "SELECT app_id, COUNT(*) c FROM events WHERE timestamp_start >= ? AND timestamp_start < ? AND app_id IS NOT NULL GROUP BY app_id ORDER BY c DESC LIMIT 8;", -1, &appStmt, nil) == SQLITE_OK {
            defer { sqlite3_finalize(appStmt) }
            sqlite3_bind_double(appStmt, 1, start)
            sqlite3_bind_double(appStmt, 2, end)
            while sqlite3_step(appStmt) == SQLITE_ROW {
                if let a = columnText(appStmt, 0) { apps.append(a) }
            }
        }

        let summary: String
        if eventCount == 0 {
            summary = "No captured activity on \(day)."
        } else {
            let top = apps.map { $0.split(separator: ".").last.map(String.init) ?? $0 }.joined(separator: ", ")
            summary = "\(day): \(eventCount) memory events across \(appCount) apps. Top apps: \(top)."
        }

        let now = Date().timeIntervalSince1970
        let appsJson = String(data: (try? JSONEncoder().encode(apps)) ?? Data("[]".utf8), encoding: .utf8) ?? "[]"
        var upsert: OpaquePointer?
        let sql = """
        INSERT INTO day_summaries (day, summary_text, event_count, apps_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(day) DO UPDATE SET
          summary_text=excluded.summary_text,
          event_count=excluded.event_count,
          apps_json=excluded.apps_json,
          updated_at=excluded.updated_at;
        """
        guard sqlite3_prepare_v2(db, sql, -1, &upsert, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(upsert) }
        bindText(upsert, 1, day)
        bindText(upsert, 2, summary)
        sqlite3_bind_int(upsert, 3, Int32(eventCount))
        bindText(upsert, 4, appsJson)
        sqlite3_bind_double(upsert, 5, now)
        sqlite3_bind_double(upsert, 6, now)
        sqlite3_step(upsert)
    }

    private func upsertTask(
        kind: String,
        eventId: String,
        title: String,
        source: String,
        appId: String?,
        snippet: String,
        age: Double,
        now: Double
    ) {
        let id = stableId(kind: kind, eventId: eventId, title: title)
        let sql = """
        INSERT INTO open_tasks (
          id, event_id, title, source, app_id, context_snippet, kind, staleness_hours, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          staleness_hours=excluded.staleness_hours,
          context_snippet=excluded.context_snippet,
          updated_at=excluded.updated_at
        WHERE open_tasks.status='open';
        """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, 1, id)
        bindText(stmt, 2, eventId)
        bindText(stmt, 3, String(title.prefix(160)))
        bindText(stmt, 4, source)
        bindText(stmt, 5, appId)
        bindText(stmt, 6, snippet)
        bindText(stmt, 7, kind)
        sqlite3_bind_double(stmt, 8, age)
        sqlite3_bind_double(stmt, 9, now)
        sqlite3_bind_double(stmt, 10, now)
        sqlite3_step(stmt)
    }

    private func stableId(kind: String, eventId: String, title: String) -> String {
        let raw = "\(kind):\(eventId):\(title)"
        return String(raw.utf8.reduce(into: UInt64(5381)) { $0 = (($0 << 5) &+ $0) &+ UInt64($1) }.description.prefix(16))
    }

    private func exec(_ sql: String) -> Bool {
        sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK
    }

    private func bindText(_ stmt: OpaquePointer?, _ idx: Int32, _ value: String?) {
        if let value {
            sqlite3_bind_text(stmt, idx, value, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        } else {
            sqlite3_bind_null(stmt, idx)
        }
    }

    private func columnText(_ stmt: OpaquePointer?, _ idx: Int32) -> String? {
        guard let c = sqlite3_column_text(stmt, idx) else { return nil }
        return String(cString: c)
    }
}
