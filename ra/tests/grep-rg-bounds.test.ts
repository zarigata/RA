// tests/grep-rg-bounds.test.ts — W1-m residual (2026-12-20):
// the rg grep path never searched the tree — no path argument +
// piped stdin made rg search the empty pipe, exit 1 trusted as
// "(no matches)", fallback never ran. It also had none of the
// fallback's bounds: no 50-hit cap, runCommand's 100k tail-slice
// dropped head hits silently, timeout silently switched engines,
// empty patterns / absolute/`..` globs not refused. Now rg gets
// an explicit "." path, both paths share cap + refusals, partial
// results name why. Cap/refusal assertions hold on either engine
// (rg present or fallback), so the file is portable. Offline.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatRgGrepResult, toolGrep, TOOL_GREP_HIT_MAX } from "../src/tools/index.ts";
import { runCommand, COMMAND_OUTPUT_TAIL_MAX } from "../src/sandbox.ts";

const tmpDirs: string[] = [];
afterEach(() => { while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-grep-rg-"));
  tmpDirs.push(d);
  return d;
}
function seedHits(d: string, n: number): void {
  for (let i = 0; i < n; i++) writeFileSync(join(d, `hit${String(i).padStart(3, "0")}.txt`), "needle\n");
}

describe("rg grep bounds", () => {
  test("more than the hit cap is capped and named, either engine", async () => {
    const d = tmp(); seedHits(d, TOOL_GREP_HIT_MAX + 10);
    const out = await toolGrep({ cwd: d }, "needle");
    const lines = out.split("\n");
    expect(lines.length).toBe(TOOL_GREP_HIT_MAX + 1);
    expect(lines[lines.length - 1]).toContain(`more than ${TOOL_GREP_HIT_MAX} hits`);
    expect(lines[lines.length - 1]).toContain("results partial");
  }, 20000);

  test("exact cap fit and no-matches stay silent/clean", async () => {
    const d = tmp(); seedHits(d, TOOL_GREP_HIT_MAX);
    const out = await toolGrep({ cwd: d }, "needle");
    expect(out.split("\n").length).toBe(TOOL_GREP_HIT_MAX);
    expect(out).not.toContain("truncated");
    expect(await toolGrep({ cwd: d }, "absent-token-zzz")).toBe("(no matches)");
  }, 20000);

  test("empty pattern and escaping globs refused by name before either engine", async () => {
    const d = tmp(); seedHits(d, 3);
    expect(await toolGrep({ cwd: d }, "")).toBe("Error: grep pattern is empty");
    expect(await toolGrep({ cwd: d }, "needle", "/etc/**/*.txt")).toContain("must be relative");
    expect(await toolGrep({ cwd: d }, "needle", "../**/*.txt")).toContain("must be relative");
    expect(await toolGrep({ cwd: d }, "needle", "  ")).toContain("empty");
  }, 20000);

  test("formatter: tail-slice fragment dropped + named, timeout partial named", () => {
    // First line is a mid-path fragment of the dropped head.
    const sliced = formatRgGrepResult("g/hit000.txt\nhit001.txt\nhit002.txt\n", { stdoutTruncated: true });
    expect(sliced.split("\n")[0]).toBe("hit001.txt");
    expect(sliced).toContain("earliest hits dropped");
    expect(sliced).toContain("results partial");
    // Truncated with only the fragment left: no fake hit presented.
    const onlyFragment = formatRgGrepResult("g/hit000.txt\n", { stdoutTruncated: true });
    expect(onlyFragment).not.toContain("hit000");
    expect(onlyFragment).toContain("results partial");
    // Timeout: partial hits named; zero hits never plain "(no matches)".
    expect(formatRgGrepResult("a.txt\n", { timedOut: true })).toContain("rg timed out after 10s");
    expect(formatRgGrepResult("", { timedOut: true })).toBe("(no matches before rg timed out after 10s — results partial)");
    // Clean small result; "./" prefix from the explicit "." path
    // stripped for fallback parity.
    expect(formatRgGrepResult("./a.txt\n./sub/b.txt\n")).toBe("a.txt\nsub/b.txt");
    expect(formatRgGrepResult("a.txt\nb.txt\n")).toBe("a.txt\nb.txt");
    expect(formatRgGrepResult("")).toBe("(no matches)");
    // Over-cap formatter input caps + names even without slice flag.
    const many = Array.from({ length: TOOL_GREP_HIT_MAX + 5 }, (_, i) => `f${i}.txt`).join("\n");
    const capped = formatRgGrepResult(many);
    expect(capped.split("\n").length).toBe(TOOL_GREP_HIT_MAX + 1);
    expect(capped).toContain("results partial");
  });

  test("runCommand flags tail truncation instead of slicing silently", async () => {
    const d = tmp();
    const big = await runCommand({ cwd: d }, ["/bin/bash", "-c", `head -c ${COMMAND_OUTPUT_TAIL_MAX + 5000} /dev/zero | tr '\\0' 'x'`], { timeoutMs: 20000 });
    expect(big.stdout.length).toBe(COMMAND_OUTPUT_TAIL_MAX);
    expect(big.stdoutTruncated).toBe(true);
    expect(big.stderrTruncated).toBe(false);
    const small = await runCommand({ cwd: d }, ["/bin/bash", "-c", "printf hi"], { timeoutMs: 20000 });
    expect(small.stdout).toBe("hi");
    expect(small.stdoutTruncated).toBe(false);
  }, 30000);
});
