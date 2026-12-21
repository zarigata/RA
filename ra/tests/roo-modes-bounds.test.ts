// W1-m residual: .roomodes parser recursion/retention bounds. The store
// scanner caps the file at 1 MiB, but inside that budget flow-list
// nesting recursed per bracket with a quadratic re-scan (20k nested
// brackets took 13.6 s live; 200k never finished), dash-nesting
// recursed per "- ", and JSON modes/groups/warnings materialised
// without limit (100k bogus groups -> 100k warnings, each printed).
// Caps are far above real shapes; truncation is named, never silent.
import { describe, expect, test } from "bun:test";
import {
  parseRoomodes,
  ROO_MAX_BLOCK_DEPTH,
  ROO_MAX_FLOW_DEPTH,
  ROO_MAX_FLOW_ITEMS,
  ROO_MAX_GROUPS_PER_MODE,
  ROO_MAX_MODES,
  ROO_MAX_WARNINGS,
} from "../src/plugins/roo-modes.ts";

const yamlWithGroups = (groups: string) =>
  `customModes:\n  - slug: ok\n    roleDefinition: x\n    groups: ${groups}\n`;

describe("roo-modes bounds", () => {
  test("huge flow nesting returns fast, mode kept, truncation named", () => {
    const n = 200_000;
    const t = Date.now();
    const { modes, warnings } = parseRoomodes(yamlWithGroups("[".repeat(n) + "]".repeat(n)));
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(modes.length).toBe(1);
    expect(modes[0]!.groups).toEqual([]);
    expect(warnings.some((w) => w.includes(`flow list nested deeper than ${ROO_MAX_FLOW_DEPTH}`))).toBe(true);
  });

  test("flow nesting at the cap still parses; one past it is labelled", () => {
    const at = "[".repeat(ROO_MAX_FLOW_DEPTH) + "]".repeat(ROO_MAX_FLOW_DEPTH);
    // splitFlow is not bracket-aware (pre-existing), so the nested entry
    // is an unparseable group — but no depth warning at the cap.
    expect(parseRoomodes(yamlWithGroups(at)).warnings.some((w) => w.includes("flow list nested deeper"))).toBe(false);
    const past = "[".repeat(ROO_MAX_FLOW_DEPTH + 1) + "]".repeat(ROO_MAX_FLOW_DEPTH + 1);
    const r = parseRoomodes(yamlWithGroups(past));
    expect(r.warnings.some((w) => w.includes("flow list nested deeper"))).toBe(true);
  });

  test("real block tuple shape untouched, no warnings", () => {
    const raw = [
      "customModes:",
      "  - slug: ok",
      "    roleDefinition: x",
      "    groups:",
      "      - read",
      "      - - edit",
      "        - fileRegex: x",
      "",
    ].join("\n");
    const { modes, warnings } = parseRoomodes(raw);
    expect(warnings).toEqual([]);
    expect(modes[0]!.groups.map((g) => g.name)).toEqual(["read", "edit"]);
  });

  test("flow width truncated with honest count", () => {
    const wide = `[${Array.from({ length: ROO_MAX_FLOW_ITEMS + 500 }, () => "read").join(", ")}]`;
    const { modes, warnings } = parseRoomodes(yamlWithGroups(wide));
    expect(warnings.some((w) => w.includes(`flow list truncated: keeping first ${ROO_MAX_FLOW_ITEMS} of ${ROO_MAX_FLOW_ITEMS + 500}`))).toBe(true);
    // groups cap then applies on top, also named
    expect(modes[0]!.groups.length).toBe(ROO_MAX_GROUPS_PER_MODE);
    expect(warnings.some((w) => w.includes("groups list truncated"))).toBe(true);
  });

  test("dash nesting cannot recurse unbounded or hang", () => {
    const raw = `customModes:\n  ${"- ".repeat(50_000)}slug: ok\n`; // old code: RangeError
    const t = Date.now();
    const { modes, warnings } = parseRoomodes(raw);
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(modes).toEqual([]);
    expect(warnings.some((w) => w.includes(`block nested deeper than ${ROO_MAX_BLOCK_DEPTH}`))).toBe(true);
  });

  test("deep indent nesting is bounded and labelled", () => {
    let raw = "customModes:\n";
    for (let d = 1; d <= 300; d++) raw += `${"  ".repeat(d)}k${d}:\n`;
    const t = Date.now();
    const { warnings } = parseRoomodes(raw);
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(warnings.length).toBeLessThanOrEqual(ROO_MAX_WARNINGS + 1);
  });

  test("JSON modes truncated with honest count", () => {
    const doc = { customModes: Array.from({ length: ROO_MAX_MODES + 100 }, (_, i) => ({ slug: `m${i}`, roleDefinition: "x" })) };
    const { modes, warnings } = parseRoomodes(JSON.stringify(doc));
    expect(modes.length).toBe(ROO_MAX_MODES);
    expect(warnings).toEqual([`customModes list truncated: keeping first ${ROO_MAX_MODES} of ${ROO_MAX_MODES + 100} entries`]);
  });

  test("JSON groups + warnings bounded, overflow summarised not silent", () => {
    const doc = { customModes: [{ slug: "ok", roleDefinition: "x", groups: Array.from({ length: 100_000 }, () => "bogus") }] };
    const { modes, warnings } = parseRoomodes(JSON.stringify(doc));
    expect(modes[0]!.groups).toEqual([]);
    expect(warnings.length).toBeLessThanOrEqual(ROO_MAX_WARNINGS + 1);
    expect(warnings.some((w) => w.includes("groups list truncated"))).toBe(true);
    expect(warnings.length).toBe(ROO_MAX_GROUPS_PER_MODE + 1); // was 100,000
  });

  test("YAML warnings bounded with suppression summary", () => {
    const lines = ["customModes:"];
    for (let i = 0; i < 500; i++) lines.push(`  - slug: 'bad slug ${i}!'`, "    roleDefinition: x");
    const { modes, warnings } = parseRoomodes(lines.join("\n"));
    expect(modes).toEqual([]);
    expect(warnings.length).toBe(ROO_MAX_WARNINGS + 1);
    expect(warnings[warnings.length - 1]).toContain("suppressed (400 so far");
  });

  test("empty / junk inputs unchanged", () => {
    expect(parseRoomodes("").modes).toEqual([]);
    expect(parseRoomodes("totally: unrelated").warnings).toContain("no customModes list found (skipped)");
    expect(parseRoomodes("{}").warnings).toEqual(["no customModes list found (skipped)"]);
  });
});
