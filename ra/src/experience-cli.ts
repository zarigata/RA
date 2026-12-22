// experience-cli.ts — `ra experience list|show|search|export` (P7 M4).
//
// list    verified knowledge records (class filter supported)
// show    one record in full (provenance, evidence, contradictions)
// search  retrieval by text/fingerprint/category — the same scoring
//         the runner uses before escalation
// export  training-data export (disabled by default; config gate
//         intelligence.memory.training_export_enabled). Export only —
//         RA never trains weights (automatic_weight_training is
//         refused by config validation).
//
// All surfaces support --json. Exit codes: 0 ok · 2 usage · 3 config.

import { writeFileSync } from "node:fs";
import { loadRaConfig } from "../../anubis/src/config.ts";
import { EXIT } from "./exit-codes.ts";
import { ExperienceStore, MEMORY_CLASSES, type ExperienceRecord, type MemoryClass } from "./experience-store.ts";
import { resolveIntelligence } from "./intelligence-config.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { boundCliJoin, boundCliText, CLI_PROSE_MAX } from "./cli-output.ts";

/* W1-m delegated render bounds (PROVISIONAL): experience result
 * text echoed store/argv fields whole with uncapped list/search
 * rows. Identifier 512 / prose 2,048 / rows 100, truncation/
 * omission named, normal output byte-identical, --json data and
 * the requested training-export JSONL body untouched. */
const id = (v: unknown, label: string) => boundCliText(v, label, "experience");
const prose = (v: unknown, label: string) => boundCliText(v, label, "experience", CLI_PROSE_MAX);
function boundedRecords<T>(rows: T[], render: (r: T) => string): string {
  const shown = rows.slice(0, 100).map(render);
  if (rows.length > 100) shown.push(`Showing 100 of ${rows.length} records (${rows.length - 100} more omitted in experience render: exceeds the 100-row cap).`);
  return shown.join("\n\n");
}

export interface ExperienceCliResult {
  code: number;
  text: string;
  data?: unknown;
}

function formatRecord(rec: ExperienceRecord): string {
  const lines = [
    `${id(rec.id, "id")} [${id(rec.memoryClass, "memory class")}] ${id(rec.problemCategory, "problem category")} — ${id(rec.status, "status")}`,
    `  ${prose(rec.description, "description")}`,
    `  root cause: ${prose(rec.rootCause, "root cause")}`,
  ];
  if (rec.successfulStrategy) lines.push(`  strategy: ${prose(rec.successfulStrategy, "strategy")}`);
  // W1-m: 300-char preview truncation was silent — name it.
  if (rec.verifiedSolution) lines.push(`  verified solution: ${typeof rec.verifiedSolution === "string" && rec.verifiedSolution.length > 300 ? `${rec.verifiedSolution.slice(0, 300)}… [verified solution truncated in experience render: ${rec.verifiedSolution.length} chars total]` : prose(rec.verifiedSolution, "verified solution")}`);
  if (rec.testProcedure) lines.push(`  test procedure: ${prose(rec.testProcedure, "test procedure")}`);
  lines.push(`  confidence ${typeof rec.confidence === "number" && Number.isFinite(rec.confidence) ? rec.confidence.toFixed(2) : "unknown"} · reinforced ${typeof rec.reinforcements === "number" && Number.isFinite(rec.reinforcements) ? rec.reinforcements : "unknown"}× · evidence: ${boundCliJoin(rec.evidenceRefs, "experience", ", ", "evidence refs", 512, 10) || "none"}`);
  lines.push(`  provenance: ${id(rec.provenance?.source, "provenance source")} · model ${id(rec.modelUsed, "model")} · ${id(rec.timestamp, "timestamp")} · scope ${id(rec.projectScope, "project scope")}/${id(rec.reusability, "reusability")}`);
  if (rec.fingerprint) lines.push(`  fingerprint: ${id(rec.fingerprint, "fingerprint")}${rec.fingerprintClass ? ` (${id(rec.fingerprintClass, "fingerprint class")})` : ""}`);
  if (Array.isArray(rec.contradictions) && rec.contradictions.length) lines.push(`  contradictions: ${boundCliJoin(rec.contradictions, "experience", ", ", "contradictions", 512, 10)} (retrieval prefers stronger evidence)`);
  if (rec.expiresAt) lines.push(`  expires: ${id(rec.expiresAt, "expires")}`);
  return lines.join("\n");
}

function storeFromConfig(root?: string): { store: ExperienceStore; exportEnabled: boolean } {
  const config = loadRaConfig(root ?? ANUBIS_HOME);
  const resolved = resolveIntelligence(config);
  return {
    store: new ExperienceStore(resolved.memory.path, { tempTtlHours: resolved.memory.tempTtlHours }),
    exportEnabled: resolved.memory.trainingExportEnabled,
  };
}

