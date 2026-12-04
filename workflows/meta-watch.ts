// meta-watch — the daily model-ranking watch as a saved workflow
// (P5.3). A zero-token tool step normalises today's ranking
// snapshot, a scout compares it with the previous snapshot and
// reports the largest rank movement, and a branch routes on the
// verdict: movement at or above threshold drafts a META_LOG entry
// (docs/META_LOG.md format — dated, sources linked, claims marked
// CONFIRMED / CORRECTED / EXTENDED) plus the matrix-refresh
// candidate list; below threshold records a no-change note. Each
// path ends in a step-summary gate on its docs step.
//
// Live seam (proven vs a fixture HTTP server, P6 2026-12-04): pass
// source URLs in the `sources` input and the zero-token
// `snapshot-fetch` tool worker GETs each ranking page (JSON array or
// HTML table), normalises rows to {model, rank, source}, and feeds
// them to the same normalize → scout → branch path the input
// snapshot uses. Live sources (OpenRouter usage, BenchLeader, the
// Ollama library) differ only by URL config. A fetch failure (HTTP
// error, timeout) fails the run by name — no partial META_LOG draft
// is ever produced from a half-fetched snapshot. With `sources`
// empty, the caller-supplied `snapshot` input is used as before
// (recorded runs need no network).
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

interface SnapshotRow {
  model: string;
  rank: number;
  source: string;
}

function parseSnapshot(text: string | undefined): SnapshotRow[] {
  if (!text) return [];
  try {
    const rows = JSON.parse(text) as unknown;
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((r): r is SnapshotRow => !!r && typeof r === "object" && typeof (r as SnapshotRow).model === "string" && typeof (r as SnapshotRow).rank === "number")
      .map((r) => ({ model: r.model, rank: r.rank, source: typeof r.source === "string" ? r.source : "unknown" }));
  } catch {
    return [];
  }
}

function labelled(prompt: string, label: string): string | undefined {
  return prompt.match(new RegExp(`${label}:(\\[.*\\])`))?.[1];
}

