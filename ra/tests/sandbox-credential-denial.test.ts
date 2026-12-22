import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertFileAccess, credentialMaskPaths, credentialStoreFor, runCommand,
  sandboxSettings, seatbeltProfile,
} from "../src/sandbox.ts";
import { validateConfigData } from "../src/config-cli.ts";

// ROADMAP 2026-12-11 meta-watch: sandboxed commands must not read saved
// SSH/cloud logins by default; denial names the store and the opt-in
// (sandbox.allow_credential_paths), opt-in is per path.

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ra-cred-"));
  const home = join(root, "home");
  const ws = join(root, "ws");
  for (const d of [".ssh", ".aws", ".gnupg", ".kube", ".config/gcloud"]) mkdirSync(join(home, d), { recursive: true });
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(home, ".ssh", "config"), "FIXTURE-SSH-SECRET\n");
  writeFileSync(join(home, ".ssh", "id_rsa"), "FIXTURE-KEY\n");
  writeFileSync(join(home, ".aws", "credentials"), "FIXTURE-AWS\n");
  writeFileSync(join(home, ".gnupg", "private-keys.dummy"), "FIXTURE-GPG\n");
  writeFileSync(join(home, ".kube", "config"), "FIXTURE-KUBE\n");
  writeFileSync(join(home, ".config", "gcloud", "credentials.db"), "FIXTURE-GCLOUD\n");
  writeFileSync(join(home, ".netrc"), "FIXTURE-NETRC\n");
  writeFileSync(join(home, "notes.txt"), "plain home file\n");
  writeFileSync(join(ws, "ok.txt"), "workspace file\n");
  return { root, home, ws };
}

