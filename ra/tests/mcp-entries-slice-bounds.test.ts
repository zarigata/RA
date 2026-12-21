// W1-m residual: mcp/mcp-skills entries-slice sites + GA frontmatter
// retention + scrub depth bypass. Pre-fix on 65c0793: depth>6 schema
// subtrees retained RAW (secret shapes persisted unscrubbed),
// cyclic/BigInt/throwing-getter schema threw raw out of
// sanitizeMcpTools, entries().slice(128)/keys().filter().slice(64)
// fired 200,000 Proxy descriptor traps before caps, GA frontmatter
// retained whole (100,001 keys), mismatch join 788,888 chars.
// Recorded/mocked only, no network.
import { describe, expect, test } from "bun:test";
import { negotiatedOf, sanitizeMcpTools } from "../src/mcp.ts";
import {
  frontmatterMismatches, parseGaSkillEntry, parseMcpSkillList,
} from "../src/mcp-skills.ts";

function trapProxy(n: number) {
  const many: Record<string, number> = {};
  for (let i = 0; i < n; i++) many[`k${i}`] = i;
  let traps = 0;
  const px = new Proxy(many, {
    getOwnPropertyDescriptor(t, k) {
      traps++;
      return Object.getOwnPropertyDescriptor(t, k);
    },
  });
  return { px, traps: () => traps };
}

describe("W1-m mcp entries-slice / scrub / frontmatter bounds", () => {
  test("ordinary schema preserved exactly, shallow secret scrubbed", () => {
    const t = sanitizeMcpTools([{
      name: "ok", description: "d",
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
    }]);
    expect(t).toEqual([{
      name: "ok", description: "d",
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
    }]);
  });

  test("depth>6 subtree truncated by name, secret never retained raw", () => {
    let deep: unknown = { note: "Bearer abcdefgh12345678" };
    for (let i = 0; i < 7; i++) deep = { a: deep };
    const t = sanitizeMcpTools([{ name: "t", inputSchema: deep }]);
    expect(JSON.stringify(t)).not.toContain("abcdefgh12345678");
    expect(JSON.stringify(t)).toContain("[truncated]");
  });

  test("cyclic / BigInt / throwing-getter schema never throws, no echo", () => {
    const cyc: Record<string, unknown> = { a: {} };
    (cyc.a as Record<string, unknown>).self = cyc;
    expect(() => sanitizeMcpTools([{ name: "t", inputSchema: cyc }])).not.toThrow();
    expect(() => sanitizeMcpTools([{ name: "t", inputSchema: { n: 10n } }])).not.toThrow();
    const g: Record<string, unknown> = {};
    Object.defineProperty(g, "x", {
      enumerable: true,
      get() { throw new Error("getter-secret-msg"); },
    });
    const t = sanitizeMcpTools([{ name: "t", inputSchema: g }]);
    expect(t.map((x) => x.name)).toEqual(["t"]); // tool kept, schema dropped
    expect(t[0]!.inputSchema).toBeUndefined();
    expect(JSON.stringify(t)).not.toContain("getter-secret-msg");
  });

  test("scrub enumeration bounded: descriptor traps near kept cap", () => {
    const { px, traps } = trapProxy(200_000);
    sanitizeMcpTools([{ name: "t", inputSchema: px }]);
    expect(traps()).toBeLessThan(1_000); // was 200,000
  });

  test("negotiatedOf enumeration bounded + getter-safe", () => {
    const { px, traps } = trapProxy(200_000);
    expect(negotiatedOf({ capabilities: px }).capabilityKeys).toHaveLength(64);
    expect(traps()).toBeLessThan(1_000); // was 200,000
    const evil: Record<string, unknown> = {};
    Object.defineProperty(evil, "capabilities", {
      enumerable: true,
      get() { throw new Error("nope-secret"); },
    });
    expect(negotiatedOf(evil)).toEqual({ capabilityKeys: [], extensionKeys: [] });
  });

  test("oversize GA frontmatter refused by name, not retained whole", () => {
    const fm: Record<string, unknown> = { name: "ok" };
    for (let i = 0; i < 100_000; i++) fm[`f${i}`] = "v".repeat(50);
    const list = parseMcpSkillList({ skills: [
      { uri: "skill://ok/SKILL.md", frontmatter: fm, resources: "dynamic" },
    ] });
    expect(list.skills).toHaveLength(0);
    expect(list.refused.join(" ")).toContain("frontmatter too large");
    const ga = parseGaSkillEntry(
      { uri: "skill://ok/SKILL.md", frontmatter: { name: "ok", big: "x".repeat(9_000) }, resources: "dynamic" });
    expect(ga && "error" in ga && ga.error).toContain("frontmatter too large");
  });

  test("ordinary GA frontmatter retained scalar-only, mismatch exact", () => {
    const ga = parseGaSkillEntry({ uri: "skill://ok/SKILL.md",
      frontmatter: { name: "ok", description: "D", nested: { x: 1 } },
      resources: "dynamic" });
    expect(ga && "summary" in ga && ga.summary.frontmatter)
      .toEqual({ name: "ok", description: "D" });
    expect(frontmatterMismatches({ name: "ok" }, "---\nname: ok\n---\n")).toEqual([]);
    expect(frontmatterMismatches({ name: "no" }, "---\nname: ok\n---\n")).toEqual(["name"]);
  });

  test("mismatch list capped with counted remainder, fail-closed", () => {
    const fm: Record<string, unknown> = { name: "ok" };
    for (let i = 0; i < 100_000; i++) fm[`f${i}`] = "v";
    const bad = frontmatterMismatches(fm, "---\nname: ok\n---\nbody");
    expect(bad.length).toBeLessThanOrEqual(33); // was 100,000
    expect(bad.join(", ").length).toBeLessThan(2_000); // was 788,888
    expect(bad[bad.length - 1]).toMatch(/\(\+\d+ more\)/);
  });
});
