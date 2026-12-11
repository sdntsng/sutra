# sutra-memory

The storage and retrieval engine behind [Sutra](https://github.com/sdntsng/sutra): one SQLite file with an FTS5 index, shared with the Sutra Mac app.

Most people want [`sutra-mcp`](https://www.npmjs.com/package/sutra-mcp), which wraps this in an MCP server. Use this package directly to read Sutra's memory from your own Node code.

```ts
import { MemoryEngine, parseWhen } from "sutra-memory";

const memory = MemoryEngine.default(); // ~/Library/Application Support/Sutra, or SUTRA_DATA_DIR

const hits = memory.searchMemory("pricing deck", undefined, 5);
const { start, end } = parseWhen("yesterday");
const hours = memory.timeline(start, end, "hour");
const loops = memory.listOpenTasks(20);

memory.close();
```

What it does:

- Keyword search over screen text, window titles and URLs, with repeated captures of one window collapsed into one hit
- Timeline per hour or day in local time, with estimated minutes per app
- Open-loop detection by rule: commitments, unanswered asks, meetings to follow up on
- Day summaries
- Optional semantic search through a local Ollama embedding model, blended with keyword results

Node 22 or later. MIT.
