// P12.3 — FEVERBUG brand inventory (director order 2026-12-16).
//
// Reproducible inventory of human-visible RA / Relic / Anubis / Egyptian
// references, separated into:
//   brand-label  — display copy safe to restyle in P12.5
//   internal-id  — protocol/internal identifiers that must stay compatible
//                  (RA_* env, ~/.ra, RA.md, schema/persisted keys, machine
//                  lines, legacy ra/anubis commands, import/file paths)
//   historical   — benchmark rows/fixtures, changelog, session logs,
//                  dated screenshots, vendored skills, the docs/muse
//                  proposals themselves: flagged, never mutated
//   gated        — repo rename / package publish / legacy removal surface
//                  (package names, bin entries, repo URLs): needs the
//                  director's final explicit tap, never touched here
//
// This script is READ-ONLY except for `--write`, which regenerates
// docs/FEVERBUG-BRAND-INVENTORY.md and nothing else. It performs no
// search-replace and changes no visible label (that is P12.5).
//
// Usage:
//   bun scripts/brand-inventory.ts           # print summary
//   bun scripts/brand-inventory.ts --json    # print machine report
//   bun scripts/brand-inventory.ts --write   # regenerate the inventory doc
//
// Method limits (honest): classification is a line-level heuristic over
// tracked text files plus filename matches. A prose line that also names
// an internal id (e.g. "RA reads RA.md") counts as internal-id. Lowercase
// bare `ra` as a command in prose is not counted as a term (too noisy);
// legacy commands are covered in the curated table instead. Spot-check
// the top-files tables before acting on any single count in P12.5.
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CATEGORIES = ["brand-label", "internal-id", "historical", "gated"] as const;
export type Category = (typeof CATEGORIES)[number];

export const SURFACES = [
  "readme-docs-wiki",
  "cli-help-version-startup",
  "prompts-agents",
  "board-browser",
  "session-export-logs",
  "theme",
  "install-update-release",
  "package-metadata",
  "social-release-assets",
  "logs-observability",
  "tests",
  "i18n",
  "benchmarks-historical",
  "other-source",
  "other",
] as const;
export type Surface = (typeof SURFACES)[number];

// Excluded from the scan so regeneration is stable and self-reference
// cannot inflate counts: the inventory artifacts themselves, and
// ROADMAP.md (the planning record — ticking P12.3 must not stale the doc).
export const EXCLUDED_PATHS = new Set([
  "docs/FEVERBUG-BRAND-INVENTORY.md",
  "scripts/brand-inventory.ts",
  "ra/tests/brand-inventory.test.ts",
  "ROADMAP.md",
]);

const BINARY_EXT = /\.(png|jpe?g|webp|gif|ico|svg|woff2?|ttf|otf|zip|gz|pdf|mp3|wav|lockb)$/i;

// One alternation so each match is counted once, under its term group.
const TERM_RE =
  /(?<relicAgent>Relic Agent)|(?<relic>\bRelic\b)|(?<raEnv>\bRA_[A-Z][A-Z0-9_]*)|(?<anubisEnv>\bANUBIS_[A-Z][A-Z0-9_]*)|(?<legacyPath>~\/\.ra\b|\.ra\/|\.anubis\/|\bRA\.md\b|\bra\.json\b|\banubis\.json\b|\bra\.schema\.json\b)|(?<ra>\bRA\b)|(?<anubis>\bAnubis\b)|(?<egyptian>\b(?:Egyptian|hieroglyph\w*|pharaoh\w*|sphinx|scarab\w*|Horus|Osiris|Isis|Thoth|Bastet|Sekhmet|pyramid\w*)\b)/gi;

