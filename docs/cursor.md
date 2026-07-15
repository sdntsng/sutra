# Cursor — Sutrana MCP

1. Build:

```bash
cd /path/to/sutrana
npm install
npm run build
```

2. Add to Cursor MCP settings (UI or `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "sutrana": {
      "command": "node",
      "args": [
        "/ABS/PATH/TO/sutrana/packages/mcp/dist/index.js"
      ]
    }
  }
}
```

Replace `/ABS/PATH/TO/sutrana` with your clone path.

3. Enable the server and ask Cursor about your recent screen activity via the Sutrana tools.

## Optional hybrid search

Run [Ollama](https://ollama.com) with an embedding model:

```bash
ollama pull nomic-embed-text
```

Then use `embed_recent_memory` and `search_memory` with `hybrid: true`.
