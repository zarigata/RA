// tests/command-formatters-feverbug.test.ts — P12.5 slice 8:
// remaining command-formatter prose says FeverBug sourced from the
// BRAND registry (ra-home, last-run timings/summary/show/files +
// warn line, history empty line, slash-command prose in
// commands/index.ts), while compat stays byte-stable: launchers,
// RA_* env, ~/.ra, ra.json, JSON keys/shape, exit codes, command
// names/flags, usage examples keep legacy `ra`, and the
// machine-greppable RA RESULT/lane/intent/prefer one-liners.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";
import { dispatchCommand } from "../src/commands/index.ts";
import { formatRaHome } from "../../anubis/src/ra-home.ts";
import { formatHistory } from "../../anubis/src/history.ts";
import {
  formatIntentLine,
  formatLaneLine,
  formatPreferLine,
  formatRaFiles,
  formatRaSummary,
  formatRaTimings,
  formatResultLine,
  formatShow,
  type LastRun,
} from "../../anubis/src/last-run.ts";

const P = BRAND.proseName;
const STANDALONE_RA = /\bRA\b/;
const root = join(import.meta.dir, "..", "..");
const CLI = join(root, "ra", "src", "cli.ts");
const DEAD = { OLLAMA_LAN_URL: "http://127.0.0.1:1", OLLAMA_LOCAL_URL: "http://127.0.0.1:1" };

const lastRun: LastRun = {
  task: "write hello.py",
  stages: ["thoth", "ptah"],
  models: ["qwen3.8:latest", "glm-5.2"],
  filesWritten: ["/tmp/hello.py"],
  hosts: ["251", "cloud"],
  timings: [
    { stage: "thoth", model: "qwen3.8:latest", host: "251", ms: 1000 },
    { stage: "ptah", model: "glm-5.2", host: "cloud", ms: 500 },
  ],
  intent: "build",
  ms: 1500,
  at: 1767225600000,
};

function seedHome(): string {
  const home = mkdtempSync(join(tmpdir(), "feverbug-cmd-"));
  mkdirSync(join(home, ".ra"), { recursive: true });
  mkdirSync(join(home, "work"), { recursive: true });
  writeFileSync(join(home, "work", "hello.py"), 'print("hello")\n');
  const run = { ...lastRun, filesWritten: [join(home, "work", "hello.py")], cwd: join(home, "work") };
  writeFileSync(join(home, ".ra", "last-run.json"), JSON.stringify(run, null, 2));
  writeFileSync(join(home, ".ra", "history.jsonl"), JSON.stringify(run) + "\n");
  return home;
}

function runCli(argv: string[], home: string) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8",
    timeout: 60_000,
    cwd: join(home, "work"),
    env: { ...process.env, HOME: home, OLLAMA_API_KEY: "", ZAI_API_KEY: "", ...DEAD },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

async function slash(cmd: string, home: string, simple = false): Promise<string> {
  const replies: string[] = [];
  const ctx = {
    config: { model: "ollama-cloud/glm-5.2", small_model: "ollama-lan/qwen3.8:latest", profile: "mac-weak" },
    session: { id: home, cwd: join(home, "work"), messages: [], simpleMode: simple, created: 1 },
    plugins: { emit: async () => ({}) },
    ctx: { cwd: join(home, "work") },
    reply: (t: string) => replies.push(t),
  };
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  try {
    await dispatchCommand(cmd, ctx as never);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
  }
  return replies.join("\n");
}

