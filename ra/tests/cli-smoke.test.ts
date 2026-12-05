// cli-smoke (live-readiness 2026-12-05): the director-facing CLI
// surface script runs end-to-end and every check passes. The script
// is the gate; this test pins that it stays green (it already caught
// workflow discovery missing the shipped set from ra/).

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "..", "scripts", "cli-smoke.sh");

describe("scripts/cli-smoke.sh", () => {
  test("full CLI surface passes (exit codes + key output)", () => {
    const env = { ...process.env };
    delete env.FEVERDREAM_TOKEN; // probe check asserts the no-token state
    const r = spawnSync("bash", [SCRIPT], { encoding: "utf-8", env, timeout: 280_000 });
    expect(r.stdout).toContain("cli-smoke:");
    expect(r.stdout).toContain("0 failed");
    expect(r.status).toBe(0);
  }, 300_000);
});
