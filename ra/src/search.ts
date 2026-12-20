// Semantic code search — a local TF-IDF vector index over the repo, with
// incremental re-index on file change. No external embedding dependency.

import { lstatSync, statSync } from "node:fs";
import { scanDirBounded } from "./server/bounded-dir.ts";
import { readTextFileBounded } from "./server/bounded-json.ts";
import { join, relative } from "node:path";

export interface IndexedDoc {
  path: string;
  terms: Map<string, number>; // term → tf
  mtime: number;
}

export interface SearchHit {
  path: string;
  score: number;
}

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "but", "if", "then", "else", "for", "while",
  "do", "to", "of", "in", "on", "at", "by", "with", "from", "as", "is", "are",
  "was", "were", "be", "been", "this", "that", "these", "those", "it", "its",
  "not", "no", "yes", "can", "will", "would", "should", "could", "may", "might",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1 && !STOP_WORDS.has(t));
}

function termFrequency(tokens: string[]): Map<string, number> {
  const tf = new Map<string, number>();
  for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
  return tf;
}

/** Index a single file's content. */
export function indexFile(path: string, content: string, mtime: number): IndexedDoc {
  return { path, terms: termFrequency(tokenize(content)), mtime };
}

/** Index bounds (W1-m residual, 2026-12-20; PROVISIONAL): the walk
 *  read every matching file whole and unbounded, followed symlinked
 *  directories (a loop recursed forever), and one unreadable entry
 *  crashed the whole index. Now: per-file + doc-count + total-byte
 *  + depth caps, symlinked dirs never followed (symlinked regular
 *  files still index, bounded), non-files skipped unopened, entry
 *  errors skip that entry. Normal trees index identically. */
export const SEARCH_INDEX_FILE_MAX_BYTES = 1024 * 1024;
export const SEARCH_INDEX_MAX_DOCS = 5000;
export const SEARCH_INDEX_TOTAL_MAX_BYTES = 64 * 1024 * 1024;
export const SEARCH_INDEX_MAX_DEPTH = 32;
/** Per-directory scan cap: one huge dir no longer materialises whole. */
export const SEARCH_INDEX_DIR_SCAN_MAX = 20_000;

export interface IndexLimits {
  fileMaxBytes?: number;
  maxDocs?: number;
  totalMaxBytes?: number;
  maxDepth?: number;
  dirScanMax?: number;
}

/** Recursively index a directory (skips node_modules, .git, and binary-ish files). */
export function indexDirectory(root: string, limits: IndexLimits = {}): IndexedDoc[] {
  const fileMax = limits.fileMaxBytes ?? SEARCH_INDEX_FILE_MAX_BYTES;
  const maxDocs = limits.maxDocs ?? SEARCH_INDEX_MAX_DOCS;
  const totalMax = limits.totalMaxBytes ?? SEARCH_INDEX_TOTAL_MAX_BYTES;
  const maxDepth = limits.maxDepth ?? SEARCH_INDEX_MAX_DEPTH;
  const dirScanMax = limits.dirScanMax ?? SEARCH_INDEX_DIR_SCAN_MAX;
  const docs: IndexedDoc[] = [];
  let totalBytes = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || docs.length >= maxDocs || totalBytes >= totalMax) return;
    try {
      scanDirBounded(dir, dirScanMax, (name) => {
      if (docs.length >= maxDocs || totalBytes >= totalMax) return false;
      if (name === "node_modules" || name === ".git" || name === "dist" || name === "build") return;
      const abs = join(dir, name);
      let lst;
      try { lst = lstatSync(abs); } catch { return; }
      if (lst.isDirectory()) {
        walk(abs, depth + 1);
      } else if (/\.(ts|tsx|js|jsx|py|go|rs|md|json|html|css)$/.test(name)) {
        // Symlinked dir never reaches here (lstat); a symlinked file
        // indexes only if its target is a regular file within caps.
        let st;
        try { st = statSync(abs); } catch { return; }
        if (!st.isFile()) return;
        const bounded = readTextFileBounded(abs, Math.min(fileMax, totalMax - totalBytes));
        if (!bounded.ok) return;
        totalBytes += bounded.bytes;
        docs.push(indexFile(relative(root, abs), bounded.text, st.mtimeMs));
      }
      });
    } catch { return; }
  };
  walk(root, 0);
  return docs;
}

/** Compute cosine similarity between a query and a doc using TF vectors. */
export function cosineSimilarity(queryTerms: Map<string, number>, doc: IndexedDoc): number {
  let dot = 0;
  let qNorm = 0;
  let dNorm = 0;
  for (const [t, q] of queryTerms) {
    qNorm += q * q;
    const d = doc.terms.get(t) ?? 0;
    dot += q * d;
  }
  for (const d of doc.terms.values()) dNorm += d * d;
  if (qNorm === 0 || dNorm === 0) return 0;
  return dot / (Math.sqrt(qNorm) * Math.sqrt(dNorm));
}

/** Search the index for a query, returning ranked hits. */
export function searchIndex(docs: IndexedDoc[], query: string, limit = 10): SearchHit[] {
  const qTerms = termFrequency(tokenize(query));
  const scored = docs
    .map((d) => ({ path: d.path, score: cosineSimilarity(qTerms, d) }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/** Incrementally re-index: update docs whose mtime changed, drop removed files. */
export function reindex(root: string, existing: IndexedDoc[]): IndexedDoc[] {
  const byPath = new Map(existing.map((d) => [d.path, d]));
  const fresh = indexDirectory(root);
  const out: IndexedDoc[] = [];
  for (const doc of fresh) {
    const prev = byPath.get(doc.path);
    if (prev && prev.mtime === doc.mtime) {
      out.push(prev); // unchanged → reuse
    } else {
      out.push(doc); // changed or new → re-index
    }
  }
  return out;
}