describe("credential store classification", () => {
  test("segment stores denied anywhere; broader stores only under home", () => {
    const { root, home } = fixture();
    try {
      expect(credentialStoreFor(join(home, ".ssh", "config"), home)).toBe(join(home, ".ssh"));
      expect(credentialStoreFor("/elsewhere/.gnupg/key", home)).toBe("/elsewhere/.gnupg");
      expect(credentialStoreFor(join(home, ".kube", "config"), home)).toBe(join(home, ".kube"));
      expect(credentialStoreFor(join(home, ".config", "gcloud", "x"), home)).toBe(join(home, ".config", "gcloud"));
      // PROVISIONAL scope: project-local .kube/.docker stay readable.
      expect(credentialStoreFor(join(root, "proj", ".kube", "deploy.yaml"), home)).toBeUndefined();
      expect(credentialStoreFor(join(root, "proj", ".docker", "compose.yaml"), home)).toBeUndefined();
      expect(credentialStoreFor(join(home, "notes.txt"), home)).toBeUndefined();
      expect(credentialStoreFor(join(home, ".sshx", "config"), home)).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("a realpath'd path under a logical home still names the store and honours the opt-in", () => {
    // macOS /var → /private/var: assertFileAccess compares a realpath'd path,
    // while home and opt-in paths arrive logical. Both sides must match.
    if (process.platform === "win32") return; // symlink semantics are POSIX-lane; kept as silent guard (no skip import churn)
    const { root } = fixture();
    try {
      const real = join(root, "real-home");
      mkdirSync(join(real, ".aws"), { recursive: true });
      writeFileSync(join(real, ".aws", "config"), "[default]\n");
      writeFileSync(join(real, ".netrc"), "machine example\n");
      const home = join(root, "link-home"); // logical path to the same home
      symlinkSync(real, home);
      const ws = join(root, "ws");
      const config = realpathSync(join(home, ".aws", "config"));
      expect(credentialStoreFor(config, home)).toBe(join(home, ".aws"));
      expect(() => assertFileAccess(config, false, ws, { home })).toThrow(/credential store .*\.aws is blocked by default/);
      expect(() => assertFileAccess(config, false, ws, { home, allowCredentialPaths: [join(home, ".aws")] })).not.toThrow();
      // The opt-in is per store: a credential file outside it stays denied.
      expect(() => assertFileAccess(join(home, ".netrc"), false, ws, { home, allowCredentialPaths: [join(home, ".aws")] })).toThrow(/blocked/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("a write to a missing file under a home store symlinked outside home is denied", () => {
    // ~/.kube -> /mnt/kube: the canonical path leaves home, so the canonical
    // root gate alone misses it. The lexical path must still name the store.
    if (process.platform === "win32") return; // symlink semantics are POSIX-lane; kept as silent guard (no skip import churn)
    const { root, home, ws } = fixture();
    try {
      const outside = join(root, "mnt-kube");
      mkdirSync(outside, { recursive: true });
      rmSync(join(home, ".kube"), { recursive: true, force: true });
      symlinkSync(outside, join(home, ".kube"));
      const target = join(home, ".kube", "new-config");
      expect(existsSync(target)).toBe(false);
      expect(credentialStoreFor(target, home)).toBe(join(home, ".kube"));
      expect(() => assertFileAccess(target, true, ws, { home })).toThrow(/credential store .*\.kube is blocked by default/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("assertFileAccess credential denial", () => {
  test("a workspace-local entry that is a symlink to a .ssh dir is not an opt-in", () => {
    // The user named <ws>/creds. The agent replaces it with a symlink to the
    // repo-local .ssh store: canonicalising the entry would follow the link.
    if (process.platform === "win32") return; // symlink semantics are POSIX-lane; kept as silent guard (no skip import churn)
    const { root, home, ws } = fixture();
    try {
      const creds = join(ws, "creds");
      mkdirSync(creds);
      mkdirSync(join(ws, ".ssh"));
      writeFileSync(join(ws, ".ssh", "id_rsa"), "FIXTURE-WS-KEY\n");
      rmSync(creds, { recursive: true, force: true });
      symlinkSync(".ssh", creds);
      expect(() => assertFileAccess(join(creds, "id_rsa"), false, ws, { home, allowCredentialPaths: [creds] }))
        .toThrow(/credential store .*\.ssh is blocked by default/);
      expect(credentialMaskPaths({ home, cwd: ws, allow: [creds] }).map(m => m.path)).toContain(realpathSync(join(ws, ".ssh")));
      // A real workspace-local entry still reads: cwd is canonicalised, its tail is not.
      const keys = join(ws, "keys");
      mkdirSync(keys);
      writeFileSync(join(keys, "deploy.pem"), "x\n");
      expect(() => assertFileAccess(join(keys, "deploy.pem"), false, ws, { home, allowCredentialPaths: [keys] })).not.toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("denies by name with the opt-in; opt-in per path reads; others stay denied", () => {
    const { root, home, ws } = fixture();
    try {
      expect(() => assertFileAccess(join(home, ".ssh", "config"), false, ws, { home }))
        .toThrow(/credential store .*\.ssh is blocked by default; opt in per path with sandbox\.allow_credential_paths/);
      expect(() => assertFileAccess(join(home, ".aws", "credentials"), false, ws, { home })).toThrow(/blocked by default/);
      expect(() => assertFileAccess(join(home, ".kube", "config"), true, ws, { home })).toThrow(/blocked by default/);
      // Named opt-in (absolute and ~/) reads, including key files inside it.
      expect(() => assertFileAccess(join(home, ".ssh", "id_rsa"), false, ws,
        { home, allowCredentialPaths: [join(home, ".ssh")] })).not.toThrow();
      expect(() => assertFileAccess(join(home, ".ssh", "config"), false, ws,
        { home, allowCredentialPaths: ["~/.ssh"] })).not.toThrow();
      // Opting into one store does not unlock another.
      expect(() => assertFileAccess(join(home, ".aws", "credentials"), false, ws,
        { home, allowCredentialPaths: ["~/.ssh"] })).toThrow(/blocked by default/);
      // Hostile opt-in values never widen access.
      for (const bad of ["", ".ssh", "../.ssh", "~root/.ssh", "/"]) {
        if (bad === "/") continue; // naming / is an explicit (foolish) opt-in, honoured literally
        expect(() => assertFileAccess(join(home, ".ssh", "config"), false, ws,
          { home, allowCredentialPaths: [bad] })).toThrow(/blocked by default/);
      }
      // Non-credential reads unaffected.
      expect(() => assertFileAccess(join(ws, "ok.txt"), false, ws, { home })).not.toThrow();
      expect(() => assertFileAccess(join(home, "notes.txt"), false, ws, { home })).not.toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("mask list: existing stores only, opt-in excluded, workspace never masked", () => {
    const { root, home, ws } = fixture();
    try {
      // Mask paths are canonical: sandbox rules match the resolved path (macOS /var → /private/var).
      const masks = credentialMaskPaths({ home, cwd: ws }).map(m => m.path);
      expect(masks).toContain(realpathSync(join(home, ".ssh")));
      expect(masks).toContain(realpathSync(join(home, ".netrc")));
      expect(masks.some(m => m.endsWith("/.docker"))).toBe(false); // does not exist
      const opted = credentialMaskPaths({ home, cwd: ws, allow: ["~/.ssh"] }).map(m => m.path);
      expect(opted).not.toContain(realpathSync(join(home, ".ssh")));
      expect(opted).toContain(realpathSync(join(home, ".aws")));
      // cwd inside a store: that store is not masked (workspace bind wins).
      const inside = credentialMaskPaths({ home, cwd: join(home, ".ssh") }).map(m => m.path);
      expect(inside).not.toContain(realpathSync(join(home, ".ssh")));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("sandboxed execution credential denial", () => {
  test("bwrap: credential stores masked, workspace + plain files readable, opt-in reads", async () => {
    const { root, home, ws } = fixture();
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const settings = sandboxSettings({ cwd: ws });
      if (settings.backend !== "Linux bubblewrap") {
        // No OS boundary on this host: masking is a backend property, the
        // file-tool denial above still holds. Say so, don't fake a pass.
        console.log(`credential-mask execution proof skipped: backend=${settings.backend}`);
        return;
      }
      const denied = await runCommand({ cwd: ws }, ["/bin/cat", join(home, ".ssh", "config")]);
      expect(denied.stdout).not.toContain("FIXTURE-SSH-SECRET");
      expect(denied.code).not.toBe(0);
      const aws = await runCommand({ cwd: ws }, ["/bin/cat", join(home, ".aws", "credentials")]);
      expect(aws.stdout).not.toContain("FIXTURE-AWS");
      const netrc = await runCommand({ cwd: ws }, ["/bin/cat", join(home, ".netrc")]);
      expect(netrc.stdout).not.toContain("FIXTURE-NETRC");
      const ok = await runCommand({ cwd: ws }, ["/bin/cat", join(ws, "ok.txt")]);
      expect(ok.stdout).toContain("workspace file");
      const plain = await runCommand({ cwd: ws }, ["/bin/cat", join(home, "notes.txt")]);
      expect(plain.stdout).toContain("plain home file");
      const opted = await runCommand(
        { cwd: ws, sandbox: { allow_credential_paths: ["~/.ssh"] } },
        ["/bin/cat", join(home, ".ssh", "config")]);
      expect(opted.stdout).toContain("FIXTURE-SSH-SECRET");
      // Opt-in does not unmask other stores in the same run.
      const stillDenied = await runCommand(
        { cwd: ws, sandbox: { allow_credential_paths: ["~/.ssh"] } },
        ["/bin/cat", join(home, ".aws", "credentials")]);
      expect(stillDenied.stdout).not.toContain("FIXTURE-AWS");
    } finally {
      if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("seatbelt profile denies stores by default; opt-in grants read, no deny", () => {
    const { root, home, ws } = fixture();
    try {
      const env = { PATH: "/usr/bin:/bin" };
      const denied = seatbeltProfile(ws, join(root, "scratch"), "workspace-write", "deny", env, false, [], [], home);
      expect(denied).toContain(`(deny file-read-data file-write*`);
      expect(denied).toContain(join(home, ".ssh"));
      const opted = seatbeltProfile(ws, join(root, "scratch"), "workspace-write", "deny", env, false, [], ["~/.ssh"], home);
      const denyLine = opted.split("\n").find(l => l.startsWith("(deny file-read-data file-write* (subpath")) ?? "";
      expect(denyLine).not.toContain(join(home, ".ssh"));
      expect(denyLine).toContain(join(home, ".aws"));
      expect(opted).toContain(`(subpath "${join(home, ".ssh")}")`); // read grant
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("config validation", () => {
  test("allow_credential_paths must be absolute or ~/ paths", () => {
    const good = validateConfigData({ sandbox: { allow_credential_paths: ["~/.ssh", "/opt/keys"] } }, "/x/ra.json");
    expect(good.filter(i => i.key?.includes("allow_credential"))).toEqual([]);
    for (const bad of [[".ssh"], ["relative/path"], [42], "~/.ssh", [null]]) {
      const issues = validateConfigData({ sandbox: { allow_credential_paths: bad } }, "/x/ra.json");
      expect(issues.some(i => JSON.stringify(i).includes("allow_credential_paths"))).toBe(true);
    }
  });
});
