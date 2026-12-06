import type Database from "better-sqlite3";
import { appName } from "./apps.js";
import {
  collapseHits,
  excerptFrom,
  filterClauses,
  jumpLink,
  searchKeyword,
} from "./search.js";
import { formatLocal } from "./time.js";
import type { MemoryHit, SearchFilters } from "./types.js";

/**
 * Optional semantic search through a local Ollama server. Nothing here runs
 * unless the user has Ollama up; every call degrades to "not available".
 */

export interface EmbedOptions {
  baseUrl?: string;
  model?: string;
}

const ollamaUrl = () =>
  (process.env.SUTRA_OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
const embedModel = () => process.env.SUTRA_EMBED_MODEL ?? "nomic-embed-text";

/** Newest embeddings considered per semantic query (brute-force cosine). */
const MAX_CANDIDATES = 20_000;
const MIN_COSINE = 0.3;
const RRF_K = 60;

export function float32ToBuffer(values: ArrayLike<number>): Buffer {
  const arr = Float32Array.from(values);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

export function bufferToFloat32(buf: Buffer): Float32Array {
  // Copy: SQLite blobs are not guaranteed to be 4-byte aligned.
  const out = new Float32Array(Math.floor(buf.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** nomic-embed models are trained with task prefixes; using them matters. */
function withTaskPrefix(text: string, model: string, kind: "query" | "document"): string {
  if (!model.includes("nomic-embed")) return text;
  return `${kind === "query" ? "search_query" : "search_document"}: ${text}`;
}

async function postJson(url: string, body: unknown, timeoutMs: number): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function embedText(
  text: string,
  opts?: EmbedOptions & { kind?: "query" | "document" }
): Promise<number[] | null> {
  const baseUrl = (opts?.baseUrl ?? ollamaUrl()).replace(/\/+$/, "");
  const model = opts?.model ?? embedModel();
  const trimmed = text.trim();
  if (!trimmed) return null;
  const input = withTaskPrefix(trimmed.slice(0, 8000), model, opts?.kind ?? "document");

  // Current Ollama API first, then the legacy endpoint for older servers.
  const modern = (await postJson(`${baseUrl}/api/embed`, { model, input }, 30_000)) as {
    embeddings?: number[][];
  } | null;
  const vec = modern?.embeddings?.[0];
  if (Array.isArray(vec) && vec.length > 0) return vec;

  const legacy = (await postJson(
    `${baseUrl}/api/embeddings`,
    { model, prompt: input },
    30_000
  )) as { embedding?: number[] } | null;
  if (Array.isArray(legacy?.embedding) && legacy.embedding.length > 0) return legacy.embedding;
  return null;
}

export async function ollamaAvailable(baseUrl = ollamaUrl()): Promise<boolean> {
  try {
    const res = await fetch(`${baseUrl}/api/version`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

export function embeddingStatus(db: Database.Database): {
  model: string;
  embedded: number;
  pending: number;
} {
  const model = embedModel();
  const embedded = (
    db.prepare(`SELECT COUNT(*) AS n FROM embeddings WHERE model = ?`).get(model) as { n: number }
  ).n;
  const pending = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM events e
         LEFT JOIN embeddings emb ON emb.event_id = e.id AND emb.model = ?
         WHERE emb.event_id IS NULL AND ${EMBEDDABLE}`
      )
      .get(model) as { n: number }
  ).n;
  return { model, embedded, pending };
}

const EMBEDDABLE = `(
  (e.ocr_text IS NOT NULL AND length(e.ocr_text) > 20)
  OR (e.transcript IS NOT NULL AND length(e.transcript) > 20)
)`;

export async function upsertEventEmbedding(
  db: Database.Database,
  eventId: string,
  text: string,
  opts?: EmbedOptions
): Promise<boolean> {
  const vector = await embedText(text, { ...opts, kind: "document" });
  if (!vector) return false;
  const model = opts?.model ?? embedModel();
  db.prepare(
    `
    INSERT INTO embeddings (event_id, model, dim, vector, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(event_id) DO UPDATE SET
      model = excluded.model,
      dim = excluded.dim,
      vector = excluded.vector,
      created_at = excluded.created_at
  `
  ).run(eventId, model, vector.length, float32ToBuffer(vector), Date.now() / 1000);
  return true;
}

export async function searchSemantic(
  db: Database.Database,
  query: string,
  filters?: SearchFilters,
  limit = 20,
  opts?: EmbedOptions
): Promise<MemoryHit[] | null> {
  const model = opts?.model ?? embedModel();
  // Skip the network round-trip entirely when nothing has been embedded.
  const any = db.prepare(`SELECT 1 FROM embeddings WHERE model = ? LIMIT 1`).get(model);
  if (!any) return null;

  const qVec = await embedText(query, { ...opts, kind: "query" });
  if (!qVec) return null;

  const { where, params } = filterClauses(filters, "e");
  const rows = db
    .prepare(
      `
      SELECT
        e.id, e.timestamp_start, e.source, e.app_id, e.window_title, e.url,
        e.ocr_text, e.transcript, emb.vector
      FROM embeddings emb
      JOIN events e ON e.id = emb.event_id
      WHERE ${["emb.model = ?", "emb.dim = ?", ...where].join(" AND ")}
      ORDER BY e.timestamp_start DESC
      LIMIT ?
    `
    )
    .iterate(model, qVec.length, ...params, MAX_CANDIDATES) as IterableIterator<
    Record<string, unknown>
  >;

  const scored: MemoryHit[] = [];
  for (const row of rows) {
    const score = cosineSimilarity(qVec, bufferToFloat32(row.vector as Buffer));
    if (score < MIN_COSINE) continue;
    const ts = Number(row.timestamp_start);
    scored.push({
      id: String(row.id),
      excerpt: excerptFrom(
        (row.ocr_text as string) || (row.transcript as string) || (row.window_title as string)
      ),
      timestamp: ts,
      time_local: formatLocal(ts),
      source: String(row.source),
      app_id: (row.app_id as string | null) ?? null,
      app_name: appName(row.app_id as string | null),
      window_title: (row.window_title as string | null) ?? null,
      url: (row.url as string | null) ?? null,
      relevance_score: Number(score.toFixed(4)),
      similar_count: 0,
      jump_link: jumpLink(String(row.id)),
    });
  }

  scored.sort((a, b) => b.relevance_score - a.relevance_score);
  return collapseHits(scored, Math.max(1, Math.min(limit, 100)));
}

/**
 * Keyword + semantic, merged with reciprocal rank fusion (bm25 scores and
 * cosine similarities are not on comparable scales, ranks are).
 */
export async function hybridSearch(
  db: Database.Database,
  query: string,
  filters?: SearchFilters,
  limit = 20,
  opts?: EmbedOptions
): Promise<{ hits: MemoryHit[]; mode: "hybrid" | "keyword" }> {
  const keyword = searchKeyword(db, query, filters, limit);
  const semantic = await searchSemantic(db, query, filters, limit, opts);
  if (!semantic || semantic.length === 0) return { hits: keyword, mode: "keyword" };

  const fused = new Map<string, { hit: MemoryHit; score: number }>();
  const add = (list: MemoryHit[], preferExcerpt: boolean) =>
    list.forEach((hit, i) => {
      const entry = fused.get(hit.id);
      const score = 1 / (RRF_K + i + 1);
      if (entry) {
        entry.score += score;
        if (preferExcerpt) entry.hit = { ...hit };
      } else {
        fused.set(hit.id, { hit: { ...hit }, score });
      }
    });
  add(semantic, false);
  add(keyword, true); // keyword excerpts are centred on the match

  const best = 2 / (RRF_K + 1);
  const hits = [...fused.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(limit, 100)))
    .map(({ hit, score }) => ({ ...hit, relevance_score: Number((score / best).toFixed(4)) }));
  return { hits, mode: "hybrid" };
}

export async function embedMissingEvents(
  db: Database.Database,
  limit = 50,
  opts?: EmbedOptions
): Promise<number> {
  const model = opts?.model ?? embedModel();
  const rows = db
    .prepare(
      `
      SELECT e.id, e.ocr_text, e.window_title, e.transcript
      FROM events e
      LEFT JOIN embeddings emb ON emb.event_id = e.id AND emb.model = ?
      WHERE emb.event_id IS NULL AND ${EMBEDDABLE}
      ORDER BY e.timestamp_start DESC
      LIMIT ?
    `
    )
    .all(model, limit) as Array<{
    id: string;
    ocr_text: string | null;
    window_title: string | null;
    transcript: string | null;
  }>;

  let n = 0;
  for (const row of rows) {
    const text = [row.window_title, row.ocr_text, row.transcript].filter(Boolean).join("\n");
    if (await upsertEventEmbedding(db, row.id, text, opts)) n += 1;
    else if (n === 0) break; // Ollama is not answering; do not wait on every row
  }
  return n;
}
