// tui-skill-trust.test.ts — P9 TUI parity: skill detail provenance
// + usage. Board cards and the TUI remove preview state where a
// skill came from and its real usage count; the TUI browser detail
// pane and read viewer now show the same plain-words lines through
// the plain-words + skills-usage cores. Hostile focus: provenance
// text is untrusted — signed URLs, full paths, secret-looking
// names, control escapes and huge strings are never echoed raw;
// counts are real or honestly unavailable, never simulated.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSkillForTui, loadSkillsForTui, normalizeSkills, skillTrustLines } from "../src/tui/native.ts";
import { renderSkillsOverlay, renderSkillViewOverlay } from "../src/tui/overlays.ts";

const style = { accent: (s: string) => s, strong: (s: string) => s, muted: (s: string) => s, bar: (s: string) => s };
const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const HOME = "/home/tester";
const opts = { home: HOME, now: NOW };

describe("skillTrustLines provenance", () => {
  test("bundled reads built-in; never-used teaches reading is not a use", () => {
    const lines = skillTrustLines({ source: "bundled", usage: null }, opts);
    expect(lines[0]).toContain("Built into FeverBug");
    expect(lines[0]).toContain("not added from outside");
    expect(lines[1]).toContain("Never used yet");
    expect(lines[1]).toContain("does not count as a use");
  });

  test("user/project copy without a manifest says no import record, never invents provenance", () => {
    for (const source of ["user", "project"]) {
      const lines = skillTrustLines({ source, usage: null }, opts);
      expect(lines[0]).toContain("No import record");
    }
    // Hostile/future source strings are never echoed raw.
    const hostile = skillTrustLines({ source: "evil\x1b[31m-source", usage: null }, opts).join("\n");
    expect(hostile).not.toContain("evil");
    expect(hostile).not.toContain("\x1b");
  });

  test("imported from a signed URL: site named, query/path hidden, untrusted + inert scripts", () => {
    const lines = skillTrustLines({
      source: "user",
      imported: {
        source: "https://example.com/skills/bakery/SKILL.md?token=SUPERSECRET#frag",
        importedAt: new Date(NOW).toISOString(),
        scripts: ["scripts/run.sh"],
        tampered: [],
      },
      usage: { total: 3, lastAt: new Date(NOW).toISOString() },
    }, opts);
    const text = lines.join("\n");
    expect(text).toContain("You added this skill — a web page at example.com, today.");
    expect(text).toContain("untrusted");
    expect(text).toContain("never ran its scripts");
    expect(text).toContain("script files (run.sh)");
    expect(text).toContain("they stay inert");
    expect(text).toContain("Used 3 times so far (last used today).");
    expect(text).not.toContain("SUPERSECRET");
    expect(text).not.toContain("/skills/bakery");
    expect(text).not.toContain("token=");
  });

  test("tampered import is flagged in plain words, capped with honest remainder", () => {
    const lines = skillTrustLines({
      source: "project",
      imported: {
        source: "pasted in the Board",
        importedAt: new Date(NOW).toISOString(),
        scripts: [],
        tampered: [
          "SKILL.md (changed since import)",
          "notes.md (missing since import)",
          "scripts/new.sh (added after import)",
          "a.md (changed since import)",
          "b.md (changed since import)",
        ],
      },
      usage: null,
    }, opts);
    const text = lines.join("\n");
    expect(text).toContain("pasted by you in the Board");
    expect(text).toContain("Heads up: SKILL.md changed since you imported it.");
    expect(text).toContain("Heads up: notes.md is missing since you imported it.");
    expect(text).toContain("Heads up: new.sh was added after you imported it.");
    expect(text).toContain("Heads up: 2 more files changed since you imported it.");
    expect(text).not.toContain("a.md");
  });

  test("edited import keeps the changed-since-import flag wording", () => {
    const lines = skillTrustLines({
      source: "user",
      imported: {
        source: "https://example.com/SKILL.md",
        importedAt: new Date(NOW - 86_400_000).toISOString(),
        editedAt: new Date(NOW).toISOString(),
        scripts: [],
        tampered: ["SKILL.md (changed since import)"],
      },
      usage: null,
    }, opts);
    expect(lines.join("\n")).toContain("You edited it today — the changed-since-import flag stays on purpose.");
  });

  test("private-looking script/source names warn without echoing the name", () => {
    const lines = skillTrustLines({
      source: "user",
      imported: {
        source: `${HOME}/.ssh/id_rsa`,
        importedAt: new Date(NOW).toISOString(),
        scripts: ["scripts/api-token.txt"],
        tampered: [],
      },
      usage: null,
    }, opts);
    const text = lines.join("\n");
    expect(text).toContain("Careful: this skill names a private-looking file.");
    expect(text).not.toContain("id_rsa");
    expect(text).not.toContain("api-token");
    expect(text).not.toContain(HOME);
  });

  test("huge/control provenance text is capped and never echoed raw", () => {
    const huge = `\x1b]0;pwned\x07https://example.com/${"x".repeat(100_000)}?k=SECRET`;
    const lines = skillTrustLines({
      source: "user",
      imported: { source: huge, importedAt: "not-a-date", scripts: ["s".repeat(50_000)], tampered: ["\x1b[2Jevil (changed since import)"] },
      usage: { total: Number.NaN },
    }, opts);
    const text = lines.join("\n");
    expect(text).not.toContain("\x1b");
    expect(text).not.toContain("pwned");
    expect(text).not.toContain("SECRET");
    expect(text.length).toBeLessThan(2_000);
    // Invalid date is omitted, not invented; NaN usage is never-used, not a number.
    expect(text).not.toContain("no date saved");
    expect(text).toContain("Never used yet");
  });

  test("malformed imported shapes fall back to no-record, never crash", () => {
    for (const imported of [null, "junk", 42, [], { scripts: "nope", tampered: "nope" }]) {
      const lines = skillTrustLines({ source: "user", imported, usage: null }, opts);
      expect(lines.length).toBeGreaterThanOrEqual(2);
    }
    const bare = skillTrustLines({ source: "user", imported: { source: "https://example.com/x" }, usage: null }, opts);
    expect(bare[0]).toContain("a web page at example.com");
  });
});

