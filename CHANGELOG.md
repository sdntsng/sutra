# Changelog

## 0.2.0

The first version meant to be used every day. v0.1 proved the pipeline; this one fixes what made it unreliable.

### Fixed

- **Search ranking was inverted.** Relevance was computed from bm25 the wrong way round, so weaker matches scored higher. Hybrid search then ranked on that.
- **Day and hour buckets used UTC.** In any timezone that is not UTC, "today" and hourly timelines were shifted (by 5h30 in India). Timelines and day summaries now use local time.
- **The inbox flooded.** Every capture that showed a commitment created its own task, and the menu bar app and the MCP server used different ids for the same task. There is now one task per loop, with ids both sides agree on.
- **Open-loop detection only looked at the last 500 captures** (about 25 minutes), so "unanswered after 4 hours" could never fire. It now scans incrementally with a shared watermark.
- **Private apps leaked when they were not frontmost.** The denylist was only checked against the front app while the whole display was captured. Private apps are now excluded from the frame itself.
- **Retention never deleted screenshots**, and only ran at launch. It now removes files, runs hourly, and screenshots have their own shorter retention.
- **Re-inserting an event corrupted the FTS index** (`INSERT OR REPLACE` skipped the delete trigger). Events are upserted.
- **Concurrent writes failed.** The app and the MCP server share one database; neither set a busy timeout.
- **OCR quality.** Frames were squeezed to 1280px wide and read with the fast recogniser, which loses small UI text. Capture now keeps up to 2560px and uses accurate recognition.
- Unknown time expressions silently fell back to "last 24 hours". They now return an error that lists the accepted forms.
- Screen changes that kept the same overall brightness pattern (switching between two similar windows) were skipped as duplicates. Window, title or URL changes now always capture.
- The MCP server created `~/Library/...` on Linux. It follows `SUTRA_DATA_DIR`, then the platform default.

### Added

- Search tab, Quit, Launch at login, "Forget" (last 15 minutes to everything) and a screenshot toggle in the menu bar app.
- The "Let MCP clients read memory" switch now does something: the server checks it on every call.
- Time on screen: unchanged screens extend the previous capture, and timelines report minutes per app.
- Natural-language search: stop words are dropped, all-terms falls back to any-term, excerpts are taken around the match, and repeated captures of one window collapse into one hit.
- MCP tools `get_event` (full text, optional screenshot), `update_open_task`, `sync_memory` and `memory_status`. Time filters accept `today`, `last 3 hours`, `2026-12-01..2026-12-05` and similar.
- Guided onboarding in both the Mac app and CLI (`sutra-mcp setup`) with shared `providers.json` (`0600` permissions):
  - Pluggable memory providers: Built-in SQLite (default), **Brainy (local)**, **Brainy Cloud (API key — coming soon)**, Mem0, Supermemory, Zep, and custom HTTP.
  - Optional open-loop LLM extraction (Ollama local or BYO OpenAI / Anthropic / Gemini / OpenAI-compatible) for who-owes-whom detection, due hints, reply drafts, and auto-closure when a thread is answered.
  - Multi-provider embeddings (Ollama, OpenAI, Gemini, OpenAI-compatible).
- CLI: `sutra-mcp setup | providers | sync | status | search | timeline | tasks | seed-demo | clear-demo`.
- Demo data, so the tools can be tried without the Mac app.
- Capture pauses when the screen is locked or the Mac is idle, and skips Chrome and Brave incognito windows.
- `sutra://event/<id>` opens a capture's screenshot.
- Tests: 43 covering the engine, providers/LLM/Brainy adapters, and the MCP server end to end over stdio. Release workflow that attaches a prebuilt `Sutra.zip`.

### Changed

- `suggest_followups` is gone; `list_open_tasks` covers it.
- `search_memory` takes `when` and `app` instead of a `filters` object with epoch seconds.
- Renamed from Sutrana to Sutra. Packages are named `sutra-memory` and `sutra-mcp`, the CLI is `sutra-mcp`, and data lives in `~/Library/Application Support/Sutra` (or `SUTRA_DATA_DIR`). Node 22 or later.
- Semantic search uses Ollama's `/api/embed`, task prefixes for nomic models, and reciprocal rank fusion.
- Day summaries are built by the MCP server only.

### Upgrading

Existing databases are migrated in place the first time the app or the server opens them. Because the app is ad-hoc signed, macOS will ask for Screen Recording again after you replace it.

## 0.1.0

Initial public preview.
