# Claude Desktop and Claude Code

## Install the extension on Apple Silicon

Download [the Sutra extension](https://github.com/sdntsng/sutra/releases/download/v0.2.0/sutra-mcp-macos-arm64.mcpb).
In Claude Desktop, open **Settings → Desktop app → Extensions → Advanced settings**,
choose **Install Extension**, and select the downloaded file. It includes its own runtime.
Sutra reads the same local memory as the Mac app.

Use the steps below to run from source or to connect from Claude Code.

## 1. Build the server

```bash
cd /path/to/sutra
npm install
npm run build
```

Node 22 or later.

## 2a. Claude Code

```bash
claude mcp add sutra -- node /ABS/PATH/TO/sutra/packages/mcp/dist/index.js
```

## 2b. Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`:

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

Replace `/ABS/PATH/TO/sutra` with your clone path, then restart Claude Desktop.

If Claude Desktop cannot find `node`, use the full path from `which node` as the `command`.

## 3. Try it

- "What did I do today?"
- "Find the page I was reading about … yesterday."
- "What have I promised people this week?"
- "Is Sutra capturing right now?"

Claude picks `get_timeline`, `search_memory`, `list_open_tasks` or `memory_status`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Tools return "MCP access is switched off" | Sutra menu bar app, Settings, "Let MCP clients read memory". |
| Empty results | Ask Claude to call `memory_status`, or run `node packages/mcp/dist/index.js status`. Capture may be paused or Screen Recording not granted. |
| Server will not start | Run `node packages/mcp/dist/index.js --version` in a terminal. A native module error means `npm install` ran under a different Node version: run `npm rebuild better-sqlite3`. |
| Data is somewhere else | Set `SUTRA_DATA_DIR` in the server's `env` block to the folder that holds `memory.db`. |

No Mac app yet? `SUTRA_DATA_DIR=/tmp/sutra-demo node packages/mcp/dist/index.js seed-demo` creates sample data, and the same variable in the client config points the server at it.
