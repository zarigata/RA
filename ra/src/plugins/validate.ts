// ra plugin validate (P8 W1-M11): structural validation of an
// RA-native plugin directory/manifest with named errors. A plugin
// is a directory with plugin.json (name, version, entry?) and/or
// skills/commands/hooks folders RA already loads; validation checks
// the manifest shape, referenced files, and hook config validity.

import { existsSync, statSync } from "node:fs";
import { readJsonFileBounded, readTextFileHead } from "../server/bounded-json.ts";
import { readDirNamesOrRefuse, scanDirBounded } from "../server/bounded-dir.ts";
import { dirname, join } from "node:path";
import { validateHooksConfig } from "../hooks/config.ts";
import { BRAND } from "../brand.ts";
import { canonicalManifestBytes, parseDigestPin, shortDigest, treeDigest, PluginDigestError } from "./digest.ts";

// W1-m residual (2026-12-20): manifest + skills/commands markdown
// were read whole unbounded (fifo blocked validation). Caps
// PROVISIONAL; oversize/non-file manifest is a named error, the
// empty-markdown check head-reads only.
export const PLUGIN_MANIFEST_MAX_BYTES = 1024 * 1024;
export const PLUGIN_MD_HEAD_MAX_BYTES = 64 * 1024;
/** W1-m residual PROVISIONAL: per-directory streaming cap for the
 *  content/empty-markdown scans; past it validation errors by name
 *  instead of materialising the directory or checking a subset. */
export const PLUGIN_DIR_MAX_ENTRIES = 4096;

export interface PluginIssue {
  severity: "error" | "warning";
  message: string;
}

export interface PluginValidation {
  ok: boolean;
  path: string;
  name?: string;
  /** Computed tree digest pin (`sha256:<hex>`); authors paste it into plugin.json `digest` to pin. */
  digest?: string;
  /** Declared plugin.json pin, when present and well-formed. */
  declaredDigest?: string;
  issues: PluginIssue[];
}

export function validatePluginPath(path: string): PluginValidation {
  const issues: PluginIssue[] = [];
  const err = (message: string) => issues.push({ severity: "error", message });
  const warn = (message: string) => issues.push({ severity: "warning", message });
  if (!existsSync(path)) {
    return { ok: false, path, issues: [{ severity: "error", message: `path does not exist: ${path} (next: point at a plugin directory or plugin.json)` }] };
  }
  const isDir = statSync(path).isDirectory();
  const manifestPath = isDir ? join(path, "plugin.json") : path;
  const rootDir = isDir ? path : dirname(path);
  let name: string | undefined;
  let digest: string | undefined;
  let declaredDigest: string | undefined;
  if (!existsSync(manifestPath)) {
    warn(`no plugin.json manifest — ${BRAND.proseName} will load skills/commands by directory convention only`);
  } else {
    let manifest: Record<string, unknown> | null = null;
    const bounded = readJsonFileBounded(manifestPath, PLUGIN_MANIFEST_MAX_BYTES);
    if (!bounded.ok) {
      err(bounded.reason === "too_large"
        ? `plugin.json is too large to read whole (${bounded.size} bytes exceeds the ${PLUGIN_MANIFEST_MAX_BYTES}-byte cap)`
        : bounded.reason === "invalid"
          ? "plugin.json is not valid JSON"
          : `plugin.json is ${bounded.reason} (not a readable regular file)`);
    } else if (!bounded.value || typeof bounded.value !== "object" || Array.isArray(bounded.value)) {
      err("plugin.json is not a JSON object");
    } else {
      manifest = bounded.value as Record<string, unknown>;
    }
    if (manifest) {
      if (typeof manifest.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(manifest.name)) {
        err("plugin.json: 'name' must be a slug (letters, digits, - and _)");
      } else name = manifest.name;
      if (manifest.version !== undefined && typeof manifest.version !== "string") err("plugin.json: 'version' must be a string");
      if (typeof manifest.entry === "string") {
        const entryPath = join(isDir ? path : join(path, ".."), manifest.entry);
        if (!existsSync(entryPath)) err(`plugin.json: entry '${manifest.entry}' does not exist`);
      }
      if (manifest.hooks !== undefined) {
        const v = validateHooksConfig(manifest.hooks, { source: "plugin.json" });
        for (const e of v.errors) err(`plugin.json hooks: ${e}`);
      }
      // Digest pinning: a declared pin is verified before load — a
      // mismatch refuses by name (tampered/corrupt archive), it never
      // degrades to a warning. No pin = unsigned, named as such.
      try {
        digest = treeDigest(rootDir, {
          replaceRootFile: { name: "plugin.json", bytes: canonicalManifestBytes(manifest) },
        }).digest;
      } catch (e) {
        if (e instanceof PluginDigestError) err(e.message);
        else throw e;
      }
      if (manifest.digest !== undefined) {
        const pin = parseDigestPin(manifest.digest);
        if (!pin) err(`plugin.json: 'digest' must be a pin of the form sha256:<64 hex> (got ${JSON.stringify(manifest.digest).slice(0, 80)})`);
        else {
          declaredDigest = pin;
          if (digest && pin !== digest) {
            err(`plugin.json digest mismatch — declared ${shortDigest(pin)}, computed ${shortDigest(digest)}: plugin bytes changed since pinning (tampered or corrupt); refusing to treat as valid. Re-pin only from a trusted source.`);
          }
        }
      } else if (digest) {
        warn(`no digest pin in plugin.json — unsigned; pin it by adding "digest": "${digest}"`);
      }
    }
  }
  if (isDir) {
    let hasContent = false;
    try {
      const scan = scanDirBounded(path, PLUGIN_DIR_MAX_ENTRIES, (e) => {
        if (["skills", "commands", "hooks", "agents"].includes(e) || e.endsWith(".md") || e.endsWith(".ts") || e.endsWith(".js")) {
          hasContent = true;
          return false;
        }
      });
      if (!hasContent && scan.truncated) err(`plugin directory has more than ${PLUGIN_DIR_MAX_ENTRIES} entries — too many to validate completely; trim it or raise the cap deliberately`);
      else if (!hasContent) err("plugin directory has no loadable content (expected skills/, commands/, hooks/, agents/, or an entry file)");
    } catch {
      err(`plugin directory is not a readable directory: ${path}`);
    }
    for (const sub of ["skills", "commands"]) {
      const subDir = join(path, sub);
      if (existsSync(subDir)) {
        let files: string[];
        try {
          files = readDirNamesOrRefuse(subDir, PLUGIN_DIR_MAX_ENTRIES, () =>
            new Error(`${sub}/ has more than ${PLUGIN_DIR_MAX_ENTRIES} entries — too many to validate completely; trim it or raise the cap deliberately`));
        } catch (e) {
          err(e instanceof Error && e.message.includes("too many to validate") ? e.message : `${sub}/ is not a readable directory`);
          continue;
        }
        for (const f of files) {
          if (f.endsWith(".md")) {
            const head = readTextFileHead(join(subDir, f), PLUGIN_MD_HEAD_MAX_BYTES);
            if (!head.ok) err(`${sub}/${f} is ${head.reason} (not a readable regular file)`);
            else if (!head.truncated && !head.text.trim()) err(`${sub}/${f} is empty`);
          }
        }
      }
    }
  }
  return { ok: !issues.some((i) => i.severity === "error"), path, ...(name ? { name } : {}), ...(digest ? { digest } : {}), ...(declaredDigest ? { declaredDigest } : {}), issues };
}
