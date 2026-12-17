// tests/prose-residuals-feverbug.test.ts — P12.5 slice 10: remaining
// visible prose residuals say FeverBug sourced from the BRAND registry
// (config/intelligence/mcp/permissions/update/init/completions prose,
// TUI overlay/app/palette labels + i18n keys in every locale, legacy
// TUI welcome/interrupted, resume handoff header), while compat stays
// byte-stable: launchers, RA_* env, ~/.ra, RA.md, ra.json, JSON
// keys/shape, exit codes, command names/flags, usage examples keep
// legacy `ra`, User-Agent + repo slug, persisted rows (old handoff
// headers pass through verbatim), and machine-greppable
// RA RESULT/lane/intent/prefer lines.
import { describe, expect, test, afterAll } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "../src/brand.ts";
import { applyConfigOverrides, buildConfigSchema, formatConfigPath, formatConfigShow, parseConfigOverrides } from "../src/config-cli.ts";
import { formatMcpRows } from "../src/mcp-cli.ts";
import { decideElicitation, decideElicitationAsync } from "../src/mcp.ts";
import { formatPermissions } from "../src/permissions-view.ts";
import { checkForUpdate, formatUpdateCheck } from "../src/update.ts";
import { formatInitReport, renderAgentsMd, runInit } from "../src/init.ts";
import { generateCompletions } from "../src/completions.ts";
import { buildContinuationTask, buildHandoff } from "../src/resume.ts";
import { paletteItems } from "../src/tui/palette.ts";
import { renderShortcutsOverlay, renderSkillImportOverlay, renderSkillNewOverlay, renderSkillPasteOverlay } from "../src/tui/overlays.ts";
import { CATALOGS, setLocale, t, type Locale } from "../src/i18n.ts";
import { formatIntentLine, formatLaneLine, formatPreferLine, formatResultLine } from "../../anubis/src/last-run.ts";

const P = BRAND.proseName;
const root = join(import.meta.dir, "..", "..");
const CLI = join(root, "ra", "src", "cli.ts");
const DEAD = { OLLAMA_LAN_URL: "http://127.0.0.1:1", OLLAMA_LOCAL_URL: "http://127.0.0.1:1" };
const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
const homes: string[] = [];
afterAll(() => { setLocale("en"); for (const h of homes) rmSync(h, { recursive: true, force: true }); });

