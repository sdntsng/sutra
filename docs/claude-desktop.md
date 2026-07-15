# Claude Desktop — Sutrana MCP

1. Build the MCP server:

```bash
cd /path/to/sutrana
npm install
npm run build
```

2. Edit Claude Desktop config:

`~/Library/Application Support/Claude/claude_desktop_config.json`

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

3. Restart Claude Desktop.

4. Try: “What did I do today?” or “Search my memory for the article about …”.

Claude should call `get_timeline` or `search_memory`.
