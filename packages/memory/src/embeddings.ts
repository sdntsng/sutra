import type Database from "better-sqlite3";
import type { MemoryHit, SearchFilters } from "./types.js";
import { searchKeyword } from "./search.js";

const DEFAULT_OLLAMA = process.env.SUTRANA_OLLAMA_URL ?? "http://127.0.0.1:11434";
const DEFAULT_MODEL = process.env.SUTRANA_EMBED_MODEL ?? "nomic-embed-text";

export function float32ToBuffer(values: number[]): Buffer {
  const buf = Buffer.alloc(values.length * 4);
  for (let i = 0; i < values.length; i++) buf.writeFloatLE(values[i]!, i * 4);
  return buf;
}

export function bufferToFloat32(buf: Buffer): number[] {
  const out: number[] = [];
  for (let i = 0; i + 4 <= buf.length; i += 4) out.push(buf.readFloatLE(i));
  return out;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

export async function embedText(
  text: string,
  opts?: { baseUrl?: string; model?: string }
): Promise<number[] | null> {
  const baseUrl = opts?.baseUrl ?? DEFAULT_OLLAMA;
  const model = opts?.model ?? DEFAULT_MODEL;
  const trimmed = text.trim();
  if (!trimmed) return null;

  try {
    const res = await fetch(`${baseUrl}/api/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: trimmed.slice(0, 8000) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { embedding?: number[] };
    if (!Array.isArray(data.embedding) || data.embedding.length === 0) return null;
    return data.embedding;
  } catch {
    return null;
  }
}

export async function upsertEventEmbedding(
  db: Database.Database,
  eventId: string,
  text: string,
  opts?: { baseUrl?: string; model?: string }
): Promise<boolean> {
  const vector = await embedText(text, opts);
  if (!vector) return false;
  const model = opts?.model ?? DEFAULT_MODEL;
  db.prepare(
    `
    INSERT INTO embeddings (event_id, model, dim, vector)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(event_id) DO UPDATE SET
      model = excluded.model,
      dim = excluded.dim,
      vector = excluded.vector,
      created_at = unixepoch('now')
  `
  ).run(eventId, model, vector.length, float32ToBuffer(vector));
  return true;
}

export async function searchSemantic(
  db: Database.Database,
  query: string,
  filters?: SearchFilters,
  limit = 20,
  opts?: { baseUrl?: string; model?: string }
): Promise<MemoryHit[] | null> {
  const qVec = await embedText(query, opts);
  if (!qVec) return null;

  const where = ["1=1"];
  const params: unknown[] = [];
  if (filters?.time_range?.start != null) {
    where.push("e.timestamp_start >= ?");
    params.push(filters.time_range.start);
  }
  if (filters?.time_range?.end != null) {
    where.push("e.timestamp_start <= ?");
    params.push(filters.time_range.end);
  }
  if (filters?.source) {
    where.push("e.source = ?");
    params.push(filters.source);
  }
  if (filters?.app) {
    where.push("e.app_id LIKE ?");
    params.push(`%${filters.app}%`);
  }

  const rows = db
    .prepare(
      `
      SELECT
        e.id, e.timestamp_start, e.source, e.app_id, e.window_title, e.url,
        e.ocr_text, e.transcript, emb.vector
      FROM embeddings emb
      JOIN events e ON e.id = emb.event_id
      WHERE ${where.join(" AND ")}
    `
    )
    .all(...params) as Array<Record<string, unknown>>;

  const scored = rows
    .map((row) => {
      const vec = bufferToFloat32(row.vector as Buffer);
      const score = cosineSimilarity(qVec, vec);
      const ts = Number(row.timestamp_start);
      const text =
        (row.ocr_text as string) ||
        (row.transcript as string) ||
        (row.window_title as string) ||
        "";
      return {
        id: String(row.id),
        excerpt: text.replace(/\s+/g, " ").trim().slice(0, 240),
        timestamp: ts,
        source: String(row.source),
        app_id: (row.app_id as string | null) ?? null,
        window_title: (row.window_title as string | null) ?? null,
        url: (row.url as string | null) ?? null,
        relevance_score: score,
        jump_link: `sutrana://event/${row.id}?t=${Math.floor(ts)}`,
      } satisfies MemoryHit;
    })
    .filter((h) => h.relevance_score > 0.2)
    .sort((a, b) => b.relevance_score - a.relevance_score)
    .slice(0, Math.max(1, Math.min(limit, 100)));

  return scored;
}

export async function hybridSearch(
  db: Database.Database,
  query: string,
  filters?: SearchFilters,
  limit = 20,
  opts?: { baseUrl?: string; model?: string }
): Promise<{ hits: MemoryHit[]; mode: "hybrid" | "keyword" }> {
  const keyword = searchKeyword(db, query, filters, limit);
  const semantic = await searchSemantic(db, query, filters, limit, opts);

  if (!semantic || semantic.length === 0) {
    return { hits: keyword, mode: "keyword" };
  }

  const byId = new Map<string, MemoryHit>();
  for (const hit of keyword) {
    byId.set(hit.id, { ...hit, relevance_score: hit.relevance_score * 0.45 });
  }
  for (const hit of semantic) {
    const existing = byId.get(hit.id);
    if (existing) {
      existing.relevance_score += hit.relevance_score * 0.55;
    } else {
      byId.set(hit.id, { ...hit, relevance_score: hit.relevance_score * 0.55 });
    }
  }

  const hits = [...byId.values()]
    .sort((a, b) => b.relevance_score - a.relevance_score)
    .slice(0, Math.max(1, Math.min(limit, 100)));

  return { hits, mode: "hybrid" };
}

export async function embedMissingEvents(
  db: Database.Database,
  limit = 50,
  opts?: { baseUrl?: string; model?: string }
): Promise<number> {
  const rows = db
    .prepare(
      `
      SELECT e.id, e.ocr_text, e.window_title, e.transcript
      FROM events e
      LEFT JOIN embeddings emb ON emb.event_id = e.id
      WHERE emb.event_id IS NULL
        AND (
          (e.ocr_text IS NOT NULL AND length(e.ocr_text) > 20)
          OR (e.transcript IS NOT NULL AND length(e.transcript) > 20)
        )
      ORDER BY e.timestamp_start DESC
      LIMIT ?
    `
    )
    .all(limit) as Array<{
    id: string;
    ocr_text: string | null;
    window_title: string | null;
    transcript: string | null;
  }>;

  let n = 0;
  for (const row of rows) {
    const text = [row.window_title, row.ocr_text, row.transcript]
      .filter(Boolean)
      .join("\n");
    if (await upsertEventEmbedding(db, row.id, text, opts)) n += 1;
  }
  return n;
}