describe("skillTrustLines usage (real counts only)", () => {
  test("singular, plural, missing date, zero, unavailable", () => {
    expect(skillTrustLines({ source: "bundled", usage: { total: 1, lastAt: new Date(NOW).toISOString() } }, opts).at(-1))
      .toBe("Used 1 time so far (last used today).");
    expect(skillTrustLines({ source: "bundled", usage: { total: 2 } }, opts).at(-1))
      .toBe("Used 2 times so far.");
    expect(skillTrustLines({ source: "bundled", usage: { total: 0 } }, opts).at(-1))
      .toContain("Never used yet");
    expect(skillTrustLines({ source: "bundled", usage: undefined }, opts).at(-1))
      .toBe("Usage counts are unavailable right now.");
  });

  test("normalizeSkills attaches counts from the map; without a map usage is unavailable", () => {
    const raw = [{ name: "bakery", description: "Helps.", source: "user" }];
    const withCounts = normalizeSkills(raw, new Map([["bakery", { total: 5, lastAt: new Date(NOW).toISOString() }]]), opts);
    expect(withCounts[0]!.trustLines.at(-1)).toContain("Used 5 times");
    const knownEmpty = normalizeSkills(raw, new Map(), opts);
    expect(knownEmpty[0]!.trustLines.at(-1)).toContain("Never used yet");
    const unknown = normalizeSkills(raw, undefined, opts);
    expect(unknown[0]!.trustLines.at(-1)).toContain("unavailable");
  });
});

