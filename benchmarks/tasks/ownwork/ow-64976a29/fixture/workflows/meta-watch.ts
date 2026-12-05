// meta-watch — the daily model-ranking watch as a saved workflow
// (P5.3). A zero-token tool step fetches today's ranking snapshot,
// a deterministic scout tool measures rank movement against the
// previous snapshot, and a branch routes on the verdict: movement
// at or above threshold drafts a META_LOG entry (docs/META_LOG.md
// format — dated, sources linked, claims marked CONFIRMED /
// CORRECTED / EXTENDED) plus the matrix-refresh candidate list;
// below threshold records a no-change note. Each path ends in a
// step-summary gate on its docs step.
//
// File channel (2026-12-05, first live fetch): step summaries are
// compressed returns (~1200 chars, legion/context.ts) — a real
// 25-row ranking JSON does not survive them, and the first live run
// proved it (rows truncated mid-JSON, normalize fell back to
// empty). Snapshots therefore travel by file: snapshot-fetch writes
// rows to the `snapshotFile` input path, snapshot-normalize
// validates + rank-sorts in place, snapshot-scout reads the file
// and prints only bounded verdict lines (top-10 movers). Movement
// math is a tool, never an LLM guess, in both modes.
//
// Live seam (fixture-proven 2026-12-04; live sources configured +
// first live fetch 2026-12-05): pass source URLs in the `sources`
// input and snapshot-fetch GETs each ranking page (JSON array or
// HTML table) into the snapshot file. HTML parsing is table-aware:
// only tables whose header row names a Model column contribute rows
// (rank = first cell, model = second, first occurrence wins) —
// ranking pages carry sibling tables (apps, labs, 30-day windows)
// whose rows must never enter a model snapshot. Live sources are
// configured in workflows/meta-watch.sources.json and invoked daily
// by scripts/meta-watch-daily.ts (ra/src/meta-watch/daily.ts),
// which persists each day's snapshot under benchmarks/meta-watch/
// so movement is measured day-over-day. A fetch failure (HTTP
// error, timeout) fails the run by name — no partial META_LOG draft
// is ever produced from a half-fetched snapshot, and no snapshot is
// saved. With `sources` empty, the caller-supplied `snapshot` input
// is used as before (recorded runs need no network).
//
// Gate shape note: the runner skips a step whose dependency was
// skipped, so one gate depending on both docs steps could never
// run — each branch path carries its own gate. Gate `includes` is
// a static string, so the gates pin the dated "meta-watch" entry
// header; the entry's date value rides in that header line and is
// pinned by ra/tests/adoption-meta-watch.test.ts.
//
// The drafted entry is returned as the run result (step summaries
// are the only thing that flows upward); landing it in
// docs/META_LOG.md and feeding candidates to
// workflows/matrix-refresh.ts stays a same-day operator step, per
// the META_LOG contract.

import { defineWorkflow } from "../ra/src/workflows/index.ts";
import { resolveHarnessDetailed } from "../ra/src/harness/matrix.ts";