describe("P12.5 slice 8 command-formatter prose", () => {
  test("prose is sourced from the BRAND registry, not hardcoded", () => {
    const files: Array<[string, string]> = [
      ["ra/src/commands/index.ts", 'import { BRAND } from "../brand.ts"'],
      ["anubis/src/ra-home.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/last-run.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["anubis/src/history.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
    ];
    for (const [rel, imp] of files) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src).toContain(imp);
      expect(src).toContain("${BRAND.proseName}");
      for (const line of src.split("\n")) {
        if (/^\s*(\/\/|\/\*|\*)/.test(line)) continue;
        expect(line).not.toContain('"FeverBug');
        expect(line).not.toContain("`FeverBug");
        // Only machine one-liners keep standalone RA in code
        // (RA_ROUTING / RA_NO_ADAPTIVE env names are not standalone).
        if (STANDALONE_RA.test(line)) expect(line).toMatch(/RA (prefer|lane|intent|RESULT)/);
      }
    }
    // CLI show/files exit-code checks key off the branded prefix.
    const cli = readFileSync(join(root, "ra/src/cli.ts"), "utf8");
    expect(cli).toContain("startsWith(`${APP_NAME} show `)");
    expect(cli).toContain("startsWith(`${APP_NAME} files\\n`)");
    expect(cli).not.toContain('startsWith("RA show');
    expect(cli).not.toContain('startsWith("RA files');
  });

  test("home/timings/summary/show/files/history formatters say FeverBug, machine lines stable", () => {
    const home = formatRaHome({ anubis: "/proj/anubis", global: "/Users/x/.ra", lastCwd: "/tmp/work", env: {} });
    expect(home.startsWith(`${P} home`)).toBe(true);
    expect(home).toContain("global: /Users/x/.ra");
    expect(home).toContain("RA prefer ");

    expect(formatRaTimings(null)).toBe(`${P} timings: no stage timings yet. Run a full-dev first.`);
    const timings = formatRaTimings(lastRun);
    expect(timings.startsWith(`${P} timings\n`)).toBe(true);
    expect(timings).toContain("RA lane planner@251 → builder@cloud");
    expect(timings).toContain("RA intent build");
    expect(timings).toContain("RA prefer small@251 → big@cloud");

    expect(formatRaSummary(null)).toBe(`${P} summary: no full-dev yet. Try ra demo or /quick.`);
    const summary = formatRaSummary(lastRun);
    expect(summary.startsWith(`${P} summary\n`)).toBe(true);
    expect(summary).toContain("RA RESULT status=");
    expect(summary).toContain("again: ra again --quick --verify");

    expect(formatShow(null)).toBe(`${P} show: no files from last full-dev.`);
    expect(formatShow({ ...lastRun, filesWritten: ["/nonexistent/hello.py"] })).toBe(
      `${P} show: missing /nonexistent/hello.py`,
    );

    expect(formatRaFiles(null)).toBe(`${P} files: no files from last full-dev. Try ra demo or /quick.`);
    const files = formatRaFiles(lastRun);
    expect(files.startsWith(`${P} files\n  /tmp/hello.py`)).toBe(true);
    expect(files).toContain("RA lane planner@251 → builder@cloud");

    expect(formatHistory([])).toBe(`No ${P} full-dev history yet.`);
    const history = formatHistory([lastRun]);
    expect(history).toContain("RA lane planner@251 → builder@cloud");
    expect(history).not.toContain("RA history");
    expect(history).not.toContain("RA history");
  });

  test("slash prose: help/palette/version/lang/ls/cost/clear/diff/history say FeverBug", async () => {
    const home = seedHome();
    try {
      expect(await slash("/help", home)).toStartWith(`${P} — commands:`);
      const simple = await slash("/help", home, true);
      expect(simple).toStartWith(`${P} Simple Mode — commands:`);
      expect(simple).toContain(`Full-dev (plan+code) with ${P} TUI`);
      expect(await slash("/palette", home)).toStartWith(`${P} palette\n  1. /help`);
      expect(await slash("/version", home)).toBe(`${P} ${BRAND.version}`);
      expect(await slash("/lang", home)).toStartWith(`${P} language: `);
      expect(await slash("/ls .", home)).toStartWith(`${P} ls .\n`);
      const cost = await slash("/cost", home);
      expect(cost).toStartWith(`${P} cost\n`);
      expect(cost).toContain("RA prefer ");
      expect(await slash("/clear", home)).toBe(`${P} session cleared.`);
      expect(await slash("/diff hello.py", home)).toBe(`${P} diff: no checkpoint for hello.py`);
      const history = await slash("/history", home);
      expect(history).toStartWith(`${P} history\n`);
      expect(history).not.toContain("RA history");
      expect(await slash("/home", home)).toStartWith(`${P} home\n`);
      expect(await slash("/timings", home)).toStartWith(`${P} timings`);
      expect(await slash("/summary", home)).toStartWith(`${P} summary`);
      expect(await slash("/show", home)).toStartWith(`${P} show`);
      expect(await slash("/files", home)).toStartWith(`${P} files`);
      expect(await slash("/replay", home)).toStartWith(`${P} replay\n`);
      expect(await slash("/tree", home)).toStartWith(`${P} tree\n`);
      expect(await slash("/todos", home)).toStartWith(`${P} todos\n`);
      const context = await slash("/context", home);
      expect(context).toStartWith(`${P} adaptive context — `);
      expect(context).toContain("(RA_NO_ADAPTIVE=1 disables)");
      expect(await slash("/team list", home)).not.toContain("RA team");
      expect(await slash("/board list", home)).not.toContain("RA team");
      const result = await slash("/result", home);
      // Machine line when a run exists, branded empty line otherwise.
      expect(result.startsWith("RA RESULT status=") || result === `No previous ${P} full-dev run.`).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("slash hostile input: huge/stray args degrade, no legacy brand leak", async () => {
    const home = seedHome();
    try {
      const huge = "x".repeat(10_000);
      const diff = await slash(`/diff ${huge}`, home);
      expect(diff).toStartWith(`${P} diff: no checkpoint for `);
      const lang = await slash(`/lang ${huge}`, home);
      expect(lang).toStartWith("unsupported language: ");
      const replay = await slash(`/replay ${huge}`, home);
      expect(replay).toStartWith(`${P} replay\n`);
      const unknown = await slash(`/${huge}`, home);
      expect(unknown).toContain("Try /help");
      expect(unknown).not.toMatch(STANDALONE_RA);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("CLI seeded: FeverBug headers, exit 0; empty: FeverBug no-run lines, exit 1", () => {
    const home = seedHome();
    try {
      for (const [argv, header] of [
        [["home"], `${P} home`],
        [["timings"], `${P} timings`],
        [["summary"], `${P} summary`],
        [["show"], `${P} show `],
        [["files"], `${P} files`],
        [["history"], `${P} history`],
        [["cost"], `${P} cost`],
        [["palette"], `${P} palette`],
      ] as Array<[string[], string]>) {
        const r = runCli(argv, home);
        expect(r.code).toBe(0);
        expect(r.out.startsWith(header)).toBe(true);
      }
      const result = runCli(["result"], home);
      expect(result.code).toBe(0);
      expect(result.out).toStartWith("RA RESULT status=");
      expect(result.out).toContain("RA lane planner@251 → builder@cloud");
      expect(result.out).toContain("RA intent build");
      expect(result.out).toContain("again: ra again --quick --verify");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }

    const empty = mkdtempSync(join(tmpdir(), "feverbug-cmd-empty-"));
    mkdirSync(join(empty, "work"), { recursive: true });
    try {
      for (const [argv, line] of [
        [["timings"], `${P} timings: no stage timings yet.`],
        [["summary"], `${P} summary: no full-dev yet.`],
        [["show"], `${P} show: no files from last full-dev.`],
        [["files"], `${P} files: no files from last full-dev.`],
      ] as Array<[string[], string]>) {
        const r = runCli(argv, empty);
        expect(r.code).toBe(1);
        expect(r.out).toContain(line);
      }
      const history = runCli(["history"], empty);
      expect(history.code).toBe(0);
      expect(history.out).toContain(`No ${P} full-dev history yet.`);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("CLI malformed last-run: warn line branded, legacy example kept, exit 1", () => {
    const home = mkdtempSync(join(tmpdir(), "feverbug-cmd-bad-"));
    mkdirSync(join(home, ".ra"), { recursive: true });
    mkdirSync(join(home, "work"), { recursive: true });
    writeFileSync(join(home, ".ra", "last-run.json"), JSON.stringify({ nope: true }));
    try {
      const r = runCli(["summary"], home);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`${P} summary: no full-dev yet.`);
      expect(r.err).toContain(`${P} last-run: `);
      expect(r.err).toContain("has an unusable shape");
      expect(r.err).toContain("run `ra demo`");
      expect(r.err).not.toContain("RA last-run");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("CLI JSON shape unchanged; hostile stray/huge args keep exit 2 + legacy usage", () => {
    const home = seedHome();
    try {
      const cost = runCli(["cost", "--json"], home);
      expect(cost.code).toBe(0);
      const parsedCost = JSON.parse(cost.out);
      expect(Object.keys(parsedCost)).toEqual(["command", "models"]);
      expect(parsedCost.command).toBe("cost");

      const history = runCli(["history", "--json"], home);
      expect(history.code).toBe(0);
      const parsedHistory = JSON.parse(history.out);
      expect(Array.isArray(parsedHistory)).toBe(true);
      expect(Object.keys(parsedHistory[0])).toEqual(
        expect.arrayContaining(["task", "stages", "models", "filesWritten", "at"]),
      );

      const stray = runCli(["show", "extra"], home);
      expect(stray.code).toBe(2);
      const huge = runCli(["files", "y".repeat(5000)], home);
      expect(huge.code).toBe(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("machine one-liners byte-stable incl. intent empty line", () => {
    expect(formatResultLine(lastRun)).toStartWith("RA RESULT status=unknown stages=thoth→ptah");
    expect(formatLaneLine(lastRun)).toBe("RA lane planner@251 → builder@cloud");
    expect(formatIntentLine(lastRun)).toBe("RA intent build");
    expect(formatIntentLine(null)).toBe("RA intent: no full-dev yet. Try ra demo or /quick.");
    expect(formatPreferLine(lastRun)).toBe("RA prefer small@251 → big@cloud");
  });
});
