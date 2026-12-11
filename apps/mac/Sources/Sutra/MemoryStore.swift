import Foundation
import SQLite3

/// SQLite store shared with the Node MCP server (packages/memory). The schema
/// and migrations below must stay identical to `packages/memory/src/schema.ts`.
/// Used from the main actor only.
final class MemoryStore {
    private var db: OpaquePointer?

    private static let schemaVersion = 3
    private static let watermarkKey = "tasks_scan_ts"
    static let modelWatermarkKey = "mac_llm_tasks_scan_ts"

    private enum Value {
        case text(String?)
        case double(Double?)
        case int(Int)
    }

    init(database: URL? = nil) {
        if database == nil { Paths.ensureDirectories() }
        let flags = SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX
        if sqlite3_open_v2((database ?? Paths.dbPath).path, &db, flags, nil) != SQLITE_OK {
            db = nil
        }
        // The MCP server writes to the same file from another process.
        sqlite3_busy_timeout(db, 5000)
        exec("PRAGMA journal_mode=WAL;")
        exec("PRAGMA synchronous=NORMAL;")
        // Deleted captures are overwritten on disk, not just unlinked.
        exec("PRAGMA secure_delete=ON;")
    }

    func migrate() {
        exec("""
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
        """)

        let version = query("PRAGMA user_version;") { Int(sqlite3_column_int64($0, 0)) }.first ?? 0
        guard version < Self.schemaVersion else { return }
        exec("BEGIN IMMEDIATE;")
        if version < 2 {
            // v2: only re-index the FTS row when searchable text changes. Capture
            // extends timestamp_end every few seconds while the screen is static.
            exec("""
            DROP TRIGGER IF EXISTS events_au;
            CREATE TRIGGER events_au AFTER UPDATE OF ocr_text, window_title, url, transcript ON events BEGIN
              INSERT INTO events_fts(events_fts, rowid, id, ocr_text, window_title, url, transcript)
              VALUES ('delete', old.rowid, old.id, old.ocr_text, old.window_title, old.url, old.transcript);
              INSERT INTO events_fts(rowid, id, ocr_text, window_title, url, transcript)
              VALUES (new.rowid, new.id, new.ocr_text, new.window_title, new.url, new.transcript);
            END;
            """)
        }
        if version < 3 {
            let existingCols = Set(
                query("PRAGMA table_info(open_tasks);") { columnText($0, 1) ?? "" }
            )
            for col in ["counterparty", "owner", "due_hint", "suggested_reply", "extractor"] {
                if !existingCols.contains(col) {
                    exec("ALTER TABLE open_tasks ADD COLUMN \(col) TEXT;")
                }
            }
        }
        exec("PRAGMA user_version = \(Self.schemaVersion); COMMIT;")
    }

    func close() {
        if let db {
            sqlite3_close(db)
            self.db = nil
        }
    }

    // MARK: - Events