function seedHome(): string {
  const home = mkdtempSync(join(tmpdir(), "feverbug-res-"));
  mkdirSync(join(home, "work"), { recursive: true });
  homes.push(home);
  return home;
}
function runCli(argv: string[], home: string) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8", timeout: 60_000, cwd: join(home, "work"),
    env: { ...process.env, HOME: home, OLLAMA_API_KEY: "", ZAI_API_KEY: "", ...DEAD },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("P12.5 slice 10 prose residuals", () => {
  test("prose is sourced from the BRAND registry, not hardcoded", () => {
    const files: Array<[string, string]> = [
      ["ra/src/config-cli.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/intelligence-cli.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/observability.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/mcp-cli.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/mcp.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/permissions-view.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/update.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/init.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/completions.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/resume.ts", 'import { BRAND } from "./brand.ts"'],
      ["ra/src/bench/status.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/hooks/runtime.ts", 'import { BRAND } from "../brand.ts"'],
      ["anubis/src/config.ts", 'import { BRAND } from "../../ra/src/brand.ts"'],
      ["ra/src/tui/palette.ts", 'import { BRAND } from "../brand.ts"'],
      ["ra/src/tui/app.ts", 'import { BRAND } from "../brand.ts"'],
    ];
    for (const [rel, imp] of files) {
      const src = readFileSync(join(root, rel), "utf8");
      expect(src).toContain(imp);
      expect(src).toContain("${BRAND.proseName}");
      for (const line of src.split("\n")) {
        if (/^\s*(\/\/|\/\*|\*)/.test(line)) continue;
        expect(line).not.toContain('"FeverBug');
        expect(line).not.toContain("`FeverBug");
      }
    }
    // TUI labels interpolate the brand into i18n templates; legacy
    // TUI reads APP_NAME (itself registry-sourced, slice 5).
    const overlays = readFileSync(join(root, "ra/src/tui/overlays.ts"), "utf8");
    expect(overlays).toContain('t("quit {0}", BRAND.proseName)');
    expect(overlays).toContain('t("When should {0} use it? (optional)", BRAND.proseName)');
    const app = readFileSync(join(root, "ra/src/tui/app.ts"), "utf8");
    expect(app).toContain('t("{0}: task done", BRAND.proseName)');
    expect(app).toContain('t("APPROVAL REQUIRED — {0} paused before running this", BRAND.proseName)');
    expect(app).toContain("${glyphs.assistant} ${BRAND.proseName}");
    const legacy = readFileSync(join(root, "ra/src/tui/legacy.ts"), "utf8");
    expect(legacy).toContain("Welcome to ${APP_NAME}.");
    expect(legacy).toContain("`${APP_NAME}: previous turn was interrupted");
    expect(legacy).not.toContain("Welcome to RA");
    // Compat pins: User-Agent + repo slug + schema $id untouched.
    const update = readFileSync(join(root, "ra/src/update.ts"), "utf8");
    expect(update).toContain('"User-Agent": `RA/${RA_VERSION}`');
    expect(update).toContain('repo = "zarigata/RA"');
  });

  test("config/intelligence/mcp/permissions formatters say FeverBug", () => {
    const insp = {
      searched: [], projectOverride: { path: "/x/.ra/project.json", exists: false },
      configPath: null, raw: null, resolved: null, sources: {}, issues: [],
    } as never;
    expect(formatConfigShow(insp).startsWith(`${P} config — (no config file found)`)).toBe(true);
    expect(formatConfigPath(insp).startsWith(`${P} config search order:`)).toBe(true);
    expect(formatConfigPath(insp)).toContain("RA_MODEL/ANUBIS_MODEL"); // env names compat
    const schema = buildConfigSchema();
    expect(schema.title).toBe(`${P} configuration (ra.json)`);
    expect(schema.$id).toBe("https://github.com/zarigata/RA/blob/main/docs/ra.schema.json");
    expect(() => parseConfigOverrides(["=x"])).toThrow(`${P} --config needs KEY=VALUE`);
    expect(() => applyConfigOverrides({} as never, { api_key: "x" })).toThrow(`${P} config override refused`);
    expect(formatMcpRows([])).toBe(`${P} MCP servers\n  (none configured — add one with ra mcp add <name> --command <cmd> or --url <url>)`);
    expect(formatPermissions({} as never, "/x/ra.json").startsWith(`${P} permissions\n`)).toBe(true);
  });

  test("mcp elicitation decline + update prose say FeverBug, shape stable", async () => {
    const d = decideElicitation({ params: { message: "pick" } } as never);
    expect(d.result).toEqual({ code: 1, message: `Declined: ${P} cannot prompt for MCP elicitation in this context` });
    const da = await decideElicitationAsync({ params: { message: "pick" } } as never);
    expect(da.result.code).toBe(1);
    expect(da.result.message).toContain(`${P} cannot prompt`);
    const upd = await checkForUpdate(async () => new Response("{}", { status: 404 }));
    expect(upd.error).toContain(`${P} updates by git pull (ra update --apply)`);
    expect(formatUpdateCheck({ current: "1.0", latest: "2.0", updateAvailable: true }))
      .toBe(`${P} 1.0 → 2.0 available.\nNext: ra update --apply (fast-forwards the clone), or git pull in the ${P} clone.`);
    expect(formatUpdateCheck({ current: "1.0", latest: "1.0", updateAvailable: false }))
      .toBe(`${P} 1.0 is up to date (latest release 1.0).`);
  });

  test("init/completions/resume generated prose says FeverBug", async () => {
    const home = seedHome();
    const report = await runInit({ cwd: join(home, "work"), configPath: join(home, ".ra", "ra.json"), detectProviders: async () => [] });
    expect(formatInitReport(report).startsWith(`${P} init — first-run setup`)).toBe(true);
    const marker = JSON.parse(readFileSync(join(home, "work", ".ra", "project.json"), "utf8"));
    expect(marker).toEqual({ name: `${P} project`, note: "Written by ra init." });
    expect(renderAgentsMd(report.scan)).toContain(`Edit freely; ${P} reads this file as project memory.`);
    for (const sh of ["bash", "zsh", "fish", "powershell"]) {
      const out = generateCompletions(sh)!;
      expect(out).toContain(`# ${P} `);
      expect(out).not.toContain("Relic Agent");
      expect(out).toContain("ra"); // command name compat
    }
    expect(generateCompletions("tcsh")).toBeNull();
    const handoff = buildHandoff({
      role: "builder", objective: "ship", reason: "low-context", continuation: 2,
      model: "m", windowTokens: 100, usedTokens: 90, filesWritten: [], todos: [],
      lastAssistant: "", recent: [],
    });
    expect(handoff.startsWith(`# ${P} handoff — builder (continuation 2)`)).toBe(true);
    // Old persisted handoff headers pass through verbatim (no parse).
    expect(buildContinuationTask("obj", "# RA handoff — ptah", 1, 3)).toContain("# RA handoff — ptah");
  });

  test("TUI labels + i18n keys branded in every locale", () => {
    const keys: Array<[string, string[]]> = [
      ["quit {0}", [P]], ["Quit {0}", [P]], ["{0}: task done", [P]],
      ["APPROVAL REQUIRED — {0} paused before running this", [P]],
      ["When should {0} use it? (optional)", [P]],
      ["A skill is a recipe {0} follows when you pick it. Nothing is created until you confirm a preview at the end.", [P]],
      ["  … showing the first 8,000 of {0} characters — {1} follows at most 8,000 when the skill runs", ["9,000", P]],
      ["Paste a link to a SKILL.md file. {0} checks it first and shows you exactly what would be added — where it came from, what it does, and any warnings — before you decide.", [P]],
      ["Paste the whole SKILL.md text — the small header naming the skill, then its instructions. {0} checks it first and shows you exactly what would be added — what it does, and any warnings — before you decide.", [P]],
    ];
    for (const loc of ["en", "pt-BR", "ja", "de", "pl"] as Locale[]) {
      setLocale(loc);
      for (const [key, args] of keys) {
        const out = t(key, ...args);
        expect(out).toContain(P);
        expect(out).not.toMatch(/\bRA\b/);
        if (loc !== "en") expect(CATALOGS[loc][key]).toBeDefined();
      }
    }
    setLocale("en");
    expect(t("quit {0}", P)).toBe(`quit ${P}`);
    const pal = paletteItems({ commands: [], agents: [], files: [], sessions: [], models: [], themes: [] });
    expect(pal.find((e) => e.label === "/exit")?.detail).toBe(`quit ${P}`);
    for (const w of [40, 80, 120]) {
      const shortcuts = renderShortcutsOverlay({ screenW: w, screenH: 30, style, themeName: "x" } as never).join("\n");
      expect(shortcuts).not.toMatch(/\bRA\b/);
      const form = renderSkillNewOverlay({ screenW: w, screenH: 30, style, form: { step: 2, title: "", description: "", whenToUse: "" } }).join("\n");
      expect(form).toContain(P);
      const imp = renderSkillImportOverlay({ screenW: Math.max(w, 80), screenH: 30, style, form: { url: "", target: "user" } }).join("\n");
      expect(imp).toContain(P);
      const paste = renderSkillPasteOverlay({ screenW: Math.max(w, 80), screenH: 30, style, form: { text: "", target: "user" } }).join("\n");
      expect(paste).toContain(P);
    }
  });

  test("CLI headers branded, JSON shape + exit codes stable, hostile input", () => {
    const home = seedHome();
    const cfg = runCli(["config", "path"], home);
    expect(cfg.code).toBe(0);
    expect(cfg.out).toContain(`${P} config search order:`);
    const intel = runCli(["intelligence"], home);
    expect(intel.code).toBe(0);
    expect(intel.out).toContain(`${P} intelligence — mode:`);
    const mcp = runCli(["mcp", "list"], home);
    expect(mcp.code).toBe(0);
    expect(mcp.out).toContain(`${P} MCP servers`);
    const perm = runCli(["permissions"], home);
    expect(perm.code).toBe(0);
    expect(perm.out).toContain(`${P} permissions`);
    const comp = runCli(["completions", "bash"], home);
    expect(comp.code).toBe(0);
    expect(comp.out.startsWith(`# ${P} bash completions`)).toBe(true);
    const schema = runCli(["config", "schema", "--json"], home);
    if (schema.code === 0) {
      const j = JSON.parse(schema.out);
      expect(j.title).toBe(`${P} configuration (ra.json)`);
      expect(j.type).toBe("object");
    }
    // Hostile: stray + huge args refuse with usage exit, no crash.
    const stray = runCli(["config", "path", "x".repeat(5000)], home);
    expect([0, 2]).toContain(stray.code);
    expect(stray.out + stray.err).not.toContain("TypeError");
    const huge = runCli(["completions", "x".repeat(5000)], home);
    expect(huge.code).not.toBe(0);
    expect(existsSync(join(home, "work"))).toBe(true);
  });

  test("machine lines byte-stable", () => {
    const run = {
      task: "t", stages: ["thoth", "ptah"], models: ["a", "b"], filesWritten: [],
      hosts: ["251", "cloud"], timings: [{ stage: "thoth", model: "a", host: "251", ms: 1 }, { stage: "ptah", model: "b", host: "cloud", ms: 1 }], intent: "build", ms: 1, at: 1767225600000,
    } as never;
    expect(formatResultLine(run)).toStartWith("RA RESULT status=");
    expect(formatLaneLine(run)).toBe("RA lane planner@251 → builder@cloud");
    expect(formatIntentLine(run)).toBe("RA intent build");
    expect(formatPreferLine(run)).toBe("RA prefer small@251 → big@cloud");
  });
});
