// profile-iterate — one tuned-profile iteration as a saved workflow
// (P5.2). A zero-token tool step reads the source bench summary and
// its rows, a scout analyses the failure classes, a builder drafts
// the edit proposal (deterministic generator: ra/src/harness/
// iterate.ts — the same code `ra harness iterate` runs), a dry gate
// check judges the profile's current live pair without writing
// state, the smoke gate proves the matrix still gates green, and a
// docs step reports the proposal + the exact live validation
// commands. The workflow NEVER applies a proposal: apply-proposal
// stays an operator act after live numbers land.
//
// Recorded lanes are real deterministic work: the builder handler
// calls buildProposal directly, so a recorded run produces a real
// proposal file under benchmarks/proposals/ from whatever summary
// it is fed (synthetic fixtures in tests; live summaries in P5.1+).
// Live builders run the same generator through the CLI.

import { join } from "node:path";
import { defineWorkflow } from "../ra/src/workflows/index.ts";
import { classifyFailure, type FailureClass } from "../ra/src/harness/failures.ts";
import { buildProposal, loadBenchSummaries, loadSummaryRows } from "../ra/src/harness/iterate.ts";
import { listHarnessProfiles } from "../ra/src/harness/matrix.ts";

interface SummaryDigest {
  runId: string;
  suite: string;
  live: boolean;
  scaffoldVersion: string;
  profileId: string;
  passAt1: number | null;
  failures: Array<{ taskId: string; failureClass?: string; verifyError?: string; failedChecks?: string[] }>;
}

function parseDigest(text: string | undefined): SummaryDigest | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as SummaryDigest;
    return v && typeof v.runId === "string" && Array.isArray(v.failures) ? v : null;
  } catch {
    return null;
  }
}

function labelled(prompt: string, label: string): string | undefined {
  return prompt.match(new RegExp(`${label}:(\\{.*\\})`))?.[1];
}

function classCounts(digest: SummaryDigest): Partial<Record<FailureClass, number>> {
  const counts: Partial<Record<FailureClass, number>> = {};
  for (const f of digest.failures) {
    const cls = classifyFailure({ failureClass: f.failureClass, verifyError: f.verifyError, failedChecks: f.failedChecks });
    counts[cls] = (counts[cls] ?? 0) + 1;
  }
  return counts;
}

