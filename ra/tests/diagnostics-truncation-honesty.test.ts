import { describe, expect, test } from "bun:test";
import {
  DIAGNOSTICS_MAX,
  diagnosticsFromCommandResult,
  formatDiagnostics,
  parseDiagnostics,
} from "../src/diagnostics.ts";

const result = (over: Partial<Parameters<typeof diagnosticsFromCommandResult>[0]> = {}) => ({
  code: 1, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, timedOut: false, ...over,
});

describe("diagnostics truncation honesty (W1-m residual)", () => {
  test("parseDiagnostics caps count and names the omission", () => {
    const many = Array.from({ length: 5000 }, (_, i) => `a.ts(${i + 1},1): error TS1: e${i}`).join("\n");
    const diags = parseDiagnostics(many, "a.ts");
    expect(diags.length).toBe(DIAGNOSTICS_MAX + 1);
    expect(diags[0].message).toContain("e0");
    expect(diags.at(-1)!.message).toContain(`showing first ${DIAGNOSTICS_MAX} of 5000`);
    expect(formatDiagnostics(diags).length).toBeLessThan(20_000);
  });

  test("parseDiagnostics caps a huge single message by name", () => {
    const diags = parseDiagnostics(`a.ts(1,1): error TS1: ${"x".repeat(90_000)}`, "a.ts");
    expect(diags.length).toBe(1);
    expect(diags[0].message.length).toBeLessThan(700);
    expect(diags[0].message).toContain("message truncated");
    expect(diags[0].message).toContain("90005");
  });

  test("small parse is byte-clean (no markers)", () => {
    const diags = parseDiagnostics("a.ts(2,3): warning TS2: careful", "a.ts");
    expect(diags).toEqual([{ file: "a.ts", line: 2, severity: "warning", message: "TS2: careful" }]);
  });

  test("truncated capture names possibly-missing early diagnostics, markers first", () => {
    const diags = diagnosticsFromCommandResult(result({
      stderr: "a.ts(9,1): error TS9: late error", stderrTruncated: true,
    }), "a.ts");
    expect(diags[0].message).toContain("stderr");
    expect(diags[0].message).toContain("earliest output dropped");
    expect(diags[0].message).toContain("early diagnostics may be missing");
    expect(diags.some((d) => d.message.includes("late error"))).toBe(true);
  });

  test("stdout diagnostics are not hidden by non-empty stderr; duplicates collapse", () => {
    const line = "a.ts(4,1): error TS4: boom";
    const diags = diagnosticsFromCommandResult(result({
      stderr: `some linter banner\n${line}`, stdout: line,
    }), "a.ts");
    expect(diags.filter((d) => d.message.includes("boom")).length).toBe(1);
  });

  test("timeout is named, never presented as a clean/complete check", () => {
    const diags = diagnosticsFromCommandResult(result({ code: null, timedOut: true }), "a.ts");
    expect(diags.length).toBeGreaterThan(0);
    expect(diags[0].message).toContain("timed out");
    expect(diags[0].message).toContain("may be incomplete");
  });

  test("unparseable failure fallback is a bounded, named excerpt", () => {
    const diags = diagnosticsFromCommandResult(result({ stderr: "y".repeat(90_000) }), "a.ts");
    expect(diags.length).toBe(1);
    expect(diags[0].message.length).toBeLessThan(600);
    expect(diags[0].message).toContain("excerpt truncated");
    expect(diags[0].message).toContain("90000");
  });

  test("clean small result stays empty; formatDiagnostics caps arbitrary lists", () => {
    expect(diagnosticsFromCommandResult(result({ code: 0 }), "a.ts")).toEqual([]);
    const many = Array.from({ length: 500 }, (_, i) => ({ file: "a.ts", line: i + 1, severity: "error" as const, message: `e${i}` }));
    const text = formatDiagnostics(many);
    expect(text.split("\n").length).toBeLessThanOrEqual(DIAGNOSTICS_MAX + 2);
    expect(text).toContain("more diagnostics not shown");
  });
});
