// tests/feverbug-checklist.test.ts — P12.5 slice 18: doc test checklist (d)
// regression pins for surfaces the checklist exercised live on 2026-12-17
// that no earlier test covered: anubis launcher invocation modes (relative
// path spewed a `cd:` error to stderr before this slice), machine JSON
// shapes beyond status, legacy one-liner exit codes with no prior run, and
// upgrade-from-RA-state (seeded ~/.ra loads under the feverbug launcher,
// byte-unchanged, nothing removed). Compat law: launchers, RA_* env,
// ~/.ra, RA.md, JSON keys/shape, exit codes all preserved.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..", "..");
const posix = process.platform !== "win32";

function spawn(cmd: string, argv: string[], home: string, extra: Record<string, string> = {}) {
  const r = spawnSync(cmd, argv, {
    cwd: root, encoding: "utf-8", timeout: 60_000,
    env: { ...process.env, HOME: home, ...extra },
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function withHome<T>(fn: (home: string) => T): T {
  const home = mkdtempSync(join(tmpdir(), "feverbug-checklist-"));
  try { return fn(home); } finally { rmSync(home, { recursive: true, force: true }); }
}

describe.skipIf(!posix)("anubis launchers: every invocation mode is stderr-clean", () => {
  test("relative path ./anubis/bin/{anubis,feverbug,ra} --version", () => {
    withHome((home) => {
      const expected = spawn(join(root, "ra", "bin", "feverbug"), ["--version"], home);
      expect(expected.code).toBe(0);
      for (const name of ["anubis", "feverbug", "ra"]) {
        for (const rel of [`./anubis/bin/${name}`, `anubis/bin/${name}`]) {
          const r = spawn(rel, ["--version"], home);
          expect(r.code, `${rel} stderr: ${r.err}`).toBe(0);
          expect(r.err, `${rel} must not spew launcher errors`).toBe("");
          expect(r.out).toBe(expected.out);
        }
      }
    });
  });

  test("absolute + relative symlink and bare PATH name --version", () => {
    withHome((home) => {
      const expected = spawn(join(root, "ra", "bin", "feverbug"), ["--version"], home).out;
      const absLink = join(home, "feverbug-abs-link");
      symlinkSync(join(root, "anubis", "bin", "feverbug"), absLink);
      // The kernel resolves a relative link target against the link's physical
      // directory, so derive it from real paths on both ends. The macOS tmpdir
      // sits behind the /var -> /private/var symlink: a lexically relative
      // target is dangling there and execve fails with ENOENT before the
      // launcher even runs.
      const relLink = join(home, "feverbug-rel-link");
      symlinkSync(
        relative(realpathSync(home), realpathSync(join(root, "anubis", "bin", "feverbug"))),
        relLink,
      );
      // The same link through a deeper symlinked alias of its directory: the
      // launcher must resolve `..` physically (like the kernel), not against
      // the lexical spelling of $0.
      mkdirSync(join(home, "a", "b", "c"), { recursive: true });
      symlinkSync(join("..", "..", ".."), join(home, "a", "b", "c", "lex"));
      for (const cmd of [absLink, relLink, join(home, "a", "b", "c", "lex", "feverbug-rel-link")]) {
        const r = spawn(cmd, ["--version"], home);
        expect(r.code, `${cmd} stderr: ${r.err}`).toBe(0);
        expect(r.err).toBe("");
        expect(r.out).toBe(expected);
      }
      const r = spawn("feverbug", ["--version"], home, {
        PATH: `${join(root, "anubis", "bin")}:${process.env.PATH ?? ""}`,
      });
      expect(r.code, `PATH feverbug stderr: ${r.err}`).toBe(0);
      expect(r.err).toBe("");
      expect(r.out).toBe(expected);
    });
  });
});

describe("machine JSON shapes (checklist item: JSON/NDJSON unchanged)", () => {
  test("sessions/agents/history/cost/usage parse with stable top-level shape", () => {
    withHome((home) => {
      const cli = join(root, "ra", "bin", "feverbug");
      const sessions = JSON.parse(spawn(cli, ["sessions", "--json"], home).out);
      expect(Array.isArray(sessions.sessions)).toBe(true);
      const agents = JSON.parse(spawn(cli, ["agents", "--json"], home).out);
      expect(Array.isArray(agents)).toBe(true);
      expect(agents.length).toBeGreaterThan(0);
      const history = JSON.parse(spawn(cli, ["history", "--json"], home).out);
      expect(Array.isArray(history)).toBe(true);
      const cost = JSON.parse(spawn(cli, ["cost", "--json"], home).out);
      expect(cost.command).toBe("cost");
      const usage = JSON.parse(spawn(cli, ["usage", "--json"], home).out);
      expect(usage.command).toBe("usage");
      expect(usage).toHaveProperty("lanes");
    });
  });

  test("last --json with no prior run: literal null, exit 1 (machine shape kept)", () => {
    withHome((home) => {
      const r = spawn(join(root, "ra", "bin", "feverbug"), ["last", "--json"], home);
      expect(r.code).toBe(1);
      expect(JSON.parse(r.out)).toBeNull();
    });
  });
});

describe("legacy one-liners with no prior run (checklist: legacy commands)", () => {
  test("prefer/intent keep RA machine prefix; result/lane exit 1 cleanly", () => {
    withHome((home) => {
      const cli = join(root, "ra", "bin", "ra");
      const prefer = spawn(cli, ["prefer"], home);
      expect(prefer.code).toBe(0);
      expect(prefer.out).toStartWith("RA prefer small@");
      const intent = spawn(cli, ["intent"], home);
      expect(intent.code).toBe(1); // no prior run yet, same as result/lane
      expect(intent.out).toStartWith("RA intent:");
      for (const cmd of ["result", "lane"]) {
        const r = spawn(cli, [cmd], home);
        expect(r.code).toBe(1);
        expect(r.err).toContain("No previous");
      }
    });
  });
});

describe("upgrade from current RA state (checklist item)", () => {
  test("seeded ~/.ra loads under feverbug, byte-unchanged, nothing removed", () => {
    withHome((home) => {
      const raDir = join(home, ".ra");
      mkdirSync(raDir, { recursive: true });
      const seeded: Record<string, string> = {
        "history.jsonl": JSON.stringify({ task: "legacy seed", ok: true }) + "\n",
        "last-run.json": JSON.stringify({ task: "legacy seed", ok: true }) + "\n",
        "usage-lanes.json": JSON.stringify({ lanes: {} }) + "\n",
      };
      for (const [name, body] of Object.entries(seeded)) {
        writeFileSync(join(raDir, name), body);
      }
      const cli = join(root, "ra", "bin", "feverbug");
      for (const argv of [["status", "--json"], ["sessions", "--json"], ["history", "--json"], ["home"]]) {
        const r = spawn(cli, argv, home);
        expect(r.code, `${argv.join(" ")} stderr: ${r.err}`).toBe(0);
        if (argv.includes("--json")) expect(() => JSON.parse(r.out)).not.toThrow();
      }
      for (const [name, body] of Object.entries(seeded)) {
        expect(existsSync(join(raDir, name)), `${name} must survive`).toBe(true);
        expect(readFileSync(join(raDir, name), "utf-8")).toBe(body);
      }
    });
  });
});
