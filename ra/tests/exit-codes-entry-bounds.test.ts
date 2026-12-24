// W1-m exit-codes.ts direct entry bounds (2026-12-24 loop 2146Z).
// Pre-fix probe at 3cedb7e: classifyError ran a foreign toString,
// raw-threw on a null-prototype value and on throwing
// message/code getters and proxy traps, hintForError ran foreign
// code twice, and UsageError coerced a foreign message object.
// Recorded/mocked only, no live model.
import { describe, expect, test } from "bun:test";
import {
  ERROR_MESSAGE_SCAN_CHARS,
  EXIT,
  UsageError,
  BudgetError,
  classifyError,
  hintForError,
  isClassifiedError,
} from "../src/exit-codes.ts";

describe("exit-codes entry bounds", () => {
  test("junk thrown values are runtime, never coerced, foreign code never runs", () => {
    let ran = 0;
    const foreign = { toString() { ran++; return "Usage: x"; } };
    for (const junk of [null, undefined, 42, true, 10n, Symbol("Usage: x"), foreign, Object.create(null), [], {}]) {
      expect(classifyError(junk)).toBe(EXIT.RUNTIME);
      expect(isClassifiedError(junk)).toBe(false);
    }
    expect(hintForError(foreign)).toContain("Next:");
    expect(ran).toBe(0);
    // Legacy thrown-string classification is preserved.
    expect(classifyError("Usage: hi")).toBe(EXIT.USAGE);
    expect(classifyError(new Error("Usage: hi"))).toBe(EXIT.USAGE);
  });

  test("throwing getters/proxy traps lose only that field, never raw-throw", () => {
    const usage = new UsageError("x");
    Object.defineProperty(usage, "message", { get() { throw new Error("boom"); } });
    expect(classifyError(usage)).toBe(EXIT.USAGE); // name still read
    const codeEvil: Record<string, unknown> = {};
    Object.defineProperty(codeEvil, "code", { get() { throw new Error("boom"); } });
    expect(classifyError(codeEvil)).toBe(EXIT.RUNTIME);
    expect(classifyError({ code: "RA_CONFIG_ERROR" })).toBe(EXIT.CONFIG);
    const proxy = new Proxy(new Error("Usage: y"), {
      get(t, p) { if (p === "message") throw new Error("boom"); return Reflect.get(t, p); },
    });
    expect(classifyError(proxy)).toBe(EXIT.RUNTIME);
    const protoProxy = new Proxy({}, { getPrototypeOf() { throw new Error("boom"); } });
    expect(classifyError(protoProxy)).toBe(EXIT.RUNTIME);
    expect(hintForError(usage)).toContain("ra help");
  });

  test("message scan capped at head; normal classification unchanged", () => {
    const head = new Error("Usage: x " + "a".repeat(ERROR_MESSAGE_SCAN_CHARS * 2));
    expect(classifyError(head)).toBe(EXIT.USAGE);
    // Keyword past the scan head is not seen (PROVISIONAL bound).
    const tail = new Error("a".repeat(ERROR_MESSAGE_SCAN_CHARS + 10) + " unknown option");
    expect(classifyError(tail)).toBe(EXIT.RUNTIME);
    expect(classifyError(new Error("provider returned 401 unauthorized"))).toBe(EXIT.PROVIDER);
    expect(hintForError(new Error("boom. Next: do it"))).toBe("");
  });

  test("typed error constructors never coerce junk and cap retained message", () => {
    let ran = 0;
    const foreign = { toString() { ran++; return "hi"; } };
    expect(new UsageError(foreign as never).message).toBe("");
    expect(new BudgetError(null as never).message).toBe("");
    expect(ran).toBe(0);
    const huge = new UsageError("u".repeat(ERROR_MESSAGE_SCAN_CHARS * 3));
    expect(huge.message.length).toBeLessThan(ERROR_MESSAGE_SCAN_CHARS + 40);
    expect(huge.message).toContain("[truncated:");
    expect(new UsageError("exact").message).toBe("exact");
    expect(classifyError(huge)).toBe(EXIT.USAGE);
  });
});
