import { afterAll, describe, expect, test } from "bun:test";
import { selfHeal, SELFHEAL_ATTEMPTS_MAX, SELFHEAL_FILES_MAX } from "../src/selfheal.ts";
import { UsageError } from "../src/exit-codes.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";

const tmp = makeTmpTracker();
afterAll(() => tmp.cleanup());
function fixture() {
  const cwd = tmp.dir("ra-heal-bounds-");
  writeFileSync(join(cwd, "a.py"), "def foo(:\n    pass\n"); // broken: diagnostics
  return cwd;
}
const base = (cwd: string) => ({
  cwd, files: ["a.py"],
  runTest: async () => false, attemptFix: async () => true,
});

describe("selfHeal entry bounds (W1-m)", () => {
  test("junk opts refuse by name, never raw TypeError", async () => {
    for (const junk of [null, undefined, 42, "x", []]) {
      await expect(selfHeal(junk as never)).rejects.toBeInstanceOf(UsageError);
    }
    const cwd = fixture();
    await expect(selfHeal({ ...base(cwd), cwd: 42 } as never)).rejects.toThrow(/self-heal cwd/);
    await expect(selfHeal({ ...base(cwd), cwd: "" })).rejects.toThrow(/self-heal cwd/);
    await expect(selfHeal({ ...base(cwd), cwd: "a\0b" })).rejects.toThrow(/self-heal cwd/);
    await expect(selfHeal({ ...base(cwd), files: "a.py" } as never)).rejects.toThrow(/files must be a list/);
    await expect(selfHeal({ ...base(cwd), files: [42] } as never)).rejects.toThrow(/files\[0\]/);
    await expect(selfHeal({ ...base(cwd), runTest: "yes" } as never)).rejects.toThrow(/runTest must be a function/);
    await expect(selfHeal({ ...base(cwd), attemptFix: null } as never)).rejects.toThrow(/attemptFix must be a function/);
    await expect(selfHeal({ ...base(cwd), bugsFile: 7 } as never)).rejects.toThrow(/bugsFile/);
    // Refusals happen before any test run or BUGS.md write.
    expect(existsSync(join(cwd, "BUGS.md"))).toBe(false);
  });

  test("hostile getters refuse by name; fields read once", async () => {
    const cwd = fixture();
    const hostile = Object.defineProperty({ ...base(cwd) }, "maxAttempts", {
      get() { throw new Error("boom-getter"); },
    });
    await expect(selfHeal(hostile)).rejects.toThrow(/options could not be read/);
    let reads = 0;
    const counting = Object.defineProperty({ ...base(cwd), maxAttempts: 1 }, "cwd", {
      get() { reads++; return cwd; },
    });
    const r = await selfHeal(counting);
    expect(r.attempts).toBe(1);
    expect(reads).toBe(1);
  });

  test("maxAttempts junk refuses; NaN/negative never silently zero-attempt", async () => {
    const cwd = fixture();
    for (const bad of [NaN, -5, 0, 2.5, Infinity, SELFHEAL_ATTEMPTS_MAX + 1, "3"]) {
      await expect(selfHeal({ ...base(cwd), maxAttempts: bad } as never))
        .rejects.toThrow(/maxAttempts must be a whole number/);
    }
    expect(existsSync(join(cwd, "BUGS.md"))).toBe(false);
    // Bounds themselves work.
    expect((await selfHeal({ ...base(cwd), maxAttempts: 1 })).attempts).toBe(1);
    let calls = 0;
    const r = await selfHeal({
      ...base(cwd), maxAttempts: SELFHEAL_ATTEMPTS_MAX,
      runTest: async () => { calls++; return false; },
    });
    expect(r.attempts).toBe(SELFHEAL_ATTEMPTS_MAX);
    expect(calls).toBe(SELFHEAL_ATTEMPTS_MAX);
  });

  test("files cap refuses whole; at-cap accepted", async () => {
    const cwd = fixture();
    const over = Array.from({ length: SELFHEAL_FILES_MAX + 1 }, (_, i) => `f${i}.txt`);
    await expect(selfHeal({ ...base(cwd), files: over })).rejects.toThrow(/over the 256-file cap/);
    const atCap = Array.from({ length: SELFHEAL_FILES_MAX }, (_, i) => `f${i}.txt`);
    const r = await selfHeal({ ...base(cwd), files: atCap, maxAttempts: 1 });
    expect(r.attempts).toBe(1);
    expect(r.log).toContain("(224 more)");
  });

  test("huge filename echo bounded in log and BUGS.md", async () => {
    const cwd = fixture();
    const huge = `${"x".repeat(100_000)}.py`;
    // Over the path cap: refused by name, nothing written.
    await expect(selfHeal({ ...base(cwd), files: [huge] })).rejects.toThrow(/files\[0\]/);
    expect(existsSync(join(cwd, "BUGS.md"))).toBe(false);
    // A long-but-legal name is echo-truncated in the log.
    const long = `${"y".repeat(600)}.py`;
    const r = await selfHeal({ ...base(cwd), files: [long], maxAttempts: 1 });
    expect(r.log.length).toBeLessThan(2_000);
    expect(r.log).toContain("[truncated:");
    expect(readFileSync(join(cwd, "BUGS.md"), "utf-8").length).toBeLessThan(2_500);
  });

  test("normal behaviour byte-identical: pass, retry log shape", async () => {
    const cwd = fixture();
    const pass = await selfHeal({ ...base(cwd), runTest: async () => true });
    expect(pass).toEqual({ attempts: 1, passed: true, diagnostics: [], log: "" });
    const fail = await selfHeal({ ...base(cwd), maxAttempts: 2 });
    expect(fail.attempts).toBe(2);
    expect(fail.log.startsWith("## Self-heal failure\n\n- attempts: 2\n- files: a.py\n- diagnostics:\n")).toBe(true);
    expect(readFileSync(join(cwd, "BUGS.md"), "utf-8")).toContain(fail.log);
  });
});