export function surfaceFor(path: string): Surface {
  const base = path.split("/").pop() ?? path;
  if (path.startsWith("benchmarks/")) return "benchmarks-historical";
  if (/(^|\/)tests\//.test(path) || base === "test.sh" || base.endsWith(".test.ts")) return "tests";
  if (/i18n/i.test(path)) return "i18n";
  if (base === "package.json" || base.endsWith(".schema.json") || base === "ra.json" || base === "anubis.json" || base === "skills-lock.json")
    return "package-metadata";
  if (/^(install|install-ra\.sh)$/.test(base) || path.startsWith(".github/") || base === "verify-release.sh" || /(^|\/)update\.ts$/.test(path) || base === "install.ts")
    return "install-update-release";
  if (path.startsWith("docs/assets/") || /\.(svg|png|webp)$/i.test(path)) return "social-release-assets";
  if (/(session|transcript|replay|export)/i.test(base)) return "session-export-logs";
  if (/(observability|run-events|routing-journal|diagnostics)/i.test(base)) return "logs-observability";
  if (path.startsWith("ra/src/server/")) return "board-browser";
  if (/(theme|splash|chrome|palette)/i.test(base)) return "theme";
  if (/(cli-help|cli-output|completions)/i.test(base) || /(^|\/)cli\.ts$/.test(path) || path.includes("/tui/") || base === "tui.ts" || base === "ui.ts")
    return "cli-help-version-startup";
  if (path.includes("/agents/") || base === "catalog.ts" || path.startsWith("packs/") || path.includes(".anubis/agents/") || /prompt/i.test(base))
    return "prompts-agents";
  if (base === "README.md" || path.startsWith("docs/") || base.endsWith(".md")) return "readme-docs-wiki";
  if (path.startsWith("ra/src/") || path.startsWith("anubis/src/") || path.startsWith("anubis/bin/") || path.startsWith("ra/bin/")) return "other-source";
  return "other";
}

const HISTORICAL_PATH =
  /^(benchmarks\/|CHANGELOG\.md$|docs\/SESSION-LOG|docs\/META_LOG\.md$|docs\/muse\/|\.agents\/)/;
const GATED_LINE =
  /"(?:name|bin|repository|homepage)"\s*:|github\.com\/zarigata\/RA\b|"(?:ra|anubis)"\s*:\s*"\.\/bin\//;
const INTERNAL_LINE =
  /\bRA_[A-Z][A-Z0-9_]*|\bANUBIS_[A-Z][A-Z0-9_]*|~\/\.ra\b|\.ra\/|\.anubis\/|\bRA\.md\b|\bra\.json\b|\banubis\.json\b|ra\.schema|(?:ra|anubis)\/(?:src|tests|bin)\/|\b(?:id|key|role|level|kind|type)\s*:\s*["'][a-z0-9-]+["']|^\s*"(?:ra|anubis)[^"]*"\s*:|\$\{?RA_HOME|process\.env\.RA|import[^;]*(?:anubis|\bra\b)/;

export function classifyLine(path: string, line: string): Category {
  if (HISTORICAL_PATH.test(path)) return "historical";
  if (path.startsWith("docs/assets/") && /\.(png|webp)$/i.test(path)) return "historical"; // dated screenshots
  if (GATED_LINE.test(line) && (path.endsWith("package.json") || /github\.com\/zarigata\/RA\b/.test(line))) return "gated";
  if (INTERNAL_LINE.test(line)) return "internal-id";
  return "brand-label";
}

export function classifyFilename(path: string): Category | null {
  const base = path.split("/").pop() ?? path;
  if (!/(^|[-_.])ra([-_.]|$)|anubis|scarab|relic/i.test(base)) return null;
  if (HISTORICAL_PATH.test(path)) return "historical";
  if (path.startsWith("docs/assets/") && /\.(png|webp)$/i.test(path)) return "historical";
  if (/^(ra|anubis)(\.cmd)?$/.test(base)) return "internal-id"; // legacy launcher binaries
  if (path.startsWith("docs/assets/")) return "brand-label"; // hero/social art filenames
  return "internal-id"; // source module names (scarab.ts etc.) are code ids
}

export interface InventoryReport {
  filesScanned: number;
  totalOccurrences: number;
  byCategory: Record<Category, number>;
  bySurface: Record<Surface, Record<Category, number>>;
  byTerm: Record<string, number>;
  topFiles: Record<Category, { path: string; count: number }[]>;
}

function emptyCats(): Record<Category, number> {
  return { "brand-label": 0, "internal-id": 0, historical: 0, gated: 0 };
}

export function scanRepo(root: string): InventoryReport {
  const tracked = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const byCategory = emptyCats();
  const bySurface = Object.fromEntries(SURFACES.map((s) => [s, emptyCats()])) as InventoryReport["bySurface"];
  const byTerm: Record<string, number> = {};
  const perFile = new Map<string, Record<Category, number>>();
  let filesScanned = 0;
  let total = 0;

  const bump = (path: string, cat: Category, term: string) => {
    byCategory[cat]++;
    bySurface[surfaceFor(path)][cat]++;
    byTerm[term] = (byTerm[term] ?? 0) + 1;
    const rec = perFile.get(path) ?? emptyCats();
    rec[cat]++;
    perFile.set(path, rec);
    total++;
  };

  for (const path of tracked) {
    if (EXCLUDED_PATHS.has(path)) continue;
    const fileCat = classifyFilename(path);
    if (fileCat) bump(path, fileCat, "filename");
    if (BINARY_EXT.test(path)) continue;
    // Symlinks are never followed (2026-12-25 defect): the broken-
    // symlink bench fixture made the scanned count flip 4521/4522
    // depending on whether a target file happened to exist.
    try {
      if (lstatSync(join(root, path)).isSymbolicLink()) continue;
    } catch {
      continue;
    }
    let text: string;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch {
      continue;
    }
    if (text.includes("\0")) continue; // binary guard
    filesScanned++;
    for (const line of text.split("\n")) {
      TERM_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      let cat: Category | null = null;
      while ((m = TERM_RE.exec(line)) !== null) {
        const term = Object.entries(m.groups ?? {}).find(([, v]) => v !== undefined)?.[0] ?? "unknown";
        cat ??= classifyLine(path, line);
        bump(path, cat, term);
        if (m[0].length === 0) TERM_RE.lastIndex++;
      }
    }
  }

  const topFiles = Object.fromEntries(
    CATEGORIES.map((cat) => [
      cat,
      [...perFile.entries()]
        .map(([path, rec]) => ({ path, count: rec[cat] }))
        .filter((r) => r.count > 0)
        .sort((a, b) => b.count - a.count || a.path.localeCompare(b.path))
        .slice(0, cat === "brand-label" ? 30 : 15),
    ]),
  ) as InventoryReport["topFiles"];

  return { filesScanned, totalOccurrences: total, byCategory, bySurface, byTerm, topFiles };
}

export function renderMarkdown(r: InventoryReport): string {
  const catRows = CATEGORIES.map((c) => `| ${c} | ${r.byCategory[c]} |`).join("\n");
  const surfaceRows = SURFACES.map((s) => {
    const c = r.bySurface[s];
    const sum = CATEGORIES.reduce((n, k) => n + c[k], 0);
    return `| ${s} | ${c["brand-label"]} | ${c["internal-id"]} | ${c.historical} | ${c.gated} | ${sum} |`;
  }).join("\n");
  const termRows = Object.entries(r.byTerm)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([t, n]) => `| ${t} | ${n} |`)
    .join("\n");
  const top = (cat: Category) =>
    r.topFiles[cat].map((f) => `| \`${f.path}\` | ${f.count} |`).join("\n") || "| (none) | 0 |";

  return `# FEVERBUG brand inventory (P12.3)

Generated by \`bun scripts/brand-inventory.ts --write\` — do not hand-edit
the tables; regenerate instead. A test pins this file to a fresh scan, so
drift fails loudly with the regen command. Source of truth for the
rebrand itself: \`docs/muse/FEVERBUG-BRAND-AND-MIGRATION.md\` (director
signed off 2026-12-16). This inventory changes **no** visible label and
performs **no** search-replace; restyling is P12.5, the brand registry
and \`feverbug\` launcher are P12.4.

Scanned ${r.filesScanned} tracked text files (plus filename matches);
${r.totalOccurrences} total RA / Relic / Anubis / Egyptian occurrences.
Excluded so regeneration is stable: this doc, the scanner, its test, and
\`ROADMAP.md\` (planning record). Classification is a line-level heuristic
(see the scanner header for limits) — spot-check before acting on a
single count.

## Totals by category

| Category | Occurrences |
|---|---:|
${catRows}

- **brand-label** — display copy safe to restyle in P12.5 (README/docs
  prose, CLI help/version/startup strings, Board titles, theme names,
  prompt display names, social/release art).
- **internal-id** — protocol/internal identifiers that must stay
  backward-compatible (list below). Never mass-replace.
- **historical** — benchmark rows/fixtures, \`CHANGELOG.md\`, session
  logs, dated screenshots, vendored \`.agents/\` skills, and the
  \`docs/muse/\` proposals. Flagged here, **untouched forever**;
  historical benchmark rows are evidence, not branding.
- **gated** — package names, bin entries, repo URLs. Repo rename,
  package publish, and legacy removal need the director's final
  explicit tap; nothing in P12.3–P12.5 may do them implicitly.

## Occurrences by surface × category

| Surface | brand-label | internal-id | historical | gated | total |
|---|---:|---:|---:|---:|---:|
${surfaceRows}

Surfaces follow the migration doc's checklist: README/docs/wiki, CLI
help/version/startup, prompts, Board titles + browser metadata/favicons
(board-browser), session export, theme names, install/update scripts,
package metadata, social/release assets, logs, tests, i18n.

## Occurrences by term

| Term | Occurrences |
|---|---:|
${termRows}

## Internal identifiers that must stay compatible (P12.4 registry inputs)

- Env vars: every \`RA_*\` name (e.g. \`RA_HOME\`, \`RA_FORCE_TUI\`,
  \`RA_LOCAL_ONLY\`, \`RA_HARNESS_EXPERIMENTAL\`) and \`ANUBIS_*\` names —
  old names keep working as inputs; any \`FEVERBUG_*\` alias is additive.
- State/config paths: \`~/.ra\`, project \`RA.md\`, \`ra.json\`,
  \`anubis.json\`, \`.anubis/\`, \`docs/ra.schema.json\` schema keys —
  no silent rewrite of user project config, no secrets copied to
  extra files.
- Legacy commands: \`ra\` and \`anubis\` launchers (\`ra/bin/ra\`,
  \`anubis/bin/\`, package \`bin\` entries) stay as backward-compatible
  inputs next to the new \`feverbug\` launcher (P12.4).
- Persisted keys: session/checkpoint/skill/permission/budget/endpoint
  records, agent role/level ids in the catalog (god-name ids stay
  stable until the migration registry is proven; only display names
  become Planner/Builder/Verifier/Reviewer/Researcher/Memory/Router),
  machine-readable JSON/NDJSON keys and log lines.
- Code identifiers and file paths: \`ra/src/…\`, \`anubis/src/…\`,
  module names such as \`scarab.ts\`, import paths — renaming these is
  churn with zero user benefit and breaks history/fixtures.

## Gated items (director's final explicit tap required)

- GitHub repo rename (\`zarigata/RA\` and every URL/badge pointing at it).
- Package publish under a new name (\`ra-runtime\`, \`anubis\` package
  metadata, bin entries).
- Legacy removal: dropping \`ra\`/\`anubis\` commands, \`RA_*\` env,
  \`~/.ra\`, or \`RA.md\` support; destructive state migration;
  history rewrite. PR #8 merge is likewise still not authorized.

## Curated key surfaces (spot-checked 2026-12-16, for P12.5)

| Surface | Current brand reference | Category |
|---|---|---|
| README header | \`assets/brand/readme-header.svg\` alt "FEVERBUG", formerly-RA line, badges + body prose FeverBug (P12.5c slices 14-15; compat names preserved, flow-SVG internal text residual) | brand-label (repo URL badge: gated) |
| CLI help/version/startup | \`ra/src/cli-help.ts\`, \`ra/src/cli.ts\`, TUI splash/chrome | brand-label |
| Prompts/agents | \`ra/src/agents/catalog.ts\` display names, \`anubis/.anubis/agents/\` | display: brand-label; ids: internal-id |
| Board/browser | \`ra/src/server/web.ts\` titles, favicon assets in \`docs/assets/\` | brand-label |
| Session export/logs | \`ra/src/server/session.ts\`, \`transcript.ts\`, \`replay.ts\` | labels: brand-label; persisted keys: internal-id |
| Theme | \`ra/src/tui/theme.ts\` (Pharaonic ink/brass), splash/chrome | brand-label (P12.5 FEVERBUG violet/lime/CRT) |
| Install/update | \`install\`, \`install-ra.sh\`, \`ra/src/update.ts\`, \`.github/workflows/\` | copy: brand-label; launcher names: internal-id |
| Package metadata | \`ra/package.json\` (\`ra-runtime\`), \`anubis/package.json\` (\`anubis\`, bin \`ra\`/\`anubis\`) | gated |
| Social/release assets | \`docs/assets/ra-*.svg\` hero/flow art; dated \`ra-board-*.png\` screenshots | art: brand-label; screenshots: historical |
| Tests | \`ra/tests/\`, \`anubis/tests/\` brand assertions | follow the surface they pin; update in the same P12.5 slice |
| i18n | \`ra/src/i18n.ts\`, \`docs/I18N.md\` strings | brand-label |

During migration, docs say "formerly RA" (migration doc checklist 2).

## Top brand-label files (P12.5 worklist, largest first)

| File | brand-label occurrences |
|---|---:|
${top("brand-label")}

## Top internal-id files (do not mass-replace)

| File | internal-id occurrences |
|---|---:|
${top("internal-id")}

## Top historical files (untouched)

| File | historical occurrences |
|---|---:|
${top("historical")}

## Gated occurrences

| File | gated occurrences |
|---|---:|
${top("gated")}
`;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const report = scanRepo(root);
  if (process.argv.includes("--write")) {
    writeFileSync(join(root, "docs", "FEVERBUG-BRAND-INVENTORY.md"), renderMarkdown(report));
    console.log("wrote docs/FEVERBUG-BRAND-INVENTORY.md");
  } else if (process.argv.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `files=${report.filesScanned} total=${report.totalOccurrences} ` +
        CATEGORIES.map((c) => `${c}=${report.byCategory[c]}`).join(" "),
    );
  }
}
