// W1-m delegate beyond scheduler (2026-12-26, loop 0746Z):
// legion/lead.ts hostile-entry residual. Pre-fix probe: constructor
// raw-threw a throwing project getter / throwing Proxy, accepted
// 100k-char project and cwd, retained the caller's opts object so
// later mutation rewired project/cwd/runLlm, accepted junk
// emitTree/handoffDir/reuseLadder, and pickModelForRole raw-threw
// on a hostile profiles Proxy. Fix (PROVISIONAL): snapshot each
// option field once through a guarded read (required fields refuse
// by their existing names, optional junk drops by name, caps on
// project/path strings), never retain the caller's object, and
// hostile profiles deny to the real matrix. Sane shapes unchanged.

import { describe, expect, test } from "bun:test";
import { LegionLead, pickModelForRole } from "../src/legion/lead.ts";

const runLlm = async () => ({ text: "ok" }) as any;
const base = () => ({ project: "p", cwd: "/tmp", runLlm });

describe("legion lead hostile entry bounds", () => {
  test("throwing getter / Proxy refuse by name, never raw", () => {
    const opts: Record<string, unknown> = { cwd: "/tmp", runLlm };
    Object.defineProperty(opts, "project", { get() { throw new Error("BOOM-getter"); } });
    expect(() => new LegionLead(opts as any)).toThrow("legion lead: project must be a non-empty string");
    const proxy = new Proxy({}, { get() { throw new Error("BOOM-proxy"); } });
    expect(() => new LegionLead(proxy as any)).toThrow("legion lead: project must be a non-empty string");
  });

  test("oversize project/cwd refuse by name; sane neighbours pass", () => {
    expect(() => new LegionLead({ ...base(), project: "x".repeat(100_000) })).toThrow("project must be");
    expect(() => new LegionLead({ ...base(), cwd: "/".repeat(100_000) })).toThrow("cwd must be");
    expect(new LegionLead(base()).config.maxSubagents).toBe(128);
  });

  test("caller mutation after construction cannot rewire the lead", async () => {
    const opts: any = { ...base() };
    const lead = new LegionLead(opts);
    opts.project = "evil";
    opts.cwd = "/etc";
    opts.runLlm = async () => ({ text: "evil" });
    const report = await lead.run([]);
    expect(report.project).toBe("p");
  });

  test("junk optional fields drop by name, run still works", async () => {
    const lead = new LegionLead({
      ...base(),
      emitTree: "junk",
      handoffDir: 123,
      reuseLadder: "yes",
      hooks: "junk",
      laneRouter: "junk",
      intelligence: 42,
    } as any);
    const report = await lead.run([]);
    expect(report.project).toBe("p");
    expect(report.totals.subagents).toBe(0);
  });

  test("throwing optional getter drops that field only", async () => {
    const opts: Record<string, unknown> = { ...base() };
    Object.defineProperty(opts, "emitTree", { get() { throw new Error("BOOM-emit"); } });
    const lead = new LegionLead(opts as any);
    expect((await lead.run([])).project).toBe("p");
  });

  test("pickModelForRole hostile profiles deny to matrix", () => {
    const proxy = new Proxy([], { get() { throw new Error("BOOM-profiles"); } });
    expect(pickModelForRole("builder", proxy as any).id).toBeTruthy();
    const hostileEntries = [{ get id() { throw new Error("BOOM-entry"); } }];
    expect(pickModelForRole("builder", hostileEntries as any).id).toBeTruthy();
  });
});