export default defineWorkflow({
  name: "profile-iterate",
  description:
    "One P5.2 profile iteration: read a bench summary, analyse failure classes, draft an edit proposal (benchmarks/proposals/), dry-check the regression gate, smoke-gate the matrix, report validation commands. Never applies — apply-proposal is an operator act after live numbers.",
  inputs: {
    profile: { type: "string", required: true, description: "Harness profile id to iterate (ra harness list)." },
    runId: { type: "string", required: true, description: "Source bench summary runId (benchmarks/runs/<runId>-summary.json)." },
    date: { type: "string", required: true, description: "Run date, YYYY-MM-DD." },
  },
  budgetTokens: 60_000,
  tools: {
    "summary-read": {
      command: [
        "bun",
        "-e",
        'const [runId,profile]=process.argv.slice(1);const fs=require("node:fs");const path=require("node:path");const dir=path.join(process.cwd(),"benchmarks","runs");const s=JSON.parse(fs.readFileSync(path.join(dir,runId+"-summary.json"),"utf-8"));const score=(s.scores||[]).find(x=>x.profileId===profile);const rows=fs.readFileSync(path.join(dir,runId+".jsonl"),"utf-8").split("\\n").filter(l=>l.trim()).map(l=>JSON.parse(l));const failures=rows.filter(r=>r.profileId===profile&&!r.pass).map(r=>({taskId:r.taskId,...(r.failureClass?{failureClass:r.failureClass}:{}),...(r.verifyError?{verifyError:r.verifyError}:{}),...(r.failedChecks?{failedChecks:r.failedChecks}:{})}));console.log(JSON.stringify({runId:s.runId,suite:s.suite,live:!!s.live,scaffoldVersion:s.scaffoldVersion,profileId:profile,passAt1:score?score.passAt1:null,failures}));',
      ],
      description: "Read one bench summary + its failed rows for the profile (zero-token)",
      timeoutMs: 30_000,
      outputCapLines: 5,
    },
    "gate-dry": {
      command: [
        "bun",
        "-e",
        'const profile=process.argv[1];const r=Bun.spawnSync(["bun","run","ra/src/cli.ts","harness","gate",profile,"--dry-run","--json","--cwd",process.cwd()]);const out=r.stdout.toString();let status="unparseable";let reason=out.slice(0,200);try{const v=JSON.parse(out);status=v.status;reason=v.reason}catch{}console.log("gate-dry: "+status+" — "+reason);',
      ],
      description: "Regression-gate dry check: judge the live pair, write no state (exit 0 always — the verdict is data)",
      timeoutMs: 60_000,
      outputCapLines: 5,
    },
  },
  steps: [
    {
      kind: "tool",
      id: "read-summary",
      title: "read bench summary + failed rows",
      tool: "summary-read",
      args: { argv: ["{input.runId}", "{input.profile}"] },
    },
    {
      kind: "agent",
      id: "scout",
      title: "analyse failure classes",
      role: "scout",
      prompt:
        "You are the profile-iterate scout. Analyse the bench failures for profile {input.profile} from summary {input.runId}. Classify every failure into exactly one class: tool-call-malformed, edit-format-reject, context-overflow, timeout, wrong-answer. Do not invent failures — use only the digest below.\n\nDATE:{input.date}\nPROFILE:{input.profile}\nSUMMARY:{read-summary.summary}\n\nReport: first line exactly \"failures=<n> dominant=<class or none>\"; then one line per class present: \"class | <class> | count=<n> | tasks=<comma list>\"; then \"live: <true|false>\" from the digest. Synthetic/recorded digests must be labelled as such.",
      inputs: ["read-summary"],
      budgetTokens: 15_000,
    },
    {
      kind: "agent",
      id: "builder",
      title: "draft the edit proposal",
      role: "builder",
      prompt:
        "Draft the P5.2 edit proposal for profile {input.profile} from summary {input.runId}. Run exactly: `ra harness iterate {input.profile} --from {input.runId} --json` and report its output faithfully — proposal id, each edit (field, from → to, rationale), notes, and the validation commands. Never apply the proposal; apply-proposal is an operator act after live numbers.\n\nDATE:{input.date}\nSCOUT:{scout.summary}\nSUMMARY:{read-summary.summary}\n\nFirst line exactly \"proposal=<id> edits=<n>\". Then one line per edit: \"edit | <field> | <from> -> <to> | <rationale>\". Then \"validate: <benchCommand>\" and \"gate: <gateCommand>\".",
      inputs: ["scout", "read-summary"],
      budgetTokens: 20_000,
    },
    {
      kind: "tool",
      id: "gate-dry",
      title: "regression-gate dry check",
      tool: "gate-dry",
      args: { argv: ["{input.profile}"] },
      inputs: ["builder"],
    },
    {
      kind: "gate",
      id: "smoke-gate",
      title: "matrix smoke gate stays green",
      check: { kind: "command", argv: ["bun", "run", "ra/src/cli.ts", "harness", "smoke"] },
      inputs: ["gate-dry"],
    },
    {
      kind: "agent",
      id: "report",
      title: "iteration report",
      role: "docs",
      prompt:
        "Write the profile-iterate report for {input.profile} (summary {input.runId}).\n\nDATE:{input.date}\nSCOUT:{scout.summary}\nBUILDER:{builder.summary}\nGATE:{gate-dry.summary}\n\nHeader exactly \"## <date> — profile-iterate: <profile>\". Then: failure classes with counts; the proposal id and its edits; the gate-dry verdict; the exact validation commands (bench run, then gate, then apply-proposal only after the gate passes on live numbers). State plainly that nothing was applied.",
      inputs: ["scout", "builder", "gate-dry", "smoke-gate"],
      budgetTokens: 10_000,
    },
  ],
  recordedHandlers: {
    scout: (prompt) => {
      const digest = parseDigest(labelled(prompt, "SUMMARY"));
      if (!digest) return "failures=0 dominant=none\nlive: false\nnote: summary digest unparseable";
      const counts = classCounts(digest);
      const ordered = (Object.entries(counts) as Array<[FailureClass, number]>).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const lines = [`failures=${digest.failures.length} dominant=${ordered.length ? ordered[0]![0] : "none"}`];
      for (const [cls, n] of ordered) {
        const tasks = digest.failures
          .filter((f) => classifyFailure({ failureClass: f.failureClass, verifyError: f.verifyError, failedChecks: f.failedChecks }) === cls)
          .map((f) => f.taskId);
        lines.push(`class | ${cls} | count=${n} | tasks=${[...new Set(tasks)].join(",")}`);
      }
      lines.push(`live: ${digest.live}`);
      if (!digest.live) lines.push("note: synthetic/recorded digest — proposal is machinery proof, not a retune");
      return lines.join("\n");
    },
    builder: (prompt, cwd) => {
      const digest = parseDigest(labelled(prompt, "SUMMARY"));
      if (!digest) return "proposal=none edits=0\nnote: summary digest unparseable — no proposal drafted";
      const profile = listHarnessProfiles().find((p) => p.id === digest.profileId);
      if (!profile) return `proposal=none edits=0\nnote: unknown profile ${digest.profileId}`;
      const runsDir = join(cwd, "benchmarks", "runs");
      const { summaries } = loadBenchSummaries(runsDir);
      const summary = summaries.find((s) => s.runId === digest.runId);
      if (!summary) return `proposal=none edits=0\nnote: summary ${digest.runId} not found under ${runsDir}`;
      const rows = loadSummaryRows(runsDir, digest.runId);
      const proposal = buildProposal(profile, summary, rows, { proposalsDir: join(cwd, "benchmarks", "proposals") });
      const lines = [`proposal=${proposal.id} edits=${proposal.edits.length}`];
      for (const e of proposal.edits) lines.push(`edit | ${e.field} | ${JSON.stringify(e.from)} -> ${JSON.stringify(e.to)} | ${e.rationale}`);
      for (const n of proposal.notes) lines.push(`note: ${n}`);
      lines.push(`validate: ${proposal.benchCommand}`);
      lines.push(`gate: ${proposal.gateCommand}`);
      return lines.join("\n");
    },
    report: (prompt) => {
      const date = prompt.match(/DATE:(\S+)/)?.[1] ?? "undated";
      const profile = prompt.match(/profile-iterate report for (\S+)/)?.[1] ?? "unknown";
      const proposal = prompt.match(/proposal=(\S+)/)?.[1] ?? "none";
      const gate = prompt.match(/gate-dry: ([^\n]+)/)?.[1] ?? "not run";
      const validate = prompt.match(/validate: ([^\n]+)/)?.[1] ?? "(see builder step)";
      const gateCmd = prompt.match(/\ngate: ([^\n]+)/)?.[1] ?? "ra harness gate <profile>";
      const failures = prompt.match(/failures=(\d+)/)?.[1] ?? "?";
      const dominant = prompt.match(/dominant=(\S+)/)?.[1] ?? "none";
      return [
        `## ${date} — profile-iterate: ${profile}`,
        "",
        `Failures analysed: ${failures} (dominant class: ${dominant}). Proposal drafted: ${proposal}. Regression-gate dry check: ${gate}.`,
        "",
        `Validate live: \`${validate}\`, then \`${gateCmd}\`. Apply only after the gate passes on live numbers: \`ra harness apply-proposal ${proposal}\`.`,
        "",
        "Nothing was applied by this workflow — the proposal is a draft under benchmarks/proposals/.",
      ].join("\n");
    },
  },
});