    @discardableResult
    func insert(_ event: MemoryEventRecord) -> Bool {
        let tags = (try? JSONEncoder().encode(event.tags)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
        // Upsert rather than INSERT OR REPLACE: REPLACE drops the old row
        // without firing the delete trigger and corrupts the FTS index.
        return run(
            """
            INSERT INTO events (
              id, timestamp_start, timestamp_end, source, app_id, window_title, url,
              ocr_text, tags, screenshot_path, perceptual_hash
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              timestamp_start = excluded.timestamp_start,
              timestamp_end = excluded.timestamp_end,
              source = excluded.source,
              app_id = excluded.app_id,
              window_title = excluded.window_title,
              url = excluded.url,
              ocr_text = excluded.ocr_text,
              tags = excluded.tags,
              screenshot_path = excluded.screenshot_path,
              perceptual_hash = excluded.perceptual_hash;
            """,
            [
                .text(event.id), .double(event.timestampStart), .double(event.timestampEnd),
                .text(event.source), .text(event.appId), .text(event.windowTitle), .text(event.url),
                .text(event.ocrText), .text(tags), .text(event.screenshotPath), .text(event.perceptualHash),
            ]
        )
    }

    /// The screen has not changed: the same capture is simply still on screen.
    func extendEvent(id: String, until end: Double) {
        run("UPDATE events SET timestamp_end = MAX(timestamp_end, ?) WHERE id = ?;", [.double(end), .text(id)])
    }

    func eventCount() -> Int {
        query("SELECT COUNT(*) FROM events;") { Int(sqlite3_column_int64($0, 0)) }.first ?? 0
    }

    func screenshotPath(eventId: String) -> String? {
        query("SELECT screenshot_path FROM events WHERE id = ?;", [.text(eventId)]) { columnText($0, 0) }.first
    }

    func recentCaptures(limit: Int = 100, before: CaptureHistoryRow? = nil) -> [CaptureHistoryRow] {
        let anchor = before?.event.timestampStart ?? Double.greatestFiniteMagnitude
        return query(
            """
            SELECT id, timestamp_start, timestamp_end, source, app_id, window_title, ocr_text, transcript, url, screenshot_path
            FROM events WHERE (timestamp_start, id) < (?, ?)
            ORDER BY timestamp_start DESC, id DESC LIMIT ?;
            """, [.double(anchor), .text(before?.id ?? ""), .int(limit)], readCapture
        )
    }

    func capture(id: String) -> CaptureHistoryRow? {
        query(
            """
            SELECT id, timestamp_start, timestamp_end, source, app_id, window_title, ocr_text, transcript, url, screenshot_path
            FROM events WHERE id = ?;
            """, [.text(id)], readCapture
        ).first
    }

    private func readCapture(_ stmt: OpaquePointer?) -> CaptureHistoryRow? {
        guard let id = columnText(stmt, 0) else { return nil }
        return CaptureHistoryRow(
            event: ScanEvent(
                id: id,
                timestampStart: sqlite3_column_double(stmt, 1),
                timestampEnd: sqlite3_column_double(stmt, 2),
                source: columnText(stmt, 3) ?? "screen",
                appId: columnText(stmt, 4),
                windowTitle: columnText(stmt, 5),
                ocrText: columnText(stmt, 6),
                transcript: columnText(stmt, 7),
                url: columnText(stmt, 8)
            ),
            screenshotPath: columnText(stmt, 9)
        )
    }

    // MARK: - Retention and deletion

    /// Drops events older than `days`, with their screenshots and embeddings.
    /// `screenshotDays` (when smaller) removes just the images earlier and
    /// keeps the searchable text.
    func applyRetention(days: Int, screenshotDays: Int) {
        let now = Date().timeIntervalSince1970
        if days > 0 {
            let cutoff = now - Double(days) * 86400
            let doomed = screenshotPaths(where: "timestamp_start < ?", [.double(cutoff)])
            run(
                "DELETE FROM embeddings WHERE event_id IN (SELECT id FROM events WHERE timestamp_start < ?);",
                [.double(cutoff)]
            )
            run("DELETE FROM events WHERE timestamp_start < ?;", [.double(cutoff)])
            removeFiles(doomed)
        }
        if screenshotDays > 0 && (days <= 0 || screenshotDays < days) {
            let cutoff = now - Double(screenshotDays) * 86400
            let old = screenshotPaths(where: "timestamp_start < ?", [.double(cutoff)])
            run(
                "UPDATE events SET screenshot_path = NULL WHERE timestamp_start < ? AND screenshot_path IS NOT NULL;",
                [.double(cutoff)]
            )
            removeFiles(old)
        }
    }

    /// "Forget": delete everything captured since `since` (nil = everything).
    /// Returns the number of captures removed.
    @discardableResult
    func forget(since: Double?) -> Int {
        let floor = since ?? 0
        let doomed = screenshotPaths(where: "timestamp_start >= ?", [.double(floor)])
        let before = eventCount()
        exec("BEGIN IMMEDIATE;")
        run(
            "DELETE FROM embeddings WHERE event_id IN (SELECT id FROM events WHERE timestamp_start >= ?);",
            [.double(floor)]
        )
        run(
            "DELETE FROM open_tasks WHERE event_id IN (SELECT id FROM events WHERE timestamp_start >= ?);",
            [.double(floor)]
        )
        run("DELETE FROM events WHERE timestamp_start >= ?;", [.double(floor)])
        // Summaries are derived; the MCP server rebuilds them on demand.
        exec("DELETE FROM day_summaries;")
        if since == nil {
            exec("DELETE FROM open_tasks;")
            run("DELETE FROM settings WHERE key = ?;", [.text(Self.watermarkKey)])
            run("DELETE FROM settings WHERE key = ?;", [.text(Self.modelWatermarkKey)])
        }
        exec("COMMIT;")
        removeFiles(doomed)
        // Squeeze deleted text out of the FTS segments and the WAL as well.
        exec("INSERT INTO events_fts(events_fts) VALUES('optimize');")
        exec("PRAGMA wal_checkpoint(TRUNCATE);")
        if since == nil { exec("VACUUM;") }
        return before - eventCount()
    }

    private func screenshotPaths(where clause: String, _ binds: [Value]) -> [String] {
        query(
            "SELECT screenshot_path FROM events WHERE \(clause) AND screenshot_path IS NOT NULL;",
            binds
        ) { columnText($0, 0) }
    }

    private func removeFiles(_ paths: [String]) {
        for path in paths where Paths.isScreenshot(path) {
            try? FileManager.default.removeItem(atPath: path)
        }
    }

    // MARK: - Settings (mirrored for the MCP server)

    func setting(_ key: String) -> String? {
        query("SELECT value FROM settings WHERE key = ?;", [.text(key)]) { columnText($0, 0) }.first
    }

    @discardableResult
    func setSetting(_ key: String, _ value: String) -> Bool {
        run(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value;",
            [.text(key), .text(value)]
        )
    }

    // MARK: - Open tasks

    func listOpenTasks(limit: Int = 50) -> [OpenTaskRow] {
        let now = Date().timeIntervalSince1970
        // Due snoozes come back; this is also how "wait until the thread has
        // gone cold" and "wait until the meeting is over" resolve.
        run(
            "UPDATE open_tasks SET status = 'open' WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?;",
            [.double(now)]
        )
        // A glance at the Zoom window is not a meeting.
        run(
            "UPDATE open_tasks SET status = 'expired' WHERE status = 'open' AND kind = 'meeting' AND updated_at - created_at < ?;",
            [.double(OpenLoopDetector.meetingMinSpanSeconds)]
        )
        run(
            "UPDATE open_tasks SET status = 'expired' WHERE status = 'open' AND kind != 'system' AND created_at < ?;",
            [.double(now - OpenLoopDetector.expireAfterSeconds)]
        )
        return query(
            """
            SELECT id, title, source, app_id, context_snippet, kind, created_at, status,
                   counterparty, owner, due_hint, suggested_reply, extractor, event_id
            FROM open_tasks
            WHERE status = 'open'
            ORDER BY created_at DESC
            LIMIT ?;
            """,
            [.int(limit)]
        ) { stmt in
            OpenTaskRow(
                id: columnText(stmt, 0) ?? UUID().uuidString,
                eventID: columnText(stmt, 13),
                title: columnText(stmt, 1) ?? "",
                source: columnText(stmt, 2),
                appId: columnText(stmt, 3),
                contextSnippet: columnText(stmt, 4),
                kind: columnText(stmt, 5) ?? "commitment",
                stalenessHours: max(0, (now - sqlite3_column_double(stmt, 6)) / 3600),
                status: columnText(stmt, 7) ?? "open",
                counterparty: columnText(stmt, 8),
                owner: columnText(stmt, 9),
                dueHint: columnText(stmt, 10),
                suggestedReply: columnText(stmt, 11),
                extractor: columnText(stmt, 12)
            )
        }
    }

    func dismissTask(id: String) {
        run("UPDATE open_tasks SET status = 'dismissed' WHERE id = ?;", [.text(id)])
    }

    func snoozeTask(id: String, hours: Double) {
        let until = Date().timeIntervalSince1970 + hours * 3600
        run("UPDATE open_tasks SET status = 'snoozed', snoozed_until = ? WHERE id = ?;", [.double(until), .text(id)])
    }

    func ensureWelcomeTask() {
        let count = query("SELECT COUNT(*) FROM open_tasks;") { Int(sqlite3_column_int64($0, 0)) }.first ?? 0
        guard count == 0 else { return }
        let now = Date().timeIntervalSince1970
        run(
            """
            INSERT INTO open_tasks (id, title, source, app_id, context_snippet, kind, staleness_hours, status, created_at, updated_at)
            VALUES (?, 'Welcome to Sutra', 'system', 'sutra',
                    'Capture is ready. Commitments, unanswered asks and meetings to follow up on will appear here.',
                    'system', 0, 'open', ?, ?);
            """,
            [.text(UUID().uuidString), .double(now), .double(now)]
        )
    }

    /// Scan events captured since the last scan (by either process) for open loops.
    func detectOpenTasks(lookbackHours: Double = 72) -> String? {
        let now = Date().timeIntervalSince1970
        let watermark = setting(Self.watermarkKey).flatMap { Double($0) } ?? 0
        let since = max(now - lookbackHours * 3600, watermark)

        let events = query(
            """
            SELECT id, timestamp_start, timestamp_end, source, app_id, window_title, ocr_text, transcript, url
            FROM events
            WHERE timestamp_start > ?
            ORDER BY timestamp_start ASC;
            """,
            [.double(since)]
        ) { stmt -> ScanEvent? in
            guard let id = columnText(stmt, 0) else { return nil }
            return ScanEvent(
                id: id,
                timestampStart: sqlite3_column_double(stmt, 1),
                timestampEnd: sqlite3_column_double(stmt, 2),
                source: columnText(stmt, 3) ?? "screen",
                appId: columnText(stmt, 4),
                windowTitle: columnText(stmt, 5),
                ocrText: columnText(stmt, 6),
                transcript: columnText(stmt, 7),
                url: columnText(stmt, 8)
            )
        }
        guard let latest = events.last?.timestampStart else { return nil }

        guard exec("BEGIN IMMEDIATE;") else { return "Could not start the rules database update" }
        var committed = false
        defer { if !committed { exec("ROLLBACK;") } }
        var added = 0
        var matches = 0
        for event in events {
            let seenEnd = max(event.timestampEnd, event.timestampStart)
            for candidate in OpenLoopDetector.candidates(for: event) {
                matches += 1
                guard run(
                    """
                    INSERT INTO open_tasks (
                      id, event_id, title, source, app_id, context_snippet, kind,
                      staleness_hours, status, snoozed_until, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
                    ON CONFLICT(id) DO NOTHING;
                    """,
                    [
                        .text(candidate.id), .text(event.id), .text(candidate.title), .text(event.source),
                        .text(event.appId), .text(candidate.snippet), .text(candidate.kind),
                        .text(candidate.holdUntil == nil ? "open" : "snoozed"), .double(candidate.holdUntil),
                        .double(event.timestampStart), .double(seenEnd),
                    ]
                ) else { return "Could not write a rule match" }
                if sqlite3_changes(db) > 0 {
                    added += 1
                    continue
                }
                // Seen again. For meetings keep pushing "it's over" out while
                // the detector, not the user, is the one holding the task back.
                guard run(
                    """
                    UPDATE open_tasks SET
                      updated_at = MAX(updated_at, ?),
                      event_id = ?,
                      snoozed_until = CASE
                        WHEN kind = 'meeting' AND status = 'snoozed' AND snoozed_until IS NOT NULL
                          THEN MAX(snoozed_until, ?)
                        ELSE snoozed_until
                      END
                    WHERE id = ? AND status IN ('open', 'snoozed');
                    """,
                    [.double(seenEnd), .text(event.id), .double(candidate.holdUntil ?? 0), .text(candidate.id)]
                ) else { return "Could not update a repeated rule match" }
            }
        }
        guard setSetting(Self.watermarkKey, String(latest)), exec("COMMIT;") else {
            return "Could not commit the rules scan"
        }
        committed = true
        return "\(events.count) captures checked, \(matches) rule matches, \(added) new tasks (including held tasks)"
    }

    // MARK: - Model analysis

    func modelCaptures(since: Double) -> [ScanEvent] {
        query(
            """
            SELECT id, timestamp_start, timestamp_end, source, app_id, window_title, ocr_text, transcript, url, screenshot_path
            FROM events WHERE timestamp_start > ? AND source IN ('screen', 'browser', 'chat', 'call')
            ORDER BY timestamp_start ASC, id ASC LIMIT 120;
            """, [.double(since)], readCapture
        ).map(\.event)
    }

    func modelTasks(for event: ScanEvent, since: Double) -> [LLMAnalysis.Existing] {
        query(
            """
            SELECT t.id, t.title
            FROM open_tasks t JOIN events e ON e.id = t.event_id
            WHERE t.status IN ('open', 'snoozed') AND t.kind != 'system'
              AND e.app_id = ? AND lower(trim(e.window_title)) = lower(trim(?))
              AND coalesce(e.url, '') = coalesce(?, '') AND e.timestamp_start <= ?
              AND t.created_at >= ? AND t.updated_at <= ?
            ORDER BY t.updated_at DESC LIMIT 12;
            """,
            [.text(event.appId), .text(event.windowTitle), .text(event.url), .double(event.timestampStart),
             .double(since), .double(event.timestampEnd)]
        ) { stmt in
            guard let id = columnText(stmt, 0), let title = columnText(stmt, 1) else { return nil }
            return LLMAnalysis.Existing(id: id, title: title)
        }
    }

    func applyModelResult(_ result: LLMAnalysis.Result, to event: ScanEvent,
                          existing: [LLMAnalysis.Existing]) -> (created: Int, closed: Int)? {
        guard exec("BEGIN IMMEDIATE;") else { return nil }
        var committed = false
        defer { if !committed { exec("ROLLBACK;") } }
        guard capture(id: event.id) != nil else { return nil }
        let existingIDs = Set(existing.map(\.id))
        let latestText = OpenLoopDetector.clip(event.ocrText ?? "", Int.max).lowercased()
        var closed = 0
        var added = 0
        for closure in result.closures.prefix(12) where existingIDs.contains(closure.id) {
            let evidence = OpenLoopDetector.clip(closure.evidence, Int.max).lowercased()
            guard evidence.count >= 10, latestText.contains(evidence) else { continue }
            guard run("""
                UPDATE open_tasks SET status = 'dismissed', updated_at = ?
                WHERE id = ? AND status IN ('open', 'snoozed') AND updated_at <= ?;
                """, [.double(event.timestampEnd), .text(closure.id), .double(event.timestampEnd)])
            else { return nil }
            closed += Int(sqlite3_changes(db))
        }
        for task in result.tasks.prefix(5) {
            let title = OpenLoopDetector.clip(task.title, 160)
            guard title.count >= 4, let owner = task.owner, ["me", "them"].contains(owner) else { continue }
            let kind = owner == "them" ? "waiting" : (task.kind == "unanswered" ? "unanswered" : "commitment")
            let person = task.counterparty.map { OpenLoopDetector.clip($0, 80) }
            let key = "llm|\(kind)|\(OpenLoopDetector.normalizeKey(title, max: 70))|\(OpenLoopDetector.normalizeKey(person ?? "", max: 30))"
            let relatedID = task.existing_task_id.flatMap { existingIDs.contains($0) ? $0 : nil }
            let id = relatedID ?? OpenLoopDetector.taskId(forKey: key)
            let values: [Value] = [
                .text(title), .text(task.context_snippet.map { OpenLoopDetector.clip($0, 200) }),
                .text(person), .text(owner), .text(task.due_hint.map { OpenLoopDetector.clip($0, 60) }),
                .text(task.suggested_reply.map { OpenLoopDetector.clip($0, 280) }),
            ]
            if relatedID != nil {
                guard run("""
                    UPDATE open_tasks SET title = ?, context_snippet = coalesce(?, context_snippet),
                      counterparty = ?, owner = ?, due_hint = ?, suggested_reply = ?, extractor = 'llm',
                      updated_at = max(updated_at, ?)
                    WHERE id = ? AND status IN ('open', 'snoozed') AND updated_at <= ?;
                    """, values + [.double(event.timestampEnd), .text(id), .double(event.timestampEnd)])
                else { return nil }
            } else {
                guard run("""
                    INSERT INTO open_tasks (title, context_snippet, counterparty, owner, due_hint, suggested_reply,
                      id, event_id, source, app_id, kind, staleness_hours, status, created_at, updated_at, extractor)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'open', ?, ?, 'llm')
                    ON CONFLICT(id) DO NOTHING;
                    """, values + [.text(id), .text(event.id), .text(event.source), .text(event.appId), .text(kind),
                                   .double(event.timestampStart), .double(event.timestampEnd)])
                else { return nil }
                added += Int(sqlite3_changes(db))
            }
        }
        guard exec("COMMIT;") else { return nil }
        committed = true
        return (added, closed)
    }

    // MARK: - Search

    /// Keyword search for the menu-bar Search tab. Mirrors `searchKeyword` in
    /// packages/memory/src/search.ts (all words first, then any word).
    func search(_ text: String, limit: Int = 30) -> [SearchHitRow] {
        var seen = Set<String>()
        let terms = text.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty && seen.insert($0).inserted }
        guard !terms.isEmpty else { return [] }

        func runMatch(_ joiner: String) -> [SearchHitRow] {
            let match = terms.map { "\"\($0)\"*" }.joined(separator: " \(joiner) ")
            return query(
                """
                SELECT e.id, e.timestamp_start, e.app_id, e.window_title,
                       snippet(events_fts, -1, '', '', ' … ', 32) AS snip,
                       e.screenshot_path
                FROM events_fts
                JOIN events e ON e.rowid = events_fts.rowid
                WHERE events_fts MATCH ?
                ORDER BY bm25(events_fts, 0.0, 1.0, 10.0, 5.0, 1.0)
                LIMIT ?;
                """,
                [.text(match), .int(limit * 6)]
            ) { stmt -> SearchHitRow? in
                guard let id = columnText(stmt, 0) else { return nil }
                let snippet = (columnText(stmt, 4) ?? "")
                    .split(whereSeparator: { $0.isWhitespace })
                    .joined(separator: " ")
                return SearchHitRow(
                    id: id,
                    timestamp: sqlite3_column_double(stmt, 1),
                    appId: columnText(stmt, 2),
                    windowTitle: columnText(stmt, 3),
                    excerpt: snippet,
                    screenshotPath: columnText(stmt, 5),
                    similarCount: 0
                )
            }
        }

        var rows = runMatch("AND")
        if rows.count < limit && terms.count > 1 {
            let have = Set(rows.map(\.id))
            rows += runMatch("OR").filter { !have.contains($0.id) }
        }

        // One row per window per sitting; a static screen is captured many times.
        var kept: [SearchHitRow] = []
        for row in rows {
            if let index = kept.firstIndex(where: {
                $0.appId == row.appId && $0.windowTitle == row.windowTitle
                    && abs($0.timestamp - row.timestamp) < 1800
            }) {
                kept[index].similarCount += 1
            } else if kept.count < limit {
                kept.append(row)
            }
        }
        return kept
    }

