// W1-m skills-usage.ts direct entry bounds (2026-12-24 loop 1916Z).
// Pre-fix: null/getter/numeric opts raw-threw out of path/counts,
// empty home resolved cwd-relative, NAME_RE coerced null/undefined
// to skill names, huge name/clock persisted whole.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  recordSkillUse, skillUsageCounts, skillUsagePath,
  SKILL_USAGE_NAME_MAX_CHARS,
} from "../src/skills-usage.ts";

const homes: string[] = [];
const home = () => { const h = mkdtempSync(join(tmpdir(), "ra-usage-bounds-")); homes.push(h); return h; };
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const store = (h: string) => join(h, ".ra", "skill-usage.jsonl");

describe("skills-usage entry bounds", () => {
  test("junk opts/home never throw and never resolve cwd-relative", () => {
    for (const opts of [null, undefined, 42, "x", [], { home: "" }, { home: 42 },
      { home: "a\0b" }, Object.defineProperty({}, "home", { get() { throw new Error("boom"); } })]) {
      const p = skillUsagePath(opts as never);
      expect(p.startsWith("/")).toBe(true);
      expect(p.endsWith(join(".ra", "skill-usage.jsonl"))).toBe(true);
    }
    expect(() => skillUsageCounts(null as never)).not.toThrow();
    const prev = process.env.RA_PLUGIN_HOME;
    process.env.RA_PLUGIN_HOME = "";
    try { expect(skillUsagePath().startsWith("/")).toBe(true); }
    finally { if (prev === undefined) delete process.env.RA_PLUGIN_HOME; else process.env.RA_PLUGIN_HOME = prev; }
  });

  test("junk/huge names and surfaces are not recorded; normal row byte-identical", () => {
    const h = home();
    for (const name of [null, undefined, 42, {}, "a".repeat(SKILL_USAGE_NAME_MAX_CHARS + 1), "-bad", "has space"])
      recordSkillUse(name as never, "cli", { home: h });
    recordSkillUse("ok", { toString: () => "cli" } as never, { home: h });
    recordSkillUse("ok", "nope" as never, { home: h });
    expect(existsSync(store(h))).toBe(false);
    recordSkillUse("plan-first", "board", { home: h, now: () => new Date("2026-12-24T12:00:00.000Z") });
    expect(readFileSync(store(h), "utf-8"))
      .toBe('{"skill":"plan-first","surface":"board","at":"2026-12-24T12:00:00.000Z"}\n');
    recordSkillUse("a".repeat(SKILL_USAGE_NAME_MAX_CHARS), "cli", { home: h });
    expect(skillUsageCounts({ home: h }).counts.size).toBe(2);
  });

  test("hostile clock falls back to a sane timestamp, never persists junk", () => {
    const h = home();
    recordSkillUse("ok", "cli", { home: h, now: (() => ({ toISOString: () => "x".repeat(100_000) })) as never });
    recordSkillUse("ok", "cli", { home: h, now: (() => { throw new Error("boom"); }) as never });
    recordSkillUse("ok", "cli", { home: h, now: "junk" as never });
    const rows = readFileSync(store(h), "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    expect(rows.length).toBe(3);
    for (const r of rows) {
      expect(r.at.length).toBeLessThanOrEqual(64);
      expect(Number.isNaN(Date.parse(r.at))).toBe(false);
    }
  });

  test("hostile store rows are skipped and counted, normal counts unchanged", () => {
    const h = home();
    mkdirSync(join(h, ".ra"), { recursive: true });
    writeFileSync(store(h), [
      JSON.stringify({ skill: "b".repeat(500_000), surface: "cli", at: "2026-01-01T00:00:00Z" }),
      JSON.stringify({ skill: "ok", surface: "cli", at: `2026-01-01T00:00:00.000Z${" ".repeat(100_000)}` }),
      "null", "42",
      JSON.stringify({ skill: "ok", surface: "cli", at: "2026-01-02T00:00:00.000Z" }),
      JSON.stringify({ skill: "ok", surface: "slash", at: "2026-01-01T00:00:00.000Z" }),
    ].join("\n"));
    const r = skillUsageCounts({ home: h });
    expect(r.skippedLines).toBe(4);
    expect(r.counts.get("ok")).toEqual({
      total: 2, lastAt: "2026-01-02T00:00:00.000Z", bySurface: { cli: 1, slash: 1 },
    });
    expect([...r.counts.keys()].every((k) => k.length <= SKILL_USAGE_NAME_MAX_CHARS)).toBe(true);
  });
});
