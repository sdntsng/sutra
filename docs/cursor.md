# Cursor and other MCP clients

## 1. Build the server

```bash
cd /path/to/sutra
npm install
npm run build
```

Node 22 or later.

## 2. Add the server

Cursor: Settings, MCP, or edit `~/.cursor/mcp.json`:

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

Replace `/ABS/PATH/TO/sutra` with your clone path. Any client that speaks MCP over stdio (Windsurf, Zed, VS Code, Codex CLI) takes the same command and argument.

## 3. Use it

Ask about your recent screen activity: "what was the error I saw in the terminal an hour ago", "which PR was I reviewing this morning".

## Optional: semantic search

Run [Ollama](https://ollama.com) with an embedding model:

```bash
ollama pull nomic-embed-text
```

Ask the client to run `embed_recent_memory`. From then on `search_memory` blends keyword and semantic matches. Set `SUTRA_OLLAMA_URL` or `SUTRA_EMBED_MODEL` in the server's `env` block to change the endpoint or model.

## Environment

| Variable | Default |
| --- | --- |
| `SUTRA_DATA_DIR` | `~/Library/Application Support/Sutra` |
| `SUTRA_OLLAMA_URL` | `http://127.0.0.1:11434` |
| `SUTRA_EMBED_MODEL` | `nomic-embed-text` |

Troubleshooting is in [claude-desktop.md](claude-desktop.md#troubleshooting).
