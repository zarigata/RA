// tests/command-truncation-honesty.test.ts — W1-m residual
// (2026-12-20): runCommand tail-slices each stream at
// COMMAND_OUTPUT_TAIL_MAX and (since the rg grep slice) flags it,
// but BASH, BASH_BG/poll, TEST and `ra sandbox exec` presented the
// tail as the whole output — dropped head (early errors, first
// lines) never named. Bg storage (64k) and poll display (4k) and
// TEST's last-15-lines summary sliced silently too. Now every
// surface names its truncation. Offline, no model calls.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetBgJobs, toolBash, toolBashBackground, toolBashPoll, toolTest } from "../src/tools/index.ts";
import { commandTruncationNotes, COMMAND_OUTPUT_TAIL_MAX } from "../src/sandbox.ts";
import { sandboxCommand } from "../src/commands/sandbox.ts";

const tmpDirs: string[] = [];
afterEach(() => { resetBgJobs(); while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-trunc-"));
  tmpDirs.push(d);
  return d;
}
// > COMMAND_OUTPUT_TAIL_MAX chars of 'a' between markers, bash builtins only.
// Markers split so the echoed command line never contains them whole.
const HUGE = `printf 'HEAD''MARKER'; x=$(printf 'a%.0s' {1..1000}); for i in {1..160}; do printf %s "$x"; done; printf 'TAIL''MARKER'`;

describe("command truncation honesty", () => {
  test("helper: notes only for truncated streams, cap named", () => {
    expect(commandTruncationNotes({ stdoutTruncated: false, stderrTruncated: false })).toEqual([]);
    const both = commandTruncationNotes({ stdoutTruncated: true, stderrTruncated: true });
    expect(both.length).toBe(2);
    expect(both[0]).toContain("stdout truncated");
    expect(both[0]).toContain(String(COMMAND_OUTPUT_TAIL_MAX));
    expect(both[1]).toContain("stderr truncated");
  });

  test("BASH: huge stdout names dropped head; small output stays clean", async () => {
    const d = tmp();
    const out = await toolBash({ cwd: d }, HUGE);
    expect(out).toContain("TAILMARKER");
    expect(out).not.toContain("HEADMARKER");
    expect(out).toContain("[stdout truncated:");
    expect(out).toContain("earliest output dropped");
    const small = await toolBash({ cwd: d }, "echo hello-trunc");
    expect(small).toContain("hello-trunc");
    expect(small).not.toContain("truncated");
  }, 30000);

  test("BASH: huge stderr named separately", async () => {
    const d = tmp();
    const out = await toolBash({ cwd: d }, `{ ${HUGE}; } 1>&2`);
    expect(out).toContain("[stderr truncated:");
    expect(out).not.toContain("[stdout truncated:");
  }, 30000);

  test("BASH_BG poll: capture + storage + display truncation all named", async () => {
    const d = tmp();
    const started = await toolBashBackground({ cwd: d }, HUGE);
    const id = started.match(/bg-\d+/)![0];
    let out = "";
    for (let i = 0; i < 100; i++) {
      out = toolBashPoll(id);
      if (out.includes("finished")) break;
      await Bun.sleep(100);
    }
    expect(out).toContain("finished");
    expect(out).toContain("TAILMARKER");
    expect(out).toContain("[stdout truncated:");
    expect(out).toContain("[background output truncated:");
    expect(out).toContain("[poll truncated: showing last 4000 of");
    // Second poll still names it (notes are stored, not one-shot).
    expect(toolBashPoll(id)).toContain("[stdout truncated:");
  }, 30000);

  test("BASH_BG poll: small job output has no truncation notes", async () => {
    const d = tmp();
    const started = await toolBashBackground({ cwd: d }, "echo bg-small");
    const id = started.match(/bg-\d+/)![0];
    let out = "";
    for (let i = 0; i < 100; i++) {
      out = toolBashPoll(id);
      if (out.includes("finished")) break;
      await Bun.sleep(50);
    }
    expect(out).toContain("bg-small");
    expect(out).not.toContain("truncated");
  }, 30000);

  test("TEST: last-15-lines summary names hidden lines; short run clean", async () => {
    const d = tmp();
    writeFileSync(join(d, "noisy.ts"), `for (let i = 0; i < 100; i++) console.log("line-" + i);\nconsole.log("5 pass");\nconsole.log("0 fail");\n`);
    writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "bun run noisy.ts" } }));
    const out = await toolTest({ cwd: d });
    expect(out).toContain("5 pass");
    expect(out).toContain("[test output truncated: showing last 15 of");
    expect(out).not.toContain("line-0\n");
    writeFileSync(join(d, "noisy.ts"), `console.log("1 pass");\n`);
    const short = await toolTest({ cwd: d });
    expect(short).toContain("1 pass");
    expect(short).not.toContain("truncated");
  }, 30000);

  test("sandbox exec CLI text names truncation; data flags agree", async () => {
    const d = tmp();
    writeFileSync(join(d, "huge.sh"), HUGE + "\n");
    const res = await sandboxCommand(["exec", "--mode", "off", "--", "/bin/bash", "huge.sh"], d, {} as never);
    expect(res.text).toContain("TAILMARKER");
    expect(res.text).toContain("[stdout truncated:");
    expect((res.data as { stdoutTruncated: boolean }).stdoutTruncated).toBe(true);
    const small = await sandboxCommand(["exec", "--mode", "off", "--", "/bin/bash", "-c", "echo cli-small"], d, {} as never);
    expect(small.text).toContain("cli-small");
    expect(small.text).not.toContain("truncated");
  }, 30000);
});