export default defineWorkflow({
  name: "meta-watch",
  description:
    "Daily meta watch: compare a ranking snapshot ([{model, rank, source}]) against the previous snapshot; movement at or above threshold drafts a META_LOG entry + matrix-refresh candidates, otherwise records no-change (P5.3)",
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
        'const UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 RA/1.0";const fail=m=>{console.error("snapshot-fetch: "+m);process.exit(1)};let urls;try{urls=JSON.parse(process.argv[1]??"[]")}catch{fail("sources: invalid JSON")}if(!Array.isArray(urls))fail("sources: must be a JSON array of URLs");const timeoutMs=Number(process.argv[2]??15000);const strip=s=>s.replace(/<[^>]*>/g," ").replace(/&amp;/g,"&").replace(/\\s+/g," ").trim();const rows=[];for(const url of urls){let res;try{res=await fetch(String(url),{headers:{"User-Agent":UA},signal:AbortSignal.timeout(timeoutMs)})}catch(e){const name=e&&e.name?String(e.name):"";if(name==="TimeoutError"||name==="AbortError")fail(String(url)+" -> timeout after "+timeoutMs+"ms");fail(String(url)+" -> "+(e&&e.message?String(e.message):String(e)))}if(!res.ok)fail(String(url)+" -> HTTP "+res.status);const body=await res.text();const host=(()=>{try{return new URL(String(url)).host}catch{return "unknown"}})();const trimmed=body.trim();if(trimmed.startsWith("[")||trimmed.startsWith("{")){let data;try{data=JSON.parse(trimmed)}catch{fail(String(url)+" -> invalid JSON")}const list=Array.isArray(data)?data:Array.isArray(data.data)?data.data:null;if(!list)fail(String(url)+" -> JSON without a rows array");for(const r of list){const model=r&&(typeof r.model==="string"?r.model:typeof r.name==="string"?r.name:null);const rank=r&&typeof r.rank==="number"?r.rank:null;if(model&&rank!=null)rows.push({model:model,rank:rank,source:r&&typeof r.source==="string"?r.source:host})}}else{const trs=body.match(/<tr[\\s>][\\s\\S]*?<\\/tr>/gi)??[];for(const tr of trs){const cells=[...tr.matchAll(/<t[dh][^>]*>([\\s\\S]*?)<\\/t[dh]>/gi)].map(m=>strip(m[1]));const rankCell=cells.find(c=>/^\\d+$/.test(c));const modelCell=cells.find(c=>/[A-Za-z]/.test(c)&&!/^\\d+$/.test(c));if(rankCell&&modelCell)rows.push({model:modelCell,rank:Number(rankCell),source:host})}}}rows.sort((a,b)=>a.rank-b.rank);console.log(JSON.stringify(rows));',
      ],
      description: "Fetch ranking pages (JSON array or HTML table) and normalise to [{model, rank, source}] rows; any fetch failure exits nonzero with a named snapshot-fetch error",
      timeoutMs: 120_000,
      outputCapLines: 5,
    },
    "snapshot-normalize": {
      command: [
        "bun",
        "-e",
        'const parse=t=>{try{const v=JSON.parse(t??"[]");return Array.isArray(v)?v:null}catch{return null}};const fetched=parse(process.argv[1]);const supplied=parse(process.argv[2]);const rows=fetched&&fetched.length?fetched:supplied;if(!rows){console.error("snapshot: invalid JSON");process.exit(1)}const clean=rows.filter(r=>r&&typeof r.model==="string"&&typeof r.rank==="number").map(r=>({model:r.model,rank:r.rank,source:typeof r.source==="string"?r.source:"unknown"})).sort((a,b)=>a.rank-b.rank);console.log(JSON.stringify(clean));',
      ],
      description: "Validate + rank-sort the snapshot: fetched rows when sources were fetched, else the caller-supplied snapshot input",
      timeoutMs: 30_000,
      outputCapLines: 5,
    },
  },
  steps: [
    {
      kind: "tool",
      id: "fetch-sources",
      title: "fetch ranking sources (live seam; empty sources = no fetch)",
      tool: "snapshot-fetch",
      args: { argv: ["{input.sources}", "{input.fetchTimeoutMs}"] },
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
      title: "read ranking sources (fetched rows or snapshot input)",
      tool: "snapshot-normalize",
      args: { argv: ["{fetch-sources.summary}", "{input.snapshot}"] },
      inputs: ["fetch-sources"],
    },
    {
      kind: "agent",
      id: "scout",
      title: "measure rank movement vs previous snapshot",
      role: "scout",
      prompt:
        "You are the meta-watch scout for the daily model-ranking watch. Compare today's snapshot with the previous snapshot and report the largest rank movement. Do not invent rankings — use only the snapshots below.\n\nDATE:{input.date}\nTHRESHOLD:{input.threshold}\nSNAPSHOT:{read-sources.summary}\nPREVIOUS:{input.previous}\n\nSnapshot shape: JSON array of model/rank/source rows. Movement for a model present in both snapshots is |rank - previous rank|. Report the maximum movement on the first line exactly as \"delta=<n> verdict=above threshold=<t>\" when delta >= THRESHOLD, else \"delta=<n> verdict=below threshold=<t>\". Then one line per shared model: \"move | <model> | <old>-><new> | delta=<n>\". Then \"top-mover: <model>\", \"entrants: <comma list or none>\" (in SNAPSHOT only) and \"dropouts: <comma list or none>\" (in PREVIOUS only). Live runs fetch the ranking pages through the snapshot-fetch tool step (sources input); recorded runs compare the supplied snapshots deterministically.",
      inputs: ["read-sources"],
      budgetTokens: 20_000,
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
        "Draft today's META_LOG entry, the matrix-refresh candidate list, and the profile-iterate candidate list. The scout found ranking movement at or above threshold. Follow docs/META_LOG.md format: dated entry, sources linked, claims marked CONFIRMED / CORRECTED / EXTENDED, actionable items become ROADMAP items the same day. Do not invent benchmark numbers — use placeholders where human verification against sources is owed.\n\nDATE:{input.date}\nSCOUT:{scout.summary}\nSNAPSHOT:{read-sources.summary}\n\nDraft: header \"## <date> — meta-watch: ranking movement above threshold\"; the scout evidence (delta, top mover, per-model moves with sources from SNAPSHOT); CONFIRMED lines for each model that moved at or above threshold; CORRECTED and EXTENDED placeholder lines; then \"### Matrix-refresh candidates\" naming those models (they feed workflows/matrix-refresh.ts); then \"### Profile-iterate candidates\": for each mover at or above threshold that resolves to a dedicated harness profile (resolve with `ra harness resolve <model>`; generic/inferred-generic resolutions are matrix-refresh candidates only), one line \"- <model> (profile <id>): ra harness iterate <id> --from <latest live summary> — ranking moved <from>-><to>\" (P5.2 refresh cadence: a ranking move re-opens the profile's tuning evidence). Return the entry text only.",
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
    scout: (prompt) => {
      const threshold = Number(prompt.match(/THRESHOLD:(\d+(?:\.\d+)?)/)?.[1] ?? 3);
      const snapshot = parseSnapshot(labelled(prompt, "SNAPSHOT"));
      const previous = parseSnapshot(labelled(prompt, "PREVIOUS"));
      const prevRank = new Map(previous.map((r) => [r.model, r.rank]));
      const nowRank = new Map(snapshot.map((r) => [r.model, r.rank]));
      const moves = snapshot
        .filter((r) => prevRank.has(r.model))
        .map((r) => ({ model: r.model, from: prevRank.get(r.model)!, to: r.rank, delta: Math.abs(r.rank - prevRank.get(r.model)!) }))
        .sort((a, b) => b.delta - a.delta || a.model.localeCompare(b.model));
      const delta = moves.length ? moves[0]!.delta : 0;
      const verdict = delta >= threshold ? "above" : "below";
      const entrants = snapshot.filter((r) => !prevRank.has(r.model)).map((r) => r.model);
      const dropouts = previous.filter((r) => !nowRank.has(r.model)).map((r) => r.model);
      const lines = [
        `delta=${delta} verdict=${verdict} threshold=${threshold}`,
        ...moves.map((m) => `move | ${m.model} | ${m.from}->${m.to} | delta=${m.delta}`),
        `top-mover: ${moves.length ? moves[0]!.model : "none"}`,
        `entrants: ${entrants.length ? entrants.join(", ") : "none"}`,
        `dropouts: ${dropouts.length ? dropouts.join(", ") : "none"}`,
      ];
      if (!moves.length) lines.push("note: no shared models between snapshots — movement unmeasurable, treated as below threshold");
      return lines.join("\n");
    },
    "draft-entry": (prompt) => {
      const date = prompt.match(/DATE:(\S+)/)?.[1] ?? "undated";
      const threshold = Number(prompt.match(/threshold=(\d+(?:\.\d+)?)/)?.[1] ?? 3);
      const delta = prompt.match(/delta=(\d+)/)?.[1] ?? "?";
      const snapshot = parseSnapshot(labelled(prompt, "SNAPSHOT"));
      const sourceOf = new Map(snapshot.map((r) => [r.model, r.source]));
      const moves = [...prompt.matchAll(/move \| ([^|]+?) \| (\d+)->(\d+) \| delta=(\d+)/g)].map((m) => ({
        model: m[1]!.trim(),
        from: Number(m[2]),
        to: Number(m[3]),
        delta: Number(m[4]),
      }));
      const candidates = moves.filter((m) => m.delta >= threshold);
      const confirmed = candidates.length
        ? candidates.map((m) => `- CONFIRMED: ${m.model} moved ${m.from}->${m.to} (delta=${m.delta}, source: ${sourceOf.get(m.model) ?? "snapshot"}) in today's snapshot.`)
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
