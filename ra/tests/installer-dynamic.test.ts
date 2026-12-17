// P10.6(c) residual — DYNAMIC installer acceptance matrix.
//
// Executes the real install-ra.sh (which delegates to the real
// ./install copied into the fixture tree) only inside a disposable
// temp HOME against a local file:// fake remote. Hermetic: no
// network (curl is stubbed to fail loudly), bun/git already on PATH
// so no bootstrap runs, real HOME / real rc files / real ~/.local
// are never touched. Each case asserts exit code + resulting tree
// state + named output.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const INSTALL_RA = join(ROOT, "install-ra.sh");
const RUN_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 120_000;

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

interface Fixture {
  root: string;
  src: string;
  home: string;
  dest: string;
  bin: string;
  stubBin: string;
  cleanup: () => void;
}

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    timeout: RUN_TIMEOUT_MS,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "installer-test",
      GIT_AUTHOR_EMAIL: "installer-test@example.invalid",
      GIT_COMMITTER_NAME: "installer-test",
      GIT_COMMITTER_EMAIL: "installer-test@example.invalid",
    },
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  }
  return (r.stdout ?? "").trim();
}

function makeFixture(opts: { destName?: string; binName?: string } = {}): Fixture {
  const root = mkdtempSync(join(tmpdir(), "ra-installer-"));
  const src = join(root, "src");
  const home = join(root, "home");
  const dest = join(home, opts.destName ?? "RA");
  const bin = join(root, opts.binName ?? "custom-bin");
  const stubBin = join(root, "stubbin");
  mkdirSync(join(src, "anubis", "bin"), { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(stubBin, { recursive: true });

  // Fixture tree: the REAL ./install (delegation target) + minimal
  // entry points it links and verifies. anubis/.env is gitignored in
  // the real repo; mirror that so a clean install stays clean.
  copyFileSync(join(ROOT, "install"), join(src, "install"));
  chmodSync(join(src, "install"), 0o755);
  writeFileSync(join(src, "anubis", "bin", "ra"), '#!/bin/sh\necho "ra-fixture 0.0.0"\n');
  writeFileSync(join(src, "anubis", "bin", "anubis"), '#!/bin/sh\necho "anubis-fixture 0.0.0"\n');
  // P12.4: feverbug launcher mirrors the real repo tree.
  writeFileSync(join(src, "anubis", "bin", "feverbug"), '#!/bin/sh\necho "ra-fixture 0.0.0"\n');
  chmodSync(join(src, "anubis", "bin", "ra"), 0o755);
  chmodSync(join(src, "anubis", "bin", "anubis"), 0o755);
  chmodSync(join(src, "anubis", "bin", "feverbug"), 0o755);
  writeFileSync(join(src, "anubis", ".env.example"), "# fixture example\n");
  writeFileSync(join(src, "anubis", "ra.json"), "{}\n");
  writeFileSync(join(src, ".gitignore"), ".env\n");
  writeFileSync(join(src, "marker.txt"), "v1\n");
  git(src, ["init", "-q", "-b", "main"]);
  git(src, ["add", "-A"]);
  git(src, ["commit", "-qm", "v1"]);

  // Any curl invocation is a hermeticity failure (network/bootstrap).
  writeFileSync(
    join(stubBin, "curl"),
    '#!/bin/sh\necho "CURL-STUB-INVOKED" >&2\nexit 99\n',
  );
  chmodSync(join(stubBin, "curl"), 0o755);

  return {
    root,
    src,
    home,
    dest,
    bin,
    stubBin,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

interface RunResult {
  code: number;
  out: string;
}

function runInstaller(
  fx: Fixture,
  extraEnv: Record<string, string | undefined> = {},
): RunResult {
  const env: Record<string, string> = {
    // stubBin first (curl trap); bun via the running binary's dir,
    // git/coreutils from the system dirs. Nothing else inherited —
    // in particular no RA_* or endpoint vars leak in.
    PATH: [fx.stubBin, dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
    HOME: fx.home,
    SHELL: "/bin/bash",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "installer-test",
    GIT_AUTHOR_EMAIL: "installer-test@example.invalid",
    GIT_COMMITTER_NAME: "installer-test",
    GIT_COMMITTER_EMAIL: "installer-test@example.invalid",
    RA_REPO_URL: `file://${fx.src}`,
    RA_INSTALL_ROOT: fx.dest,
    RA_INSTALL_DIR: fx.bin,
  };
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const r = spawnSync("bash", [INSTALL_RA], {
    encoding: "utf-8",
    timeout: RUN_TIMEOUT_MS,
    env,
    cwd: fx.root,
  });
  const out = stripAnsi(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
  expect(out).not.toContain("CURL-STUB-INVOKED");
  return { code: r.status ?? -1, out };
}

const rcLine = (bin: string) => `export PATH="${bin}:$PATH"`;
const countOccurrences = (haystack: string, needle: string) =>
  haystack.split(needle).length - 1;
const readIf = (p: string) => (existsSync(p) ? readFileSync(p, "utf-8") : "");
const headOf = (dir: string) => git(dir, ["rev-parse", "HEAD"]);

describe("installer dynamic matrix (disposable HOME + local fake remote)", () => {
  test("1. clean install into empty HOME: clone, entry files, rc line = real custom RA_INSTALL_DIR", () => {
    const fx = makeFixture();
    try {
      const r = runInstaller(fx);
      expect(r.code).toBe(0);
      expect(r.out).toContain("done.");
      expect(readFileSync(join(fx.dest, "marker.txt"), "utf-8")).toBe("v1\n");
      expect(existsSync(join(fx.dest, "install"))).toBe(true);
      expect(headOf(fx.dest)).toBe(headOf(fx.src));
      // ./install really ran: links created, .env seeded, global dirs.
      expect(existsSync(join(fx.bin, "ra"))).toBe(true);
      expect(existsSync(join(fx.bin, "anubis"))).toBe(true);
      expect(existsSync(join(fx.dest, "anubis", ".env"))).toBe(true);
      expect(existsSync(join(fx.home, ".ra", "sessions"))).toBe(true);
      const ver = spawnSync(join(fx.bin, "ra"), ["--version"], { encoding: "utf-8" });
      expect(ver.status).toBe(0);
      expect(ver.stdout).toContain("ra-fixture 0.0.0");
      // Empty HOME (no rc files at all): installer must still persist
      // PATH for the user's shell, with the REAL custom bin dir —
      // never a hardcoded ~/.local/bin.
      const bashrc = readIf(join(fx.home, ".bashrc"));
      expect(countOccurrences(bashrc, rcLine(fx.bin))).toBe(1);
      expect(bashrc).not.toContain(".local/bin");
      // Bun lives outside ~/.bun here: no bogus BUN_INSTALL rc line.
      expect(bashrc).not.toContain("BUN_INSTALL");
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("1b. default bin dir: ~/.local/bin under the disposable HOME, rc line matches", () => {
    const fx = makeFixture();
    try {
      const r = runInstaller(fx, { RA_INSTALL_DIR: undefined });
      expect(r.code).toBe(0);
      const defaultBin = join(fx.home, ".local", "bin");
      expect(existsSync(join(defaultBin, "ra"))).toBe(true);
      expect(countOccurrences(readIf(join(fx.home, ".bashrc")), rcLine(defaultBin))).toBe(1);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("2. idempotency: second run succeeds, HEAD/tree unchanged, rc line not duplicated", () => {
    const fx = makeFixture();
    try {
      expect(runInstaller(fx).code).toBe(0);
      const head1 = headOf(fx.dest);
      // Second run even with the bin dir already on PATH must not
      // duplicate (or drop) the persisted rc line.
      const r2 = runInstaller(fx, {
        PATH: [fx.bin, fx.stubBin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
      });
      expect(r2.code).toBe(0);
      expect(headOf(fx.dest)).toBe(head1);
      expect(readFileSync(join(fx.dest, "marker.txt"), "utf-8")).toBe("v1\n");
      expect(countOccurrences(readIf(join(fx.home, ".bashrc")), rcLine(fx.bin))).toBe(1);
      // A third plain run is equally stable.
      expect(runInstaller(fx).code).toBe(0);
      expect(countOccurrences(readIf(join(fx.home, ".bashrc")), rcLine(fx.bin))).toBe(1);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("2b. bin already on PATH on FIRST install still persists the rc line", () => {
    const fx = makeFixture();
    try {
      const r = runInstaller(fx, {
        PATH: [fx.bin, fx.stubBin, dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
      });
      expect(r.code).toBe(0);
      expect(countOccurrences(readIf(join(fx.home, ".bashrc")), rcLine(fx.bin))).toBe(1);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("3. clean update fast-forwards to the advanced fake remote", () => {
    const fx = makeFixture();
    try {
      expect(runInstaller(fx).code).toBe(0);
      writeFileSync(join(fx.src, "marker.txt"), "v2\n");
      git(fx.src, ["commit", "-qam", "v2"]);
      const r = runInstaller(fx);
      expect(r.code).toBe(0);
      expect(r.out).toContain("updating existing clone");
      expect(readFileSync(join(fx.dest, "marker.txt"), "utf-8")).toBe("v2\n");
      expect(headOf(fx.dest)).toBe(headOf(fx.src));
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("4. dirty tree update refuses by name; modification and HEAD intact", () => {
    const fx = makeFixture();
    try {
      expect(runInstaller(fx).code).toBe(0);
      const head1 = headOf(fx.dest);
      writeFileSync(join(fx.dest, "marker.txt"), "local-edit\n");
      writeFileSync(join(fx.src, "marker.txt"), "v2\n");
      git(fx.src, ["commit", "-qam", "v2"]);
      const r = runInstaller(fx);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("install-ra:");
      expect(r.out).toContain("uncommitted changes");
      expect(r.out).toContain("RA_INSTALL_FORCE=1");
      expect(readFileSync(join(fx.dest, "marker.txt"), "utf-8")).toBe("local-edit\n");
      expect(headOf(fx.dest)).toBe(head1);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("5. local commits ahead refuse by name; local commit intact", () => {
    const fx = makeFixture();
    try {
      expect(runInstaller(fx).code).toBe(0);
      writeFileSync(join(fx.dest, "mine.txt"), "mine\n");
      git(fx.dest, ["add", "mine.txt"]);
      git(fx.dest, ["commit", "-qm", "mine"]);
      const head1 = headOf(fx.dest);
      const r = runInstaller(fx);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("install-ra:");
      expect(r.out).toContain("local commit(s) not on the fetched ref");
      expect(headOf(fx.dest)).toBe(head1);
      expect(readFileSync(join(fx.dest, "mine.txt"), "utf-8")).toBe("mine\n");
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("6. RA_INSTALL_FORCE=1 overrides dirty and ahead; other values do not; untracked files survive", () => {
    const fx = makeFixture();
    try {
      expect(runInstaller(fx).code).toBe(0);
      // Dirty + force.
      writeFileSync(join(fx.dest, "marker.txt"), "local-edit\n");
      writeFileSync(join(fx.dest, "untracked.txt"), "keep-me\n");
      // Only the exact value 1 forces.
      const refused = runInstaller(fx, { RA_INSTALL_FORCE: "yes" });
      expect(refused.code).not.toBe(0);
      expect(readFileSync(join(fx.dest, "marker.txt"), "utf-8")).toBe("local-edit\n");
      const forced = runInstaller(fx, { RA_INSTALL_FORCE: "1" });
      expect(forced.code).toBe(0);
      expect(readFileSync(join(fx.dest, "marker.txt"), "utf-8")).toBe("v1\n");
      // Pinned gap: force discards tracked changes / local commits,
      // untracked files are kept (reset --hard semantics).
      expect(readFileSync(join(fx.dest, "untracked.txt"), "utf-8")).toBe("keep-me\n");
      rmSync(join(fx.dest, "untracked.txt"));
      // Ahead + force.
      writeFileSync(join(fx.dest, "mine.txt"), "mine\n");
      git(fx.dest, ["add", "mine.txt"]);
      git(fx.dest, ["commit", "-qm", "mine"]);
      const forced2 = runInstaller(fx, { RA_INSTALL_FORCE: "1" });
      expect(forced2.code).toBe(0);
      expect(headOf(fx.dest)).toBe(headOf(fx.src));
      expect(existsSync(join(fx.dest, "mine.txt"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7a. spaces in RA_INSTALL_ROOT and RA_INSTALL_DIR work end to end", () => {
    const fx = makeFixture({ destName: "RA with spaces", binName: "custom bin" });
    try {
      const r = runInstaller(fx);
      expect(r.code).toBe(0);
      expect(existsSync(join(fx.bin, "ra"))).toBe(true);
      expect(countOccurrences(readIf(join(fx.home, ".bashrc")), rcLine(fx.bin))).toBe(1);
      // Update path with spaces too.
      expect(runInstaller(fx).code).toBe(0);
      expect(countOccurrences(readIf(join(fx.home, ".bashrc")), rcLine(fx.bin))).toBe(1);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7b. pre-existing non-git non-empty install dir refuses by name, contents intact, no rc line", () => {
    const fx = makeFixture();
    try {
      mkdirSync(fx.dest, { recursive: true });
      writeFileSync(join(fx.dest, "keep.txt"), "keep\n");
      const r = runInstaller(fx);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("install-ra:");
      expect(r.out).toContain("not a git clone");
      expect(readFileSync(join(fx.dest, "keep.txt"), "utf-8")).toBe("keep\n");
      expect(readIf(join(fx.home, ".bashrc"))).not.toContain(rcLine(fx.bin));
      expect(existsSync(join(fx.bin, "ra"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7c. missing fake remote fails by name; no rc line, no partial install claiming success", () => {
    const fx = makeFixture();
    try {
      const r = runInstaller(fx, { RA_REPO_URL: `file://${join(fx.root, "no-such-repo")}` });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("install-ra:");
      expect(r.out).toContain("clone failed");
      expect(r.out).not.toContain("done.");
      expect(readIf(join(fx.home, ".bashrc"))).not.toContain(rcLine(fx.bin));
      expect(existsSync(join(fx.bin, "ra"))).toBe(false);
      expect(existsSync(join(fx.dest, ".git"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7d. install root is a regular file: refuses by name, file intact", () => {
    const fx = makeFixture();
    try {
      writeFileSync(fx.dest, "i am a file\n");
      const r = runInstaller(fx);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("install-ra:");
      expect(readFileSync(fx.dest, "utf-8")).toBe("i am a file\n");
      expect(lstatSync(fx.dest).isFile()).toBe(true);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7e. relative RA_INSTALL_ROOT / RA_INSTALL_DIR refuse by name", () => {
    const fx = makeFixture();
    try {
      const r1 = runInstaller(fx, { RA_INSTALL_ROOT: "relative/RA" });
      expect(r1.code).not.toBe(0);
      expect(r1.out).toContain("RA_INSTALL_ROOT must be an absolute path");
      const r2 = runInstaller(fx, { RA_INSTALL_DIR: "relative/bin" });
      expect(r2.code).not.toBe(0);
      expect(r2.out).toContain("RA_INSTALL_DIR must be an absolute path");
      expect(existsSync(join(fx.dest, ".git"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7f. unknown RA_REPO_REF on fresh install fails by name, no rc line / no done", () => {
    const fx = makeFixture();
    try {
      const r = runInstaller(fx, { RA_REPO_REF: "no-such-ref" });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("install-ra:");
      expect(r.out).toContain("no-such-ref");
      expect(r.out).not.toContain("done.");
      expect(readIf(join(fx.home, ".bashrc"))).not.toContain(rcLine(fx.bin));
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7g. update with RA_REPO_URL pointing elsewhere refuses by name, HEAD intact", () => {
    const fx = makeFixture();
    try {
      expect(runInstaller(fx).code).toBe(0);
      const head1 = headOf(fx.dest);
      const r = runInstaller(fx, { RA_REPO_URL: `file://${join(fx.root, "other-repo")}` });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("install-ra:");
      expect(r.out).toContain("RA_REPO_URL");
      expect(headOf(fx.dest)).toBe(head1);
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);

  test("7h. existing empty install dir installs cleanly; seeded .bashrc+.zshrc both get the line once", () => {
    const fx = makeFixture();
    try {
      mkdirSync(fx.dest, { recursive: true });
      writeFileSync(join(fx.home, ".bashrc"), "# bash\n");
      writeFileSync(join(fx.home, ".zshrc"), "# zsh\n");
      expect(runInstaller(fx).code).toBe(0);
      expect(runInstaller(fx).code).toBe(0);
      expect(countOccurrences(readIf(join(fx.home, ".bashrc")), rcLine(fx.bin))).toBe(1);
      expect(countOccurrences(readIf(join(fx.home, ".zshrc")), rcLine(fx.bin))).toBe(1);
      expect(readIf(join(fx.home, ".bashrc"))).toContain("# bash");
    } finally {
      fx.cleanup();
    }
  }, TEST_TIMEOUT_MS);
});
