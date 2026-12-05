// Scoped context packets + compressed returns (P4.11 token laws).
// A subagent receives only its declared file set, truncated honestly
// with markers — never the whole repo "just in case". Its return is a
// capped summary plus artifact references; raw transcripts stay with
// the subagent and never flow upward to the lead.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface PacketFile {
  path: string;
  chars: number;
  truncated: boolean;
}

export interface ContextPacket {
  text: string;
  files: PacketFile[];
  /** Rough token estimate (chars/4) used for budget reservation. */
  estTokens: number;
}

export function buildContextPacket(cwd: string, files: string[], maxChars = 24_000): ContextPacket {
  const perFile = files.length ? Math.max(800, Math.floor(maxChars / files.length)) : maxChars;
  const parts: string[] = [];
  const meta: PacketFile[] = [];
  for (const f of files) {
    const full = join(cwd, f);
    if (!existsSync(full)) {
      meta.push({ path: f, chars: 0, truncated: false });
      parts.push(`--- ${f} (missing) ---`);
      continue;
    }
    let content = "";
    try {
      content = readFileSync(full, "utf-8");
    } catch {
      meta.push({ path: f, chars: 0, truncated: false });
      parts.push(`--- ${f} (unreadable) ---`);
      continue;
    }
    const truncated = content.length > perFile;
    const slice = truncated ? `${content.slice(0, perFile)}\n[…truncated ${content.length - perFile} chars]` : content;
    meta.push({ path: f, chars: slice.length, truncated });
    parts.push(`--- ${f} ---\n${slice}`);
  }
  const text = parts.join("\n\n");
  return { text, files: meta, estTokens: Math.ceil(text.length / 4) };
}

/** Cap a subagent's return: keep head + tail, mark the cut. */
export function compressReturn(raw: string, maxChars = 1200): string {
  const clean = raw.trim();
  if (clean.length <= maxChars) return clean;
  const head = Math.floor(maxChars * 0.7);
  const tail = maxChars - head - 40;
  return `${clean.slice(0, head)}\n[…${clean.length - head - tail} chars compressed…]\n${clean.slice(clean.length - tail)}`;
}
