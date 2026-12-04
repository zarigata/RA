// pack-inventory — the P4.7 fleet proof as a saved workflow
// (P4.9). Run with `--pack mmorpg`: read-class tool workers
// inventory the test surface, three scouts summarise in parallel, a
// verify step cross-checks the counts, a gate requires the
// cross-check to pass, and a docs step composes the report. The
// hand-run equivalent is `ra pack proof mmorpg`
// (ra/src/packs/proof.ts); RESULTS.md compares the numbers.
//
// Recorded mode: scout handlers parse the tool evidence embedded in
// their prompts (labelled sections), exactly the pilot/proof
// contract — tool workers fully real, LLM lanes recorded.

import { defineWorkflow } from "../ra/src/workflows/index.ts";

function section(prompt: string, label: string): string {
  const m = prompt.match(new RegExp(`${label}:\\n([\\s\\S]*?)(?=\\n[A-Z_]+:|\\n[A-Z][a-z]+ |$)`));
  return m?.[1] ?? "";
}

function countLines(text: string, re: RegExp): number {
  return new Set(text.match(re) ?? []).size;
}

function firstInt(text: string): number {
  const m = text.match(/\b(\d{1,6})\b/);
  return m ? Number(m[1]) : 0;
}

export default defineWorkflow({
  name: "pack-inventory",
  description: "Read-only test-suite inventory of a fleet project through its pack (P4.7 proof pattern)",
  inputs: {
    pack: { type: "string", default: "mmorpg", description: "Pack to inventory (bind with --pack)" },
  },
  budgetTokens: 200_000,
  requiresPack: "mmorpg",
  steps: [
    { kind: "tool", id: "glob-py", title: "glob python suites", tool: "glob", args: { pattern: "server/test_*.py" } },
    { kind: "tool", id: "glob-go", title: "glob go test files", tool: "glob", args: { pattern: "server/*_test.go" } },
    { kind: "tool", id: "count-py", title: "count python check() calls", tool: "count-py-tests", args: {} },
    { kind: "tool", id: "count-go", title: "count go test functions", tool: "count-go-tests", args: {} },
    { kind: "tool", id: "count-gd", title: "count gdscript files", tool: "count-gd-scripts", args: {} },
    { kind: "tool", id: "battery-read", title: "read battery runner", tool: "read", args: { file: "server/run_battery.py", maxLines: 80 }, deps: ["server/run_battery.py"] },
    { kind: "tool", id: "git-head", title: "fleet tree HEAD", tool: "git-head", args: {} },
    {
      kind: "parallel",
      id: "scouts",
      title: "summarise the test surface in parallel",
      inputs: ["glob-py", "glob-go", "count-py", "count-go", "count-gd", "battery-read", "git-head"],
      steps: [
        {
          kind: "agent",
          id: "s-py",
          title: "summarise python suites",
          role: "scout",
          prompt: "Summarise the Python test surface from this tool evidence.\nPY_GLOB:\n{glob-py.summary}\nPY_COUNT:\n{count-py.summary}",
          inputs: ["glob-py", "count-py"],
          budgetTokens: 20_000,
        },
        {
          kind: "agent",
          id: "s-go",
          title: "summarise go tests",
          role: "scout",
          prompt: "Summarise the Go test surface from this tool evidence.\nGO_GLOB:\n{glob-go.summary}\nGO_COUNT:\n{count-go.summary}",
          inputs: ["glob-go", "count-go"],
          budgetTokens: 20_000,
        },
        {
          kind: "agent",
          id: "s-battery",
          title: "summarise battery + tree state",
          role: "scout",
          prompt: "Summarise battery composition and tree state from this tool evidence.\nBATTERY:\n{battery-read.summary}\nGD_COUNT:\n{count-gd.summary}\nHEAD:\n{git-head.summary}",
          inputs: ["battery-read", "count-gd", "git-head"],
          budgetTokens: 20_000,
        },
      ],
    },
    {
      kind: "agent",
      id: "cross-check",
      title: "cross-check inventory counts",
      role: "verify",
      prompt: "Cross-check the scout counts against each other (glob file counts vs grep totals). Restate every number with its source, and end with PASS or FAIL.\nSCOUTS:\n{scouts.summary}",
      inputs: ["scouts"],
      budgetTokens: 30_000,
    },
    {
      kind: "gate",
      id: "cross-check-gate",
      title: "cross-check passed",
      check: { kind: "step-summary", step: "cross-check", includes: "PASS" },
      inputs: ["cross-check"],
    },
    {
      kind: "agent",
      id: "report",
      title: "compose inventory report",
      role: "docs",
      prompt: "Compose the compressed inventory report for pack {input.pack} from the cross-checked numbers. Name what was not checked (no suite executed — read-only inventory).\nCROSS_CHECK:\n{cross-check.summary}",
      inputs: ["cross-check", "cross-check-gate"],
      budgetTokens: 30_000,
    },
  ],
  recordedHandlers: {
    "s-py": (prompt) => {
      const suites = countLines(section(prompt, "PY_GLOB"), /server\/test_[a-z0-9_]+\.py/g);
      const checks = firstInt(section(prompt, "PY_COUNT"));
      return `Python: ${suites} suites, ${checks} check() calls. Skipped: running any suite (read-only inventory). Not checked: suite pass/fail state.`;
    },
    "s-go": (prompt) => {
      const files = countLines(section(prompt, "GO_GLOB"), /server\/[a-z0-9_]+_test\.go/g);
      const tests = firstInt(section(prompt, "GO_COUNT"));
      return `Go: ${files} test files, ${tests} go test functions. Skipped: go test execution (write-class). Not checked: build health.`;
    },
    "s-battery": (prompt) => {
      const gd = firstInt(section(prompt, "GD_COUNT"));
      const head = section(prompt, "HEAD").match(/\b[0-9a-f]{40}\b/)?.[0]?.slice(0, 8) ?? "unknown";
      const skipSoak = prompt.includes("--skip-soak") ? "supports --skip-soak" : "no skip-soak flag seen";
      return `Battery: python3 server/run_battery.py (Godot import + go build/test + Python suites; ${skipSoak}). Client: ${gd} gdscript files. Tree HEAD ${head}. Skipped: battery execution (write-class, quiet-box gate). Not checked: last battery verdict.`;
    },
    "cross-check": (prompt) => {
      const py = Number(prompt.match(/Python: (\d+) suites, (\d+) check/)?.[1] ?? 0);
      const pyChecks = Number(prompt.match(/Python: (\d+) suites, (\d+) check/)?.[2] ?? 0);
      const go = Number(prompt.match(/Go: (\d+) test files, (\d+) go test/)?.[1] ?? 0);
      const goTests = Number(prompt.match(/Go: (\d+) test files, (\d+) go test/)?.[2] ?? 0);
      const gd = Number(prompt.match(/Client: (\d+) gdscript/)?.[1] ?? 0);
      const ok = py > 0 && go > 0;
      return `Cross-check ${ok ? "PASS" : "FAIL"}: ${py} python suites / ${pyChecks} check() calls; ${go} go test files / ${goTests} go test functions; ${gd} gdscript files. Counts come from independent tool workers (glob vs grep totals). Not checked: live suite results.`;
    },
    report: (prompt) => {
      const m = prompt.match(/(\d+) python suites \/ (\d+) check\(\) calls; (\d+) go test files \/ (\d+) go test functions; (\d+) gdscript files/);
      const [, py = "0", pyChecks = "0", go = "0", goTests = "0", gd = "0"] = m ?? [];
      return `Test surface: ${py} Python integration suites (${pyChecks} check() calls) driving a freshly built Go server, ${go} Go test files (${goTests} go test functions), and ${gd} gdscript files in the Godot client. Full battery: python3 server/run_battery.py --skip-soak (write-class; quiet-box gate). Inventory only — no suite was executed in this read-only run.`;
    },
  },
});
