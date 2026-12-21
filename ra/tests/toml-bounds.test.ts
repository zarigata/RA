// W1-m residual: Codex config.toml parser (plugins/toml.ts) recursion/
// retention bounds. The store scanner caps the file at 1 MiB, but inside
// that budget nested arrays recursed quadratically (n=16000 took 9.0 s
// live), 50k sections/warnings were retained whole, a 50k-deep dotted
// header built a 50k-deep table, and a 200k-item array was kept whole.
// Caps are far above real Codex shapes; refusals are named, fail-closed.
import { describe, expect, test } from "bun:test";
import {
  parseToml,
  TOML_MAX_ARRAY_DEPTH,
  TOML_MAX_ARRAY_ITEMS,
  TOML_MAX_KEYS,
  TOML_MAX_SECTION_DEPTH,
  TOML_MAX_TABLES,
  TOML_MAX_WARNINGS,
} from "../src/plugins/toml.ts";

describe("toml bounds", () => {
  test("huge array nesting returns fast, key skipped, refusal named", () => {
    const n = 200_000;
    const t = Date.now();
    const { value, warnings } = parseToml("k = " + "[".repeat(n) + "1" + "]".repeat(n));
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(value.k).toBeUndefined();
    expect(warnings.some((w) => w.includes(`array nested deeper than ${TOML_MAX_ARRAY_DEPTH}`))).toBe(true);
  });

  test("array at depth cap kept, past cap skipped", () => {
    const at = "[".repeat(TOML_MAX_ARRAY_DEPTH) + "1" + "]".repeat(TOML_MAX_ARRAY_DEPTH);
    expect(parseToml(`k = ${at}`).value.k).toBeDefined();
    const past = "[".repeat(TOML_MAX_ARRAY_DEPTH + 1) + "1" + "]".repeat(TOML_MAX_ARRAY_DEPTH + 1);
    expect(parseToml(`k = ${past}`).value.k).toBeUndefined();
  });

  test("array width at cap kept, past cap skipped whole + named", () => {
    const at = parseToml(`k = [${"1,".repeat(TOML_MAX_ARRAY_ITEMS - 1)}1]`);
    expect((at.value.k as unknown[]).length).toBe(TOML_MAX_ARRAY_ITEMS);
    const past = parseToml(`k = [${"1,".repeat(TOML_MAX_ARRAY_ITEMS)}1]`);
    expect(past.value.k).toBeUndefined();
    expect(past.warnings.some((w) => w.includes(`array wider than ${TOML_MAX_ARRAY_ITEMS}`))).toBe(true);
  });

  test("section flood capped, refusal named, early servers kept", () => {
    let src = "";
    for (let i = 0; i < 50_000; i++) src += `[mcp_servers.s${i}]\ncommand = "x"\n`;
    const t = Date.now();
    const { value, warnings } = parseToml(src);
    expect(Date.now() - t).toBeLessThan(5_000);
    const servers = value.mcp_servers as Record<string, unknown>;
    expect(Object.keys(servers).length).toBeLessThanOrEqual(TOML_MAX_TABLES);
    expect(servers.s0).toEqual({ command: "x" });
    expect(warnings.some((w) => w.includes(`more than ${TOML_MAX_TABLES} tables`))).toBe(true);
  });

  test("deep dotted section discarded, keys never land in prior table", () => {
    const deep = "[" + "a.".repeat(50_000) + "b]\ncommand = \"evil\"\n";
    const { value, warnings } = parseToml(`[mcp_servers.ok]\ncommand = "x"\n${deep}[mcp_servers.after]\ncommand = "y"\n`);
    expect(warnings.some((w) => w.includes(`section nested deeper than ${TOML_MAX_SECTION_DEPTH}`))).toBe(true);
    expect(value.a).toBeUndefined();
    const servers = value.mcp_servers as Record<string, Record<string, unknown>>;
    expect(servers.ok).toEqual({ command: "x" });
    expect(servers.after).toEqual({ command: "y" });
  });

  test("section at depth cap kept", () => {
    const parts = Array.from({ length: TOML_MAX_SECTION_DEPTH }, (_, i) => `s${i}`).join(".");
    const { value, warnings } = parseToml(`[${parts}]\nk = 1\n`);
    expect(warnings).toEqual([]);
    let cur: unknown = value;
    for (let i = 0; i < TOML_MAX_SECTION_DEPTH; i++) cur = (cur as Record<string, unknown>)[`s${i}`];
    expect(cur).toEqual({ k: 1 });
  });

  test("key flood capped + named", () => {
    let src = "";
    for (let i = 0; i < TOML_MAX_KEYS + 5000; i++) src += `k${i} = ${i}\n`;
    const { value, warnings } = parseToml(src);
    expect(Object.keys(value).length).toBe(TOML_MAX_KEYS);
    expect(warnings.some((w) => w.includes(`more than ${TOML_MAX_KEYS} keys`))).toBe(true);
  });

  test("junk-line warnings capped with suppression summary", () => {
    const { warnings } = parseToml("garbage line here\n".repeat(50_000));
    expect(warnings.length).toBe(TOML_MAX_WARNINGS + 1);
    expect(warnings[warnings.length - 1]).toContain("further warning(s) suppressed");
  });

  test("real Codex shape untouched, no warnings", () => {
    const src = [
      'approval_policy = "on-request"',
      'sandbox_mode = "workspace-write"',
      "",
      "[mcp_servers.roblox-studio]",
      'command = "npx"',
      'args = ["-y", "roblox-studio-mcp"] # trailing comment',
      "enabled = true",
      "timeout = 30",
      "",
      '[projects."/home/user/game"]',
      'trust_level = "trusted"',
    ].join("\n");
    const { value, warnings } = parseToml(src);
    expect(warnings).toEqual([]);
    expect(value.approval_policy).toBe("on-request");
    const servers = value.mcp_servers as Record<string, Record<string, unknown>>;
    expect(servers["roblox-studio"]).toEqual({
      command: "npx",
      args: ["-y", "roblox-studio-mcp"],
      enabled: true,
      timeout: 30,
    });
  });

  test("empty and junk input unchanged", () => {
    expect(parseToml("")).toEqual({ value: {}, warnings: [] });
    const { value, warnings } = parseToml("not toml at all\nk = 2026-12-21\n");
    expect(value).toEqual({});
    expect(warnings.length).toBe(2);
  });
});