describe("loaders attach provenance + usage from the real cores (temp HOME fixture)", () => {
  test("browser list and read viewer both carry tamper + real count", async () => {
    const home = mkdtempSync(join(tmpdir(), "ra-tui-trust-"));
    const prev = process.env.RA_PLUGIN_HOME;
    try {
      const dir = join(home, ".ra", "skills", "bakery-helper");
      mkdirSync(join(dir, "scripts"), { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "---\nname: bakery-helper\ndescription: Helps run the bakery rota.\nwhen-to-use: when planning shifts\n---\nStep one: check the oven.\n");
      writeFileSync(join(dir, "scripts", "run.sh"), "echo hi\n");
      writeFileSync(join(dir, ".ra-import.json"), JSON.stringify({
        kind: "ra-skill-import", version: 1, name: "bakery-helper",
        source: "https://example.com/bakery/SKILL.md?token=SECRET",
        sourceKind: "url", importedAt: new Date().toISOString(), untrusted: true,
        scripts: ["scripts/run.sh"],
        files: [{ path: "SKILL.md", sha256: "0".repeat(64), bytes: 1 }],
      }));
      writeFileSync(join(home, ".ra", "skill-usage.jsonl"),
        `${JSON.stringify({ skill: "bakery-helper", surface: "slash", at: new Date().toISOString() })}\n` +
        `${JSON.stringify({ skill: "bakery-helper", surface: "board", at: new Date().toISOString() })}\n`);
      process.env.RA_PLUGIN_HOME = home;

      const list = await loadSkillsForTui(home);
      expect(list.ok).toBe(true);
      const found = list.skills.find((s) => s.name === "bakery-helper");
      expect(found).toBeDefined();
      const listText = found!.trustLines.join("\n");
      expect(listText).toContain("a web page at example.com");
      expect(listText).toContain("Heads up: SKILL.md changed since you imported it.");
      expect(listText).toContain("Used 2 times so far");
      expect(listText).not.toContain("SECRET");

      const view = await loadSkillForTui("bakery-helper", home);
      expect(view.ok).toBe(true);
      if (view.ok) {
        expect(view.skill.body).toContain("check the oven");
        expect(view.skill.trustLines.join("\n")).toContain("Used 2 times so far");
        expect(view.skill.trustLines.join("\n")).toContain("Heads up:");
      }
    } finally {
      if (prev === undefined) delete process.env.RA_PLUGIN_HOME; else process.env.RA_PLUGIN_HOME = prev;
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("rendering: browser detail pane + read viewer header", () => {
  const trustLines = skillTrustLines({
    source: "user",
    imported: {
      source: "https://example.com/bakery/SKILL.md?token=SECRET",
      importedAt: new Date(NOW).toISOString(),
      scripts: ["scripts/run.sh"],
      tampered: ["SKILL.md (changed since import)"],
    },
    usage: { total: 2, lastAt: new Date(NOW).toISOString() },
  }, opts);
  const skills = [{ name: "bakery-helper", description: "Helps run the bakery rota.", whenToUse: "when planning shifts", source: "user", trustLines }];

  test("browser detail pane shows provenance, tamper, scripts, usage (desktop)", () => {
    const frame = renderSkillsOverlay({ screenW: 100, screenH: 24, style, skills, selected: 0 });
    const text = frame.lines.join("\n");
    expect(frame.lines).toHaveLength(24);
    expect(text).toContain("You added this skill");
    expect(text).toContain("Heads up: SKILL.md changed");
    expect(text).toContain("script files (run.sh)");
    expect(text).toContain("Used 2 times so far");
    expect(text).not.toContain("SECRET");
  });

  test("narrow browser + viewer fit width and keep footers", () => {
    const browser = renderSkillsOverlay({ screenW: 44, screenH: 24, style, skills, selected: 0 });
    expect(browser.lines).toHaveLength(24);
    for (const l of browser.lines) expect([...l].length).toBeLessThanOrEqual(44);
    expect(browser.lines.join("\n")).toContain("You added this skill");
    expect(browser.lines.at(-1)).toContain("esc");

    const view = renderSkillViewOverlay({
      screenW: 44, screenH: 24, style,
      skill: { ...skills[0]!, body: "Step one.", bodyChars: 9, bodyTruncated: false },
    });
    expect(view.lines).toHaveLength(24);
    for (const l of view.lines) expect([...l].length).toBeLessThanOrEqual(44);
    const text = view.lines.join("\n");
    expect(text).toContain("You added this skill");
    expect(text).toContain("Heads up:");
    expect(text).toContain("Used 2 times");
    expect(view.lines.at(-1)).toContain("esc back");
  });

  test("tiny-height viewer keeps body/footer pinned (trust trimmed, not body)", () => {
    const view = renderSkillViewOverlay({
      screenW: 80, screenH: 10, style,
      skill: { ...skills[0]!, body: "Step one.", bodyChars: 9, bodyTruncated: false },
    });
    expect(view.lines).toHaveLength(10);
    expect(view.lines.at(-1)).toContain("esc back");
  });

  test("skills without trustLines render exactly as before (back-compat)", () => {
    const bare = [{ name: "a", description: "d", source: "user" }];
    const frame = renderSkillsOverlay({ screenW: 80, screenH: 20, style, skills: bare, selected: 0 });
    expect(frame.lines.join("\n")).not.toContain("Used");
    const view = renderSkillViewOverlay({
      screenW: 80, screenH: 20, style,
      skill: { name: "a", description: "d", source: "user", body: "Do it.", bodyChars: 6, bodyTruncated: false },
    });
    expect(view.lines.join("\n")).toContain("Do it.");
  });

  test("wiring pins: native uses plain-words + skills-usage cores, overlays render trustLines", () => {
    const native = readFileSync(join(import.meta.dir, "..", "src", "tui", "native.ts"), "utf-8");
    expect(native).toContain("plainImportedSource");
    expect(native).toContain("plainTampered");
    expect(native).toContain('import("../skills-usage.ts")');
    const overlays = readFileSync(join(import.meta.dir, "..", "src", "tui", "overlays.ts"), "utf-8");
    expect(overlays).toContain("trustLines");
  });
});
