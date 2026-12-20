// plugins/digest.ts — manifest digest pinning for installed/imported
// plugins (ROADMAP 2026-12-05 meta-watch, signed-plugin verification).
// A pin is `sha256:<hex>` over a deterministic tree digest: sorted
// POSIX relative paths, each contributing `relpath\0<file-sha256>\n`.
// `.git/` is excluded by name (a git-installed plugin's .git mutates on
// fetch/gc without the plugin changing). Symlinks are refused by name,
// never followed — a link could point the digest at bytes outside the
// plugin while the loader reads through it. Caps are PROVISIONAL
// hostile-input bounds, not a size policy for honest plugins.
//
// Honest scope: a pin detects tampering/corruption of the pinned bytes
// versus pin time. It is not a signature — whoever can rewrite both the
// files and the pin store can re-pin. Publisher signatures remain the
// ROADMAP follow-up; this closes the unsigned-and-unverifiable gap.

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { readDirNamesOrRefuse } from "../server/bounded-dir.ts";
import { basename, join } from "node:path";

export const DIGEST_MAX_FILES = 4096;
/** Per-directory scan cap PROVISIONAL: one huge directory must refuse
 *  by name, never materialise whole or digest a subset. */
export const DIGEST_MAX_DIR_ENTRIES = 8192;
export const DIGEST_MAX_BYTES = 64 * 1024 * 1024;

export interface TreeDigest {
  /** `sha256:<hex>` pin string. */
  digest: string;
  files: number;
  bytes: number;
}

export class PluginDigestError extends Error {}

/** Validate a declared pin. Returns the normalized pin or null. */
export function parseDigestPin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^sha256:([0-9a-fA-F]{64})$/);
  return m ? `sha256:${m[1].toLowerCase()}` : null;
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Canonical bytes for plugin.json when it carries its own pin: the
 * manifest with the `digest` key removed, keys sorted recursively, so
 * the pin covers every other manifest field (entry, hooks, name)
 * without covering itself.
 */
export function canonicalManifestBytes(manifest: Record<string, unknown>): string {
  const { digest: _pin, ...rest } = manifest;
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sort(x)]));
    }
    return v;
  };
  return JSON.stringify(sort(rest));
}

interface WalkOpts {
  maxFiles?: number;
  maxBytes?: number;
  maxDirEntries?: number;
  /** Root-level file whose bytes are replaced (plugin.json self-pin). */
  replaceRootFile?: { name: string; bytes: string };
}

/** Deterministic digest of a plugin directory or single file. Throws PluginDigestError naming the offender. */
export function treeDigest(root: string, opts: WalkOpts = {}): TreeDigest {
  const maxFiles = opts.maxFiles ?? DIGEST_MAX_FILES;
  const maxBytes = opts.maxBytes ?? DIGEST_MAX_BYTES;
  if (!existsSync(root)) throw new PluginDigestError(`digest: path does not exist: ${root}`);
  const entries: Array<{ rel: string; abs: string }> = [];
  const rootStat = lstatSync(root);
  if (rootStat.isSymbolicLink()) throw new PluginDigestError(`digest: refusing symlinked plugin root: ${root}`);
  if (!rootStat.isDirectory()) {
    entries.push({ rel: basename(root), abs: root });
  } else {
    const walk = (dir: string, prefix: string): void => {
      const dirCap = opts.maxDirEntries ?? Math.max(DIGEST_MAX_DIR_ENTRIES, maxFiles);
      for (const name of readDirNamesOrRefuse(dir, dirCap, () => new PluginDigestError(`digest: directory exceeds ${dirCap} entries (hostile-input cap): ${prefix || "."}`)).sort()) {
        if (prefix === "" && name === ".git") continue; // excluded by name, see header
        const abs = join(dir, name);
        const rel = prefix ? `${prefix}/${name}` : name;
        const st = lstatSync(abs);
        if (st.isSymbolicLink()) throw new PluginDigestError(`digest: refusing symlink inside plugin: ${rel}`);
        if (st.isDirectory()) walk(abs, rel);
        else if (st.isFile()) entries.push({ rel, abs });
        else throw new PluginDigestError(`digest: refusing non-regular file inside plugin: ${rel}`);
        if (entries.length > maxFiles) throw new PluginDigestError(`digest: plugin exceeds ${maxFiles} files (hostile-input cap)`);
      }
    };
    walk(root, "");
  }
  entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const outer = createHash("sha256");
  let bytes = 0;
  for (const { rel, abs } of entries) {
    const data = opts.replaceRootFile && rel === opts.replaceRootFile.name
      ? Buffer.from(opts.replaceRootFile.bytes, "utf-8")
      : readFileSync(abs);
    bytes += data.length;
    if (bytes > maxBytes) throw new PluginDigestError(`digest: plugin exceeds ${maxBytes} bytes (hostile-input cap)`);
    outer.update(`${rel}\0${sha256Hex(data)}\n`);
  }
  return { digest: `sha256:${outer.digest("hex")}`, files: entries.length, bytes };
}

/** Pin over runnable hook definitions, canonicalised so key order never matters. */
export function hookDefsDigest(defs: Array<{ event: string; matcher?: string; command: string; timeout?: number }>): string {
  const canonical = defs.map((d) => JSON.stringify([d.event, d.matcher ?? null, d.command, d.timeout ?? null]));
  return `sha256:${sha256Hex(canonical.join("\n"))}`;
}

/** Short display form: `sha256:0123abcd…` (full pin stays in records/JSON). */
export function shortDigest(pin: string): string {
  return pin.length > 19 ? `${pin.slice(0, 19)}…` : pin;
}
