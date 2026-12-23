// agent-dispatch-core-bounds.test.ts — W1-m: agent.ts tool-dispatch
// core (execToolBlock/splitToolBlocks/validateUpdatedInput)
// null/hostile-shape bounds. Hostile shapes must never throw raw and
// never grant (no tool runs on unreadable ctx/content/permissions/
// config/harness/callbacks): unreadable = named refusal, fail closed.
// Normal behaviour pinned. Local only — no model/network calls.

import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execToolBlock, splitToolBlocks, validateUpdatedInput } from "../src/agent.ts";
import { BudgetError } from "../src/exit-codes.ts";

const N = null as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function proj() {
  const cwd = mkdtempSync(join(tmpdir(), "ra-dispatch-"));
  dirs.push(cwd);
  writeFileSync(join(cwd, "a.txt"), "hello\n");
  return { cwd, ctx: { cwd } as never };
}
const getter = (key: string) => Object.defineProperty({}, key, { get() { throw new Error("getter boom"); } }) as never;

describe("split/validate core bounds", () => {
  test("splitToolBlocks: unreadable content yields no blocks, normal split identical", () => {
    expect(splitToolBlocks("READ a.txt\nBASH echo hi")).toEqual(["READ a.txt", "BASH echo hi"]);
    expect(splitToolBlocks("just prose")).toEqual(["just prose"]);
    for (const bad of [N, 123, THROWER, {}, []]) {
      expect(splitToolBlocks(bad as never)).toEqual([]);
    }
  });

  test("validateUpdatedInput: unreadable verb/input is an error, never valid", () => {
    expect(validateUpdatedInput("read", "READ a.txt")).toBeNull();
    expect(validateUpdatedInput("bash", "WRITE x")).toContain("changes the tool");
    for (const [v, u] of [[N, "READ a.txt"], ["read", N], [123, 123], ["", "READ a.txt"], ["read", THROWER]] as never[][]) {
      const r = validateUpdatedInput(v as never, u as never);
      expect(typeof r).toBe("string");
      expect(r).toContain("unreadable");
    }
  });
});

describe("execToolBlock entry bounds", () => {
  test("unreadable ctx/content refuse by name, no tool runs; normal READ/DONE identical", async () => {
    const { cwd, ctx } = proj();
    expect((await execToolBlock(ctx, "READ a.txt")).note).toContain("hello");
    expect(await execToolBlock(ctx, "DONE finished")).toEqual({ done: true, note: "finished" });
    for (const [c, body] of [
      [N, "READ a.txt"], ["x", "READ a.txt"], [{}, "READ a.txt"], [{ cwd: "" }, "BASH echo pwned"],
      [{ cwd: 123 }, "READ a.txt"], [getter("cwd"), "READ a.txt"],
      [ctx, N], [ctx, 123], [ctx, THROWER], [ctx, { toString: () => "BASH echo pwned" }],
      [{ cwd, signal: { throwIfAborted: "x" } }, "READ a.txt"],
      [{ cwd, capabilities: { tools: "x" } }, "hello prose"],
      [{ cwd, capabilities: "x" }, "READ a.txt"],
    ] as never[][]) {
      const r = await execToolBlock(c as never, body as never);
      expect(r.done).toBe(false);
      expect(r.note).toContain("unreadable");
      expect(r.note).not.toContain("hello");
    }
    expect(existsSync(join(cwd, "a.txt"))).toBe(true);
  });

  test("hostile permissions/config never grant: string perms, bad values, throwing getters, string config", async () => {
    const { ctx } = proj();
    // Normal deny still denies.
    expect((await execToolBlock(ctx, "BASH echo hi", undefined, { bash: "deny" })).note).toContain("not permitted");
    for (const perms of ["deny", { bash: 123 }, { bash: "maybe" }, getter("bash"), []] as never[]) {
      const r = await execToolBlock(ctx, "BASH echo pwned-perm", undefined, perms as never);
      expect(r.note).toContain("unreadable");
      expect(r.note).not.toContain("pwned-perm\n");
    }
    for (const cfg of ["x", 123, [], getter("airgap"), getter("edit_review")] as never[]) {
      const r = await execToolBlock(ctx, "READ a.txt", cfg as never);
      expect(r.note).toContain("unreadable");
      expect(r.note).not.toContain("hello");
    }
  });

  test("hostile bashPatterns/harness/callbacks refuse; normal patterns still decide", async () => {
    const { ctx } = proj();
    expect((await execToolBlock(ctx, "BASH echo hi", undefined, null, undefined, [{ pattern: "*", level: "deny" }])).note)
      .toContain("not permitted");
    for (const pats of ["x", [null], [{ pattern: 123, level: "allow" }], [{ pattern: "echo*", level: "maybe" }]] as never[]) {
      const r = await execToolBlock(ctx, "BASH echo pwned-pat", undefined, null, undefined, pats as never);
      expect(r.note).toContain("unreadable");
    }
    for (const h of ["x", {}, { profile: null, repairState: {} }, { profile: {}, repairState: {} },
      { profile: { id: "p", toolCall: {}, editFormat: "search-replace", toolOutput: {} }, repairState: null }] as never[]) {
      const r = await execToolBlock(ctx, "READ a.txt", undefined, null, undefined, undefined, undefined, h as never);
      expect(r.note).toContain("unreadable");
      expect(r.note).not.toContain("hello");
    }
    const spawnBad = await execToolBlock(ctx, "TASK coder do thing", undefined, null, "yes" as never);
    expect(spawnBad.note).toContain("unreadable");
    const mcpBad = await execToolBlock(ctx, "MCP srv.tool {}", undefined, null, undefined, undefined, "yes" as never);
    expect(mcpBad.note).toContain("unreadable");
  });

  test("spawn/mcp callback failures and non-string results are named errors, shape stays {done,note:string}", async () => {
    const { ctx } = proj();
    expect((await execToolBlock(ctx, "TASK coder do thing", undefined, null, async () => "sub-result")).note)
      .toContain("sub-result");
    expect((await execToolBlock(ctx, "MCP srv.tool {}", undefined, null, undefined, undefined, async () => "mcp-result")).note)
      .toBe("mcp-result");
    const spawnThrow = await execToolBlock(ctx, "TASK coder do thing", undefined, null,
      (async () => { throw new Error("spawn boom"); }) as never);
    expect(spawnThrow.note).toContain("Error:");
    expect(spawnThrow.note).toContain("spawn boom");
    // Budget breaches stop the run by name, never become a tool note.
    await expect(execToolBlock(ctx, "TASK coder do thing", undefined, null,
      (async () => { throw new BudgetError("cap exceeded"); }) as never)).rejects.toThrow("cap exceeded");
    const spawnNum = await execToolBlock(ctx, "TASK coder do thing", undefined, null, (async () => 123) as never);
    expect(typeof spawnNum.note).toBe("string");
    expect(spawnNum.note).toContain("Error:");
    const mcpNull = await execToolBlock(ctx, "MCP srv.tool {}", undefined, null, undefined, undefined,
      (async () => null) as never);
    expect(typeof mcpNull.note).toBe("string");
    expect(mcpNull.note).toContain("Error:");
  });
});
