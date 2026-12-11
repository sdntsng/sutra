# sutra-mcp

MCP server for [Sutra](https://github.com/sdntsng/sutra), local-first ambient memory for your Mac. The Sutra menu bar app reads your screen and keeps the text in a SQLite file on your machine. This server lets Claude, Cursor or any MCP client search it.

It reads one local file and makes no network requests, apart from an optional Ollama server on localhost.

## Use

```bash
claude mcp add sutra -- npx -y sutra-mcp
```

Claude Desktop, Cursor and other clients:

```json
{
  "mcpServers": {
    "sutra": { "command": "npx", "args": ["-y", "sutra-mcp"] }
  }
}
```

Node 22 or later. You need the [Sutra Mac app](https://github.com/sdntsng/sutra#2-run-the-mac-app) running to have anything to search. To try the tools without it:

```bash
export SUTRA_DATA_DIR=/tmp/sutra-demo
npx -y sutra-mcp seed-demo
npx -y sutra-mcp search "pricing deck"
```

## Tools

| Tool | Use it for |
| --- | --- |
| `search_memory` | Find something you saw. Plain questions, a time window (`today`, `last 3 hours`, `2026-12-01..2026-12-05`) and an app filter. |
| `get_event` | Full text of one capture, optionally with its screenshot. |
| `get_timeline` | What you did per hour or per day, with estimated minutes per app. |
| `list_open_tasks` | Promises you typed, asks you may not have answered, meetings to follow up on. |
| `update_open_task` | Dismiss, snooze or reopen one. |
| `list_day_summaries` | One paragraph per day. |
| `embed_recent_memory` | Build a semantic index with Ollama or BYO embeddings (OpenAI, Gemini, OpenAI-compatible). Optional. |
| `sync_memory` | Run optional LLM open-loop extraction/auto-closure and sync captures to your configured memory provider (Brainy local, Mem0, Supermemory, Zep, custom). |
| `memory_status` | Is capture running, how much is stored, and which providers are configured. |

## CLI

```
sutra-mcp                  start the MCP server on stdio
sutra-mcp setup            interactive onboarding (memory provider, LLM, embeddings)
sutra-mcp providers        show configured providers (keys redacted) and check health
sutra-mcp sync             run LLM task extraction/auto-closure + memory provider sync
sutra-mcp status           what is in memory, is capture healthy
sutra-mcp search <query>   keyword search
sutra-mcp timeline [when]  activity timeline (default: today)
sutra-mcp tasks            open loops
sutra-mcp seed-demo        add two days of synthetic history
sutra-mcp clear-demo       remove it again
```

## Environment

| Variable | Default |
| --- | --- |
| `SUTRA_DATA_DIR` | `~/Library/Application Support/Sutra` |
| `SUTRA_OLLAMA_URL` | `http://127.0.0.1:11434` |
| `SUTRA_EMBED_MODEL` | `nomic-embed-text` |

## Privacy

Whatever a tool returns goes to the MCP client that called it and that client's model provider. The "Let MCP clients read memory" switch in the Mac app turns every tool off.

MIT
