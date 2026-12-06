# Sutra

Local-first ambient memory for your Mac. Sutra reads your screen every few seconds, keeps the text in a SQLite file on your machine, and lets Claude, Cursor or any MCP client search it.

[![CI](https://github.com/sdntsng/sutra/actions/workflows/ci.yml/badge.svg)](https://github.com/sdntsng/sutra/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> **Status:** v0.2, public preview. Apple Silicon, macOS 14 or later. The app is not notarized yet, so macOS will ask you to confirm the first launch.

## What you can ask

Once an MCP client is connected:

- "What was that article I was reading about SQLite ranking yesterday?"
- "What did I work on today? Roughly how long in each app?"
- "What did I tell people I'd send this week?"
- "Show me the Slack thread where pricing came up."

## What is in the box

| Part | What it does |
| --- | --- |
| **Menu bar app** (`apps/mac`, Swift) | Captures the focused display, runs Apple Vision OCR on device, stores text and an optional screenshot. Inbox of open loops, search, pause, forget, quit. |
| **Memory engine** (`packages/memory`) | SQLite + FTS5. Search, timeline with time per app, open-loop detection, day summaries, optional Ollama embeddings. |
| **MCP server** (`packages/mcp`) | Eight tools over stdio, plus a small CLI. |

Everything lives in `~/Library/Application Support/Sutra/`. Sutra makes no network requests of its own. The only optional one is to an Ollama server on localhost.

## Quick start

### 1. Try it in a minute, no Mac app needed

This seeds two days of synthetic history so you can see the tools work. It runs on macOS and Linux with Node 22 or later.

```bash
git clone https://github.com/sdntsng/sutra.git
cd sutra
npm install
npm run build

export SUTRA_DATA_DIR=/tmp/sutra-demo   # keep demo data away from real data
npm run demo
npm run mcp -- search "pricing deck"
npm run mcp -- timeline yesterday
npm run mcp -- tasks
```

### 2. Run the Mac app

**Download:** grab `Sutra.zip` from the [latest release](https://github.com/sdntsng/sutra/releases/latest), unzip, move `Sutra.app` to Applications. It is ad-hoc signed, so clear the quarantine flag once:

```bash
xattr -dr com.apple.quarantine /Applications/Sutra.app
open /Applications/Sutra.app
```

**Or build it.** You need full Xcode, not only the Command Line Tools.

```bash
cd apps/mac
./Scripts/build-app.sh --install
```

Click the brain icon in the menu bar, open **Permissions**, and grant **Screen Recording**. macOS may ask you to quit and reopen the app. Accessibility and Automation are optional and only improve window titles and browser URLs.

### 3. Connect an MCP client

Build the server once (`npm install && npm run build` in the repo root), then point your client at it.

**Claude Code**

```bash
claude mcp add sutra -- node /ABS/PATH/TO/sutra/packages/mcp/dist/index.js
```

**Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json`) and **Cursor** (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "sutra": {
      "command": "node",
      "args": ["/ABS/PATH/TO/sutra/packages/mcp/dist/index.js"]
    }
  }
}
```

More detail in [docs/claude-desktop.md](docs/claude-desktop.md) and [docs/cursor.md](docs/cursor.md).

## MCP tools

| Tool | Use it for |
| --- | --- |
| `search_memory` | Find something you saw. Takes plain questions, a time window (`today`, `last 3 hours`, `2026-12-01..2026-12-05`) and an app filter. |
| `get_event` | Read the full text of one capture, optionally with its screenshot. |
| `get_timeline` | What you did, per hour or per day, with estimated minutes per app. |
| `list_open_tasks` | Open loops: promises you typed, asks you may not have answered, meetings to follow up on. |
| `update_open_task` | Dismiss, snooze or reopen one of those. |
| `list_day_summaries` | One paragraph per day. |
| `embed_recent_memory` | Build a local semantic index with Ollama. Optional. |
| `memory_status` | Is capture running, how much is stored, is semantic search set up. |

All times are in your local timezone.

### Optional: semantic search

Keyword search works out of the box. To also match by meaning, run [Ollama](https://ollama.com) locally:

```bash
ollama pull nomic-embed-text
```

Then ask your client to run `embed_recent_memory`. After that `search_memory` blends keyword and semantic results on its own.

## Privacy

Sutra records your screen. Treat the data folder like a diary.

- **Local only.** No account, no telemetry, no cloud. Text and screenshots stay in the data folder.
- **Your MCP client is the exit.** When Claude or Cursor calls a tool, the results go to that client and its model provider. Turn off "Let MCP clients read memory" in Settings and every tool returns nothing, even for clients already connected.
- **Private apps are cut out of the frame**, including when they sit behind another window. Password managers are on the list by default. Add your own in Settings.
- **Incognito windows** in Chrome and Brave are skipped. Safari, Arc and Firefox do not expose private mode, so pause capture or add them to the private list when you need to.
- **Pause** from the menu bar at any time. Capture also stops when the screen is locked or you have been idle for five minutes.
- **Forget** the last 15 minutes, hour, day or everything from Settings.
- **Retention.** Text is kept 90 days and screenshots 14 days by default. Both are adjustable, and screenshots can be turned off.
- The database is not encrypted at rest. Use FileVault.

Report security issues privately: see [SECURITY.md](SECURITY.md).

## How it works

1. Every few seconds the app checks the frontmost app, window title and browser URL.
2. It captures the focused display with ScreenCaptureKit. If the frame is the same screen as before, it only extends the previous capture, which is how time on screen is measured.
3. Apple Vision reads the text on device. The text goes into SQLite with an FTS5 index.
4. Open loops are found with plain rules, no model: first-person commitments ("I'll send…") in chat, mail and docs, unanswered asks in chat and mail after four hours, and meetings an hour after they end.
5. The MCP server reads the same SQLite file.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `SUTRA_DATA_DIR` | `~/Library/Application Support/Sutra` | Folder that holds `memory.db` and `screenshots/`. Set it for both the app and the server if you move it. |
| `SUTRA_OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama for optional embeddings. |
| `SUTRA_EMBED_MODEL` | `nomic-embed-text` | Embedding model. |

## Known limits

- macOS shows a screen recording indicator while Sutra runs, and recent versions ask you to re-confirm the permission from time to time.
- Rebuilding the app changes its ad-hoc signature, so macOS asks for Screen Recording again.
- OCR text has small errors. Search is tolerant, quotes are not exact.
- Open loops are heuristics. Expect misses and a few false alarms.
- One display at a time (the one with keyboard focus). No audio.

## Development

```bash
npm install
npm test          # builds, then runs the engine tests and the MCP end-to-end tests
npm run typecheck
cd apps/mac && swift build   # Mac only
```

- Open pull requests against **`dev`**. **`main`** is releases.
- The Swift app and the Node engine share one schema and one set of open-loop rules. If you change either, change both: `apps/mac/Sources/Sutra/MemoryStore.swift` and `OpenLoopDetector.swift` mirror `packages/memory/src/schema.ts` and `open-tasks.ts`.

See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## Roadmap

- Signed and notarized `.dmg`
- `npx sutra-mcp` from npm, and a listing in the MCP registry
- Better open-loop detection with an optional local model
- Meeting audio transcripts, opt-in

## License

MIT
