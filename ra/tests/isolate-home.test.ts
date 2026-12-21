// Pins for the HOME-isolating test preload (issue #24): the offline suites
// used to write sessions, checkpoints and last-run.json into the real ~/.ra.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..", "..");

describe("isolated HOME preload", () => {
  test("os.homedir() and process.env.HOME point at one temp dir", () => {
    expect(homedir()).toBe(process.env.HOME);
    expect(relative(tmpdir(), homedir())).toMatch(/^ra-test-home-/);
    if (process.platform === "win32") expect(process.env.USERPROFILE).toBe(homedir());
  });

  test("a spawned child that spreads process.env inherits it", () => {
    const child = Bun.spawnSync(["bun", "-e", "process.stdout.write(require('node:os').homedir())"], {
      env: { ...process.env },
    });
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toBe(homedir());
  });

  test("a spawned child that omits env inherits it too (Bun.spawn copies the start-up environ)", () => {
    const cmd = ["bun", "-e", "process.stdout.write(require('node:os').homedir())"];
    for (const child of [Bun.spawnSync(cmd), Bun.spawnSync(cmd, {}), Bun.spawnSync({ cmd })]) {
      expect(child.exitCode).toBe(0);
      expect(child.stdout.toString()).toBe(homedir());
    }
  });

  test("git identity defaults exist for commits in throwaway repos", () => {
    for (const key of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) {
      expect(process.env[key]).toBeTruthy();
    }
  });

  test("both suite roots preload it", () => {
    for (const [dir, path] of [[".", "./ra/tests/helpers/isolate-home.ts"], ["anubis", "../ra/tests/helpers/isolate-home.ts"]]) {
      const text = readFileSync(join(root, dir, "bunfig.toml"), "utf8");
      expect(text).toContain(`preload = ["${path}"]`);
    }
  });
});
