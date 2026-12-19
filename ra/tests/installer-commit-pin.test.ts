// P10.6(c) residual — FeverBug one-liner commit pinning.
//
// RA_REPO_COMMIT pins the install to one exact commit: the installer
// fetches that commit, verifies HEAD == pin BEFORE running the
// repo's ./install, and prints the installed commit + the tree
// installer's sha256 for audit. Hostile pin values are refused by
// name before anything is cloned. Hermetic fixture: temp HOME,
// file:// fake remote with two commits, curl stubbed to fail.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync,
  readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

const ROOT = join(import.meta.dir, "..", "..");
const INSTALL_RA = join(ROOT, "install-ra.sh");
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8", timeout: 60_000,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "pin-test", GIT_AUTHOR_EMAIL: "pin@example.invalid",
      GIT_COMMITTER_NAME: "pin-test", GIT_COMMITTER_EMAIL: "pin@example.invalid",
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return (r.stdout ?? "").trim();
}

interface Fx { root: string; src: string; home: string; dest: string; bin: string; stubBin: string; v1: string; v2: string; cleanup: () => void }

function makeFixture(): Fx {
  const root = mkdtempSync(join(tmpdir(), "ra-pin-"));
  const src = join(root, "src"), home = join(root, "home");
  const dest = join(home, "RA"), bin = join(root, "bin"), stubBin = join(root, "stubbin");
  mkdirSync(join(src, "anubis", "bin"), { recursive: true });
  mkdirSync(home, { recursive: true }); mkdirSync(stubBin, { recursive: true });
  copyFileSync(join(ROOT, "install"), join(src, "install"));
  chmodSync(join(src, "install"), 0o755);
  copyFileSync(INSTALL_RA, join(src, "install-ra.sh"));
  for (const n of ["ra", "anubis", "feverbug"]) {
    writeFileSync(join(src, "anubis", "bin", n), '#!/bin/sh\necho "ra-fixture 0.0.0"\n');
    chmodSync(join(src, "anubis", "bin", n), 0o755);
  }
  writeFileSync(join(src, "anubis", ".env.example"), "# fixture\n");
  writeFileSync(join(src, "anubis", "ra.json"), "{}\n");
  writeFileSync(join(src, ".gitignore"), ".env\n");
  writeFileSync(join(src, "marker.txt"), "v1\n");
  git(src, ["init", "-q", "-b", "main"]);
  git(src, ["add", "-A"]); git(src, ["commit", "-qm", "v1"]);
  const v1 = git(src, ["rev-parse", "HEAD"]);
  writeFileSync(join(src, "marker.txt"), "v2\n");
  git(src, ["add", "-A"]); git(src, ["commit", "-qm", "v2"]);
  const v2 = git(src, ["rev-parse", "HEAD"]);
  writeFileSync(join(stubBin, "curl"), '#!/bin/sh\necho CURL-STUB-INVOKED >&2\nexit 99\n');
  chmodSync(join(stubBin, "curl"), 0o755);
  return { root, src, home, dest, bin, stubBin, v1, v2, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function run(fx: Fx, extra: Record<string, string> = {}): { code: number; out: string } {
  const r = spawnSync("bash", [INSTALL_RA], {
    encoding: "utf-8", timeout: 60_000,
    env: {
      PATH: `${fx.stubBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: fx.home, SHELL: "/bin/bash",
      RA_REPO_URL: `file://${fx.src}`,
      RA_INSTALL_ROOT: fx.dest, RA_INSTALL_DIR: fx.bin,
      ...extra,
    },
  });
  return { code: r.status ?? -1, out: stripAnsi(`${r.stdout ?? ""}\n${r.stderr ?? ""}`) };
}

describe("installer RA_REPO_COMMIT pin", () => {
  test("fresh install pinned to older commit lands exactly there", () => {
    const fx = makeFixture();
    try {
      const r = run(fx, { RA_REPO_COMMIT: fx.v1 });
      expect(r.code).toBe(0);
      expect(git(fx.dest, ["rev-parse", "HEAD"])).toBe(fx.v1);
      expect(readFileSync(join(fx.dest, "marker.txt"), "utf-8")).toBe("v1\n");
      expect(r.out).toContain(`installed commit: ${fx.v1}`);
      const sum = createHash("sha256").update(readFileSync(join(fx.dest, "install-ra.sh"))).digest("hex");
      expect(r.out).toContain(`install-ra.sh sha256: ${sum}`);
      expect(r.out).not.toContain("CURL-STUB-INVOKED");
    } finally { fx.cleanup(); }
  }, 120_000);

  test("update of existing clone honours pin (moves back to v1)", () => {
    const fx = makeFixture();
    try {
      expect(run(fx).code).toBe(0);
      expect(git(fx.dest, ["rev-parse", "HEAD"])).toBe(fx.v2);
      const r = run(fx, { RA_REPO_COMMIT: fx.v1.toUpperCase() });
      expect(r.code).toBe(0);
      expect(git(fx.dest, ["rev-parse", "HEAD"])).toBe(fx.v1);
    } finally { fx.cleanup(); }
  }, 120_000);

  test("unknown commit refuses before ./install, named", () => {
    const fx = makeFixture();
    try {
      const r = run(fx, { RA_REPO_COMMIT: "0".repeat(40) });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("RA_REPO_COMMIT");
      expect(existsSync(join(fx.bin, "ra"))).toBe(false);
    } finally { fx.cleanup(); }
  }, 120_000);

  test("hostile pin values refused by name, nothing cloned", () => {
    for (const bad of ["main", "abc123", `${"a".repeat(39)}g`, `../${"a".repeat(37)}`, "a".repeat(41), ""]) {
      const fx = makeFixture();
      try {
        const r = run(fx, { RA_REPO_COMMIT: bad });
        if (bad === "") { // empty = unset, plain install still works
          expect(r.code).toBe(0);
        } else {
          expect(r.code).not.toBe(0);
          expect(r.out).toContain("RA_REPO_COMMIT must be a full 40-character commit hash");
          expect(existsSync(fx.dest)).toBe(false);
        }
      } finally { fx.cleanup(); }
    }
  }, 120_000);

  test("pin + conflicting RA_REPO_REF: pin wins or refuses, never silent mismatch", () => {
    const fx = makeFixture();
    try {
      const r = run(fx, { RA_REPO_COMMIT: fx.v1, RA_REPO_REF: "main" });
      expect(r.code).toBe(0);
      expect(git(fx.dest, ["rev-parse", "HEAD"])).toBe(fx.v1);
    } finally { fx.cleanup(); }
  }, 120_000);

  test("README documents pinned form; installer header names the pin", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf-8");
    expect(readme).toContain("RA_REPO_COMMIT");
    expect(readme).toMatch(/raw\.githubusercontent\.com\/zarigata\/RA\/<commit>\/install-ra\.sh/);
    expect(readFileSync(INSTALL_RA, "utf-8")).toContain("RA_REPO_COMMIT");
  });
});
