import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryEngine } from "./index.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sutrana-test-"));
const dbPath = path.join(dir, "memory.db");
const engine = new MemoryEngine(dbPath);

const id = "test-event-1";
engine.insertEvents([
  {
    id,
    timestamp_start: Date.now() / 1000 - 10,
    timestamp_end: Date.now() / 1000,
    source: "screen",
    app_id: "com.apple.Safari",
    window_title: "Example Article",
    url: "https://example.com/article",
    ocr_text: "I will send the proposal on Friday",
    tags: ["test"],
  },
]);

const hits = engine.searchMemory("proposal Friday", undefined, 5);
assert.ok(hits.length >= 1, "expected FTS hit");
assert.equal(hits[0].id, id);

engine.detectOpenTasks();
const tasks = engine.listOpenTasks();
assert.ok(tasks.length >= 1, "expected commitment open task");

engine.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log("ok");