export default defineWorkflow({
  name: "meta-watch",
  description:
    "Daily meta watch: fetch a ranking snapshot (live sources or supplied rows) to a snapshot file, measure rank movement vs the previous snapshot with a deterministic scout tool; movement at or above threshold drafts a META_LOG entry + matrix-refresh candidates, otherwise records no-change (P5.3)",
  inputs: {
    snapshot: {
      type: "json",
      default: [],
      description: "Today's ranking snapshot: [{model, rank, source}]. Used when `sources` is empty (recorded runs / caller-fetched snapshots).",
    },
    sources: {
      type: "json",
      default: [],
      description: "Ranking page URLs to fetch live (JSON array or HTML table per page). Non-empty overrides `snapshot`; a fetch failure fails the run by name.",
    },
    fetchTimeoutMs: {
      type: "number",
      default: 15_000,
      description: "Per-source fetch deadline for the snapshot-fetch tool worker.",
    },
    snapshotFile: {
      type: "string",
      default: ".ra/meta-watch/snapshot.json",
      description: "Where snapshot-fetch writes fetched rows and snapshot-scout reads them (relative to the run cwd). Step summaries are compressed to ~1200 chars and cannot carry a full ranking.",
    },
    previous: {
      type: "json",
      default: [],
      description: "Previous ranking snapshot, same [{model, rank, source}] shape — movement is measured against this.",
    },
    threshold: {
      type: "number",
      default: 3,
      description: "Rank positions: movement at or above this drafts a META_LOG entry.",
    },
    date: {
      type: "string",
      required: true,
      description: "Entry date, YYYY-MM-DD.",
    },
  },
  budgetTokens: 150_000,
  tools: {
    "snapshot-fetch": {
      command: [
        "bun",
        "-e",
        'const UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 RA/1.0";const fail=m=>{console.error("snapshot-fetch: "+m);process.exit(1)};let urls;try{urls=JSON.parse(process.argv[1]??"[]")}catch{fail("sources: invalid JSON")}if(!Array.isArray(urls))fail("sources: must be a JSON array of URLs");const timeoutMs=Number(process.argv[2]??15000);const file=process.argv[3]??".ra/meta-watch/snapshot.json";const strip=s=>s.replace(/<[^>]*>/g," ").replace(/&amp;/g,"&").replace(/\\s+/g," ").trim();const rows=[];for(const url of urls){let res;try{res=await fetch(String(url),{headers:{"User-Agent":UA},signal:AbortSignal.timeout(timeoutMs)})}catch(e){const name=e&&e.name?String(e.name):"";if(name==="TimeoutError"||name==="AbortError")fail(String(url)+" -> timeout after "+timeoutMs+"ms");fail(String(url)+" -> "+(e&&e.message?String(e.message):String(e)))}if(!res.ok)fail(String(url)+" -> HTTP "+res.status);const body=await res.text();const host=(()=>{try{return new URL(String(url)).host}catch{return "unknown"}})();const trimmed=body.trim();if(trimmed.startsWith("[")||trimmed.startsWith("{")){let data;try{data=JSON.parse(trimmed)}catch{fail(String(url)+" -> invalid JSON")}const list=Array.isArray(data)?data:Array.isArray(data.data)?data.data:null;if(!list)fail(String(url)+" -> JSON without a rows array");for(const r of list){const model=r&&(typeof r.model==="string"?r.model:typeof r.name==="string"?r.name:null);const rank=r&&typeof r.rank==="number"?r.rank:null;if(model&&rank!=null)rows.push({model:model,rank:rank,source:r&&typeof r.source==="string"?r.source:host})}}else{const tables=body.match(/<table[\\s>][\\s\\S]*?<\\/table>/gi)??[body];const cellsOf=tr=>[...tr.matchAll(/<t[dh][^>]*>([\\s\\S]*?)<\\/t[dh]>/gi)].map(m=>strip(m[1]));const trsOf=t=>t.match(/<tr[\\s>][\\s\\S]*?<\\/tr>/gi)??[];const modelTables=tables.filter(t=>{const first=trsOf(t)[0];return first&&cellsOf(first).some(c=>/model/i.test(c))});const hasHeader=tables.some(t=>{const first=trsOf(t)[0];return first&&/<th[\\s>]/i.test(first)});const useTables=modelTables.length?modelTables:hasHeader?[]:tables;const seen=new Set();for(const t of useTables){for(const tr of trsOf(t)){const cells=cellsOf(tr);if(cells.length<2||!/^\\d+$/.test(cells[0]))continue;const model=cells[1];if(!/[A-Za-z]/.test(model)||seen.has(model))continue;seen.add(model);rows.push({model:model,rank:Number(cells[0]),source:host})}}}}rows.sort((a,b)=>a.rank-b.rank);const fs=await import("node:fs");const path=await import("node:path");try{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(rows))}catch(e){fail("cannot write "+file+": "+(e&&e.message?String(e.message):String(e)))}console.log("snapshot-fetch-ok rows="+rows.length+" file="+file);',
      ],
      description: "Fetch ranking pages (JSON array or HTML table) into the snapshot file as [{model, rank, source}] rows; any fetch failure exits nonzero with a named snapshot-fetch error",
      timeoutMs: 120_000,
      outputCapLines: 5,
    },
    "snapshot-normalize": {
      command: [
        "bun",
        "-e",
        'const fs=await import("node:fs");const path=await import("node:path");const file=process.argv[1]??".ra/meta-watch/snapshot.json";const parse=t=>{try{const v=JSON.parse(t??"[]");return Array.isArray(v)?v:null}catch{return null}};let fetched=[];if(fs.existsSync(file)){fetched=parse(fs.readFileSync(file,"utf8"));if(!fetched){console.error("snapshot: invalid JSON in "+file);process.exit(1)}}const supplied=parse(process.argv[2]);if(!supplied){console.error("snapshot: invalid JSON");process.exit(1)}const rows=fetched.length?fetched:supplied;const clean=rows.filter(r=>r&&typeof r.model==="string"&&typeof r.rank==="number").map(r=>({model:r.model,rank:r.rank,source:typeof r.source==="string"?r.source:"unknown"})).sort((a,b)=>a.rank-b.rank);try{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(clean))}catch{console.error("snapshot: cannot write "+file);process.exit(1)}console.log("snapshot-normalize-ok rows="+clean.length);',
      ],
      description: "Validate + rank-sort the snapshot in place: fetched rows from the snapshot file when present, else the caller-supplied snapshot input",
      timeoutMs: 30_000,
      outputCapLines: 5,
    },
    "snapshot-scout": {
      command: [
        "bun",
        "-e",
        'const fs=await import("node:fs");const file=process.argv[1]??".ra/meta-watch/snapshot.json";let snapshot;try{snapshot=JSON.parse(fs.readFileSync(file,"utf8"))}catch{console.error("snapshot-scout: cannot read "+file);process.exit(1)}if(!Array.isArray(snapshot)){console.error("snapshot-scout: "+file+" is not a rows array");process.exit(1)}const parse=t=>{try{const v=JSON.parse(t??"[]");return Array.isArray(v)?v:[]}catch{return[]}};const previous=parse(process.argv[2]);const threshold=Number(process.argv[3]??3);const prevRank=new Map(previous.filter(r=>r&&typeof r.model==="string"&&typeof r.rank==="number").map(r=>[r.model,r.rank]));const nowRank=new Map(snapshot.map(r=>[r.model,r.rank]));const moves=snapshot.filter(r=>prevRank.has(r.model)).map(r=>({model:r.model,from:prevRank.get(r.model),to:r.rank,delta:Math.abs(r.rank-prevRank.get(r.model)),source:typeof r.source==="string"?r.source:"unknown"})).sort((a,b)=>b.delta-a.delta||a.model.localeCompare(b.model));const delta=moves.length?moves[0].delta:0;const verdict=delta>=threshold?"above":"below";const cap=names=>names.length<=20?names.join(", "):names.slice(0,20).join(", ")+" (+"+(names.length-20)+" more)";const entrants=snapshot.filter(r=>!prevRank.has(r.model)).map(r=>r.model);const dropouts=previous.filter(r=>r&&typeof r.model==="string"&&!nowRank.has(r.model)).map(r=>r.model);const lines=["delta="+delta+" verdict="+verdict+" threshold="+threshold];for(const m of moves.slice(0,10))lines.push("move | "+m.model+" | "+m.from+"->"+m.to+" | delta="+m.delta+" | source="+m.source);if(moves.length>10)lines.push("moves-truncated: "+(moves.length-10)+" more shared models (full movement in "+file+")");lines.push("top-mover: "+(moves.length?moves[0].model:"none"));lines.push("entrants: "+(entrants.length?cap(entrants):"none"));lines.push("dropouts: "+(dropouts.length?cap(dropouts):"none"));if(!moves.length)lines.push("note: no shared models between snapshots — movement unmeasurable, treated as below threshold");console.log(lines.join("\\n"));',
      ],
      description: "Measure rank movement from the snapshot file vs the previous snapshot; prints bounded verdict lines (delta, top-10 movers with sources, entrants/dropouts)",
      timeoutMs: 30_000,
      outputCapLines: 20,
    },
  },
  steps: [
    {
      kind: "tool",
      id: "fetch-sources",
      title: "fetch ranking sources into the snapshot file (live seam; empty sources = no fetch)",
      tool: "snapshot-fetch",
      args: { argv: ["{input.sources}", "{input.fetchTimeoutMs}", "{input.snapshotFile}"] },
    },
    {
      // A failed fetch (nonzero tool exit → testStatus fail) must fail
      // the run by name: route to a gate that cannot pass, so the run
      // ends failed with the snapshot-fetch error as its result and
      // no META_LOG draft is produced from a half-fetched snapshot.
      kind: "branch",
      id: "fetch-route",
      title: "route on fetch outcome",
      on: "fetch-sources",
      when: { field: "testStatus", equals: "pass" },
      then: "read-sources",
      else: "fetch-failed",
    },
    {
      kind: "gate",
      id: "fetch-failed",
      title: "fetch failure stops the run (named snapshot-fetch error is the result)",
      check: { kind: "step-summary", step: "fetch-sources", includes: "snapshot-fetch-ok" },
      inputs: ["fetch-sources"],
    },
    {
      kind: "tool",
      id: "read-sources",
      title: "normalise the snapshot file (fetched rows or snapshot input)",
      tool: "snapshot-normalize",
      args: { argv: ["{input.snapshotFile}", "{input.snapshot}"] },
      inputs: ["fetch-sources"],
    },
    {
      kind: "tool",
      id: "scout",
      title: "measure rank movement vs previous snapshot (deterministic tool)",
      tool: "snapshot-scout",
      args: { argv: ["{input.snapshotFile}", "{input.previous}", "{input.threshold}"] },
      inputs: ["read-sources"],
    },
    {
      kind: "branch",
      id: "route",
      title: "route on movement verdict",
      on: "scout",
      when: { field: "summaryIncludes", includes: "verdict=above" },
      then: "draft-entry",
      else: "no-change",
    },
    {
      kind: "agent",
      id: "draft-entry",
      title: "draft META_LOG entry + matrix-refresh candidates",
      role: "docs",
      prompt:
        "Draft today's META_LOG entry, the matrix-refresh candidate list, and the profile-iterate candidate list. The scout found ranking movement at or above threshold. Follow docs/META_LOG.md format: dated entry, sources linked, claims marked CONFIRMED / CORRECTED / EXTENDED, actionable items become ROADMAP items the same day. Do not invent benchmark numbers — use placeholders where human verification against sources is owed.\n\nDATE:{input.date}\nSCOUT:{scout.summary}\nSNAPSHOT-FILE:{input.snapshotFile}\n\nThe scout's move lines name each mover with its source; the full snapshot rows live in SNAPSHOT-FILE (read it for complete evidence — the scout prints the top 10 movers). Draft: header \"## <date> — meta-watch: ranking movement above threshold\"; the scout evidence (delta, top mover, per-model moves with sources); CONFIRMED lines for each model that moved at or above threshold; CORRECTED and EXTENDED placeholder lines; then \"### Matrix-refresh candidates\" naming those models (they feed workflows/matrix-refresh.ts); then \"### Profile-iterate candidates\": for each mover at or above threshold that resolves to a dedicated harness profile (resolve with `ra harness resolve <model>`; generic/inferred-generic resolutions are matrix-refresh candidates only), one line \"- <model> (profile <id>): ra harness iterate <id> --from <latest live summary> — ranking moved <from>-><to>\" (P5.2 refresh cadence: a ranking move re-opens the profile's tuning evidence). Return the entry text only.",
      inputs: ["scout", "read-sources"],
      budgetTokens: 30_000,
    },
    {
      kind: "agent",
      id: "no-change",
      title: "record no-change note",
      role: "docs",
      prompt:
        "Draft today's meta-watch note. The scout found no ranking movement at or above threshold.\n\nDATE:{input.date}\nSCOUT:{scout.summary}\n\nWrite: header \"## <date> — meta-watch: no ranking change above threshold\"; the scout evidence (delta and threshold); one line stating there are no META_LOG claims to verify and no matrix-refresh candidates today. Return the note text only.",
      inputs: ["scout"],
      budgetTokens: 15_000,
    },
    {
      kind: "gate",
      id: "entry-gate",
      title: "drafted entry carries its dated meta-watch header",
      check: { kind: "step-summary", step: "draft-entry", includes: "meta-watch" },
      inputs: ["draft-entry"],
    },
    {
      kind: "gate",
      id: "quiet-gate",
      title: "no-change note carries its dated meta-watch header",
      check: { kind: "step-summary", step: "no-change", includes: "meta-watch" },
      inputs: ["no-change"],
    },
  ],
  recordedHandlers: {
    "draft-entry": (prompt) => {
      const date = prompt.match(/DATE:(\S+)/)?.[1] ?? "undated";
      const threshold = Number(prompt.match(/threshold=(\d+(?:\.\d+)?)/)?.[1] ?? 3);
      const delta = prompt.match(/delta=(\d+)/)?.[1] ?? "?";
      const moves = [...prompt.matchAll(/move \| ([^|]+?) \| (\d+)->(\d+) \| delta=(\d+) \| source=([^\n]+)/g)].map((m) => ({
        model: m[1]!.trim(),
        from: Number(m[2]),
        to: Number(m[3]),
        delta: Number(m[4]),
        source: m[5]!.trim(),
      }));
      const candidates = moves.filter((m) => m.delta >= threshold);
      const truncated = prompt.includes("moves-truncated:");
      const confirmed = candidates.length
        ? candidates.map((m) => `- CONFIRMED: ${m.model} moved ${m.from}->${m.to} (delta=${m.delta}, source: ${m.source}) in today's snapshot.`)
        : ["- CONFIRMED: (placeholder — scout reported movement at or above threshold; name the mover after source verification)"];
      // P5.2 cadence: a mover with a dedicated harness profile also
      // re-opens its tuning evidence — emit an iterate candidate.
      // Snapshot rows carry display names ("Claude Opus 4.5"); the
      // resolver matches model ids, so try the slugified form too.
      // Only exact/alias matches count — an inferred profile is not
      // in the matrix and cannot be iterated.
      const iterateCandidates = candidates.flatMap((m) => {
        const slug = m.model.toLowerCase().replace(/[^a-z0-9.]+/g, "-");
        const direct = resolveHarnessDetailed(m.model);
        const { profile, source } =
          direct.source === "exact" || direct.source === "alias" ? direct : resolveHarnessDetailed(slug);
        if (source !== "exact" && source !== "alias") return [];
        return [`- ${m.model} (profile ${profile.id}, ${source} match): ra harness iterate ${profile.id} --from <latest live summary> — ranking moved ${m.from}->${m.to}`];
      });
      return [
        `## ${date} — meta-watch: ranking movement above threshold`,
        "",
        `Scout evidence: delta=${delta} verdict=above threshold=${threshold}; top-mover: ${moves.length ? moves[0]!.model : "see scout step"}.`,
        "",
        "### Claims (verify against sources before landing)",
        ...confirmed,
        "- CORRECTED: (placeholder — any seed claim this movement contradicts)",
        "- EXTENDED: (placeholder — context the movement adds beyond the seed)",
        "",
        "### Matrix-refresh candidates",
        ...(candidates.length ? candidates.map((m) => `- ${m.model}`) : ["- (placeholder — movers at or above threshold)"]),
        ...(truncated ? ["- (scout printed the top 10 movers; full movement is in the snapshot file — check it before landing)"] : []),
        "",
        "### Profile-iterate candidates",
        ...(iterateCandidates.length ? iterateCandidates : ["- none (movers resolve to the generic profile — matrix-refresh candidates only)"]),
        "",
        "Feed candidates to workflows/matrix-refresh.ts; actionable items become ROADMAP items the same day.",
      ].join("\n");
    },
    "no-change": (prompt) => {
      const date = prompt.match(/DATE:(\S+)/)?.[1] ?? "undated";
      const delta = prompt.match(/delta=(\d+)/)?.[1] ?? "?";
      const threshold = prompt.match(/threshold=(\d+(?:\.\d+)?)/)?.[1] ?? "3";
      return [
        `## ${date} — meta-watch: no ranking change above threshold`,
        "",
        `Scout evidence: delta=${delta} verdict=below threshold=${threshold}. No model moved at or above threshold; no META_LOG claims to verify and no matrix-refresh candidates today.`,
      ].join("\n");
    },
  },
});
