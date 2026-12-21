// Test preload: keeps the offline suites out of the developer's real ~/.ra
// (issue #24). The root bunfig.toml loads it for the suite run from the repo
// root, anubis/bunfig.toml for the anubis suite run from anubis/.
//
// Tests reach the product two ways, and both must land on the same directory:
//   - in-process imports of product modules that call os.homedir();
//   - spawned CLIs (`bun ra/src/cli.ts …`) that spread process.env.
// Bun 1.4.5 reads HOME for os.homedir() only at process start and ignores a
// later process.env.HOME assignment, so the env alone is not enough:
// mock.module("node:os") covers in-process callers. Spawned children get
// HOME from process.env — except that Bun.spawn() without an `env` option
// hands the child the process's start-up environ, not the mutated
// process.env (node:child_process does read process.env), so a spawned CLI
// would still resolve the real home. The wrappers below default `env` to the
// current process.env. TMPDIR stays untouched because tests assert on
// os.tmpdir().
import { afterAll, mock } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(os.tmpdir(), "ra-test-home-"));
process.env.HOME = home;
if (process.platform === "win32") process.env.USERPROFILE = home;

// A fresh HOME has no ~/.gitconfig; tests commit in throwaway repos.
for (const name of ["GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"]) process.env[name] ??= "ra-test";
for (const email of ["GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"]) process.env[email] ??= "ra-test@example.invalid";

mock.module("node:os", () => ({ ...os, homedir: () => home }));

type SpawnOptions = { env?: Record<string, string | undefined>; [key: string]: unknown };
for (const name of ["spawn", "spawnSync"] as const) {
  const original = Bun[name] as unknown as (cmd: unknown, options?: SpawnOptions) => unknown;
  const withProcessEnv = (cmdOrOptions: string[] | SpawnOptions, maybeOptions?: SpawnOptions): unknown => {
    const options = (Array.isArray(cmdOrOptions) ? maybeOptions : cmdOrOptions) ?? {};
    const isolated = { ...options, env: options.env ?? { ...process.env } };
    return Array.isArray(cmdOrOptions) ? original(cmdOrOptions, isolated) : original(isolated);
  };
  (Bun as unknown as Record<string, unknown>)[name] = withProcessEnv;
}

const cleanup = () => {
  try {
    rmSync(home, { recursive: true, force: true });
  } catch {
    // A child that is still shutting down can hold a file open (EBUSY on
    // Windows); a leftover temp dir must not fail the suite.
  }
};
// A hook registered from a preload runs once, after every test file. The
// runner's own exit path skips "exit" listeners, so that hook only covers
// a test that calls process.exit() itself.
afterAll(cleanup);
process.on("exit", cleanup);