    // MARK: - SQLite plumbing

    @discardableResult
    private func exec(_ sql: String) -> Bool {
        sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK
    }

    @discardableResult
    private func run(_ sql: String, _ binds: [Value] = []) -> Bool {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return false }
        defer { sqlite3_finalize(stmt) }
        bind(stmt, binds)
        return sqlite3_step(stmt) == SQLITE_DONE
    }

    private func query<T>(_ sql: String, _ binds: [Value] = [], _ map: (OpaquePointer?) -> T?) -> [T] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        bind(stmt, binds)
        var rows: [T] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            if let row = map(stmt) { rows.append(row) }
        }
        return rows
    }

    private func bind(_ stmt: OpaquePointer?, _ values: [Value]) {
        // SQLITE_TRANSIENT: SQLite copies the string before the call returns.
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (offset, value) in values.enumerated() {
            let index = Int32(offset + 1)
            switch value {
            case .text(let text?):
                sqlite3_bind_text(stmt, index, text, -1, transient)
            case .double(let number?):
                sqlite3_bind_double(stmt, index, number)
            case .int(let number):
                sqlite3_bind_int64(stmt, index, Int64(number))
            case .text(nil), .double(nil):
                sqlite3_bind_null(stmt, index)
            }
        }
    }

    private func columnText(_ stmt: OpaquePointer?, _ idx: Int32) -> String? {
        guard let c = sqlite3_column_text(stmt, idx) else { return nil }
        return String(cString: c)
    }
}