/** `ra experience list|show|search|export [--json]` (store injectable for tests). */
export function runExperienceCommand(
  args: string[],
  opts: { root?: string; store?: ExperienceStore; exportEnabled?: boolean } = {},
): ExperienceCliResult {
  const asJson = args.includes("--json");
  void asJson;
  // Flag discipline (W2 sweep): flag-aware positionals, unknown
  // flags / missing values / misapplied flags are usage errors.
  const usage = "ra experience list [--class <class>]|show <id>|search \"<text>\" [--fingerprint <hash>] [--category <name>]|export --training [--out <path>] [--json]";
  const valueFlags = new Set(["--class", "--fingerprint", "--category", "--out"]);
  const boolFlags = new Set(["--json", "--training"]);
  const positional: string[] = [];
  const flagValues = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq >= 0 ? a.slice(0, eq) : a;
      if (boolFlags.has(name)) {
        if (eq >= 0) return { code: EXIT.USAGE, text: `ra experience: ${name} takes no value. Usage: ${usage}` };
        continue;
      }
      if (valueFlags.has(name)) {
        const v = eq >= 0 ? a.slice(eq + 1) : args[i + 1];
        if (!v || v.startsWith("--")) return { code: EXIT.USAGE, text: `ra experience: ${name} needs a value. Usage: ${usage}` };
        flagValues.set(name, v);
        if (eq < 0) i++;
        continue;
      }
      return { code: EXIT.USAGE, text: `ra experience: unknown flag '${id(name, "flag")}'. Usage: ${usage}` };
    }
    positional.push(a);
  }
  const sub = positional[0] ?? "list";
  const flagValue = (name: string): string | undefined => flagValues.get(name);
  const misapplied = (flag: string, only: string) =>
    flagValues.has(flag) || args.includes(flag)
      ? sub !== only
        ? { code: EXIT.USAGE, text: `ra experience: ${flag} applies only to ${only} (fix: ra experience ${only} ${flag} <value>)` }
        : null
      : null;
  for (const [flag, only] of [["--class", "list"], ["--fingerprint", "search"], ["--category", "search"], ["--out", "export"], ["--training", "export"]] as const) {
    const bad = misapplied(flag, only);
    if (bad) return bad;
  }
  if ((sub === "list" || sub === "export") && positional.length > 1) {
    return { code: EXIT.USAGE, text: `ra experience ${id(sub, "subcommand")}: unexpected argument '${id(positional[1], "argument")}'. Usage: ${usage}` };
  }
  if (sub === "show" && positional.length > 2) {
    return { code: EXIT.USAGE, text: `ra experience show: unexpected argument '${id(positional[2], "argument")}'. Usage: ra experience show <id> [--json]` };
  }

  let store: ExperienceStore;
  let exportEnabled: boolean;
  try {
    if (opts.store) {
      store = opts.store;
      exportEnabled = opts.exportEnabled ?? false;
    } else {
      ({ store, exportEnabled } = storeFromConfig(opts.root));
    }
  } catch (e) {
    return { code: EXIT.CONFIG, text: `ra experience: ${prose(e instanceof Error ? e.message : String(e), "error")}` };
  }

  if (sub === "list") {
    const cls = flagValue("--class");
    if (cls && !(MEMORY_CLASSES as readonly string[]).includes(cls)) {
      return { code: EXIT.USAGE, text: `ra experience list: unknown --class '${id(cls, "--class")}' (expected ${MEMORY_CLASSES.join(" | ")})` };
    }
    const records = store.list(cls ? { memoryClass: cls as MemoryClass } : {});
    return {
      code: EXIT.OK,
      text: records.length ? boundedRecords(records, formatRecord) : "experience store is empty (verified solutions are recorded after independently-verified task completions)",
      data: { records },
    };
  }

  if (sub === "show") {
    const id = positional[1];
    if (!id) return { code: EXIT.USAGE, text: "ra experience show: missing record id. Usage: ra experience show <id> [--json]" };
    const rec = store.get(id);
    if (!rec) return { code: EXIT.RUNTIME, text: `ra experience show: no record '${boundCliText(id, "id", "experience")}' (ra experience list shows ids)` };
    return { code: EXIT.OK, text: formatRecord(rec), data: rec };
  }

  if (sub === "search") {
    const text = positional.slice(1).join(" ").trim();
    const fingerprint = flagValue("--fingerprint");
    const category = flagValue("--category");
    if (!text && !fingerprint && !category) {
      return { code: EXIT.USAGE, text: 'ra experience search: provide query text, --fingerprint <hash>, or --category <name>' };
    }
    const hits = store.search({
      ...(text ? { text } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      ...(category ? { category } : {}),
    });
    return {
      code: EXIT.OK,
      text: hits.length
        ? boundedRecords(hits, (h) => `[score ${typeof h.score === "number" && Number.isFinite(h.score) ? h.score.toFixed(2) : "unknown"} — ${boundCliJoin(h.reasons, "experience", ", ", "reasons", 512, 10)}]\n${formatRecord(h.record)}`)
        : "no experience records match (retrieval runs before escalation; a miss means the problem is new to this system)",
      data: { hits: hits.map((h) => ({ score: h.score, reasons: h.reasons, record: h.record })) },
    };
  }

  if (sub === "export") {
    if (!args.includes("--training")) {
      return { code: EXIT.USAGE, text: "ra experience export: only --training is supported (sanitized JSONL from verified records; export only, no training). Usage: ra experience export --training [--out <path>]" };
    }
    let jsonl: string;
    try {
      jsonl = store.exportTraining({ enabled: exportEnabled });
    } catch (e) {
      return { code: EXIT.USAGE, text: `ra experience export: ${prose(e instanceof Error ? e.message : String(e), "error")}` };
    }
    const out = flagValue("--out");
    if (out) {
      try {
        writeFileSync(out, jsonl, "utf-8");
      } catch (e) {
        return { code: EXIT.RUNTIME, text: `ra experience export: cannot write to '${prose(out, "--out")}': ${prose(e instanceof Error ? e.message : String(e), "error")} (fix: pass a writable --out path)` };
      }
      const count = jsonl.trim().split("\n").length - 1;
      return { code: EXIT.OK, text: `training-data export written to ${prose(out, "--out")} (${count} verified records; header labelled: not training, no weights modified)`, data: { out, records: count } };
    }
    return { code: EXIT.OK, text: jsonl.trimEnd(), data: { jsonl } };
  }

  return { code: EXIT.USAGE, text: `ra experience: unknown subcommand '${id(sub, "subcommand")}'. Usage: ra experience list|show|search|export [--json]` };
}
