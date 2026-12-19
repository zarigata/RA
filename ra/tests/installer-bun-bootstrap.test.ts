// P10.6(c) residual — bun bootstrap pinning/verification.
//
// Executes the real install-ra.sh in a disposable temp HOME with NO
// bun on PATH (symlink farm of system tools minus bun) against a
// local file:// fake Bun release (stored-zip fixture built here,
// SHASUMS256.txt beside it). Hermetic: no network — the only curl
// traffic is file:// to the fixture release dir. Pins: pinned
// version installs only after SHA256 verification; mismatch /
// missing checksum line / hostile version / non-https base /
// wrong-version binary all refuse by name and install nothing;
// operator RA_BUN_SHA256 exact pin wins; existing bun untouched;
// no pipe-to-shell remains in installer/doctor hints.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const INSTALL_RA = join(ROOT, "install-ra.sh");
const RUN_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 120_000;
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

// --- minimal stored (uncompressed) zip writer ----------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function storedZip(entries: { name: string; data: Buffer; exec?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, e.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4); // unix creator
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((e.exec ? 0o100755 : 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + e.data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

// Mirror of install-ra.sh target selection for the test host.
function hostTarget(): string {
  const arch = process.arch; // x64 | arm64
  if (process.platform === "darwin") {
    if (arch === "arm64") return "darwin-aarch64";
    const r = spawnSync("sysctl", ["-n", "machdep.cpu.leaf7_features"], { encoding: "utf-8" });
    return (r.stdout ?? "").includes("AVX2") ? "darwin-x64" : "darwin-x64-baseline";
  }
  let target = arch === "x64" ? "linux-x64" : "linux-aarch64";
  const osRelease = existsSync("/etc/os-release") ? readFileSync("/etc/os-release", "utf-8") : "";
  const ldd = spawnSync("ldd", ["--version"], { encoding: "utf-8" });
  if (/^ID=alpine/m.test(osRelease) || /musl/i.test(`${ldd.stdout ?? ""}${ldd.stderr ?? ""}`)) {
    target += "-musl";
  }
  if (arch === "x64") {
    const cpu = existsSync("/proc/cpuinfo") ? readFileSync("/proc/cpuinfo", "utf-8") : "";
    if (!/\bavx2\b/.test(cpu)) target += "-baseline";
  }
  return target;
}
const TARGET = hostTarget();
const ASSET = `bun-${TARGET}.zip`;
const PIN = "1.4.5";

interface Fixture {
  root: string;
  home: string;
  dest: string;
  bin: string;
  release: string;
  farm: string;
  cleanup: () => void;
}

function git(cwd: string, args: string[]): void {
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
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
}

function makeFixture(excludeFromFarm: string[] = []): Fixture {
  const root = mkdtempSync(join(tmpdir(), "ra-bun-bootstrap-"));
  const src = join(root, "src");
  const home = join(root, "home");
  const release = join(root, "release");
  const farm = join(root, "farmbin");
  mkdirSync(join(src, "anubis", "bin"), { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(release, { recursive: true });
  mkdirSync(farm, { recursive: true });
  copyFileSync(join(ROOT, "install"), join(src, "install"));
  chmodSync(join(src, "install"), 0o755);
  for (const name of ["ra", "anubis", "feverbug"]) {
    writeFileSync(join(src, "anubis", "bin", name), '#!/bin/sh\necho "ra-fixture 0.0.0"\n');
    chmodSync(join(src, "anubis", "bin", name), 0o755);
  }
  writeFileSync(join(src, "anubis", ".env.example"), "# fixture\n");
  writeFileSync(join(src, "anubis", "ra.json"), "{}\n");
  writeFileSync(join(src, ".gitignore"), ".env\n");
  git(src, ["init", "-q", "-b", "main"]);
  git(src, ["add", "-A"]);
  git(src, ["commit", "-qm", "v1"]);
  // Symlink farm: every system tool EXCEPT bun (and ra-family names),
  // so `needs bun` is false while git/curl/unzip/coreutils resolve.
  for (const dir of ["/usr/local/bin", "/usr/bin", "/bin"]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (name === "bun" || name.startsWith("bun-") || name === "ra" || name === "anubis" || name === "feverbug") continue;
      if (excludeFromFarm.includes(name)) continue;
      const dest = join(farm, name);
      if (!existsSync(dest)) {
        try { symlinkSync(join(dir, name), dest); } catch { /* dangling/race: skip */ }
      }
    }
  }
  return {
    root,
    home,
    dest: join(home, "RA"),
    bin: join(home, "custom-bin"),
    release,
    farm,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

// Write a fake release: asset zip (+ SHASUMS unless suppressed).
// Returns the asset sha256 hex.
function writeRelease(
  fx: Fixture,
  opts: { bunVersion?: string; entry?: string; shasums?: "correct" | "wrong" | "missing-line" | "absent" } = {},
): string {
  const version = opts.bunVersion ?? PIN;
  const entry = opts.entry ?? `bun-${TARGET}/bun`;
  const zip = storedZip([
    { name: entry, data: Buffer.from(`#!/bin/sh\necho "${version}"\n`), exec: true },
  ]);
  writeFileSync(join(fx.release, ASSET), zip);
  const sha = createHash("sha256").update(zip).digest("hex");
  const mode = opts.shasums ?? "correct";
  if (mode === "correct") writeFileSync(join(fx.release, "SHASUMS256.txt"), `${sha}  ${ASSET}\n`);
  if (mode === "wrong") writeFileSync(join(fx.release, "SHASUMS256.txt"), `${"0".repeat(64)}  ${ASSET}\n`);
  if (mode === "missing-line") writeFileSync(join(fx.release, "SHASUMS256.txt"), `${sha}  bun-other.zip\n`);
  return sha;
}

function runInstaller(fx: Fixture, extraEnv: Record<string, string | undefined> = {}) {
  const env: Record<string, string> = {
    PATH: fx.farm,
    HOME: fx.home,
    SHELL: "/bin/bash",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "installer-test",
    GIT_AUTHOR_EMAIL: "installer-test@example.invalid",
    GIT_COMMITTER_NAME: "installer-test",
    GIT_COMMITTER_EMAIL: "installer-test@example.invalid",
    RA_REPO_URL: `file://${join(fx.root, "src")}`,
    RA_INSTALL_ROOT: fx.dest,
    RA_INSTALL_DIR: fx.bin,
    RA_BUN_DOWNLOAD_BASE: `file://${fx.release}`,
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
  return { code: r.status ?? -1, out: stripAnsi(`${r.stdout ?? ""}\n${r.stderr ?? ""}`) };
}

const installedBun = (fx: Fixture) => join(fx.home, ".bun", "bin", "bun");

// --- signed-checksum fixture (P10.6c .asc verification) -------------
const HAS_GPG =
  spawnSync("gpg", ["--version"], { encoding: "utf-8" }).status === 0 &&
  spawnSync("gpgv", ["--version"], { encoding: "utf-8" }).status === 0;

function gpgHome(fx: Fixture, name: string): string {
  const home = join(fx.root, name);
  mkdirSync(home, { recursive: true });
  chmodSync(home, 0o700);
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", GNUPGHOME: home, HOME: fx.home };
  const gen = spawnSync(
    "gpg",
    ["--batch", "--pinentry-mode", "loopback", "--passphrase", "",
     "--quick-generate-key", "Fixture Signer <fixture@example.invalid>", "ed25519", "sign", "never"],
    { encoding: "utf-8", timeout: RUN_TIMEOUT_MS, env },
  );
  if (gen.status !== 0) throw new Error(`gpg keygen failed: ${gen.stderr}`);
  return home;
}

// Detach-sign the fixture SHASUMS256.txt; returns the public keyring
// path an operator would pass as RA_BUN_GPG_KEYRING.
function signShasums(
  fx: Fixture,
  opts: { tamperAfterSign?: boolean; wrongKeyring?: boolean } = {},
): string {
  const signHome = gpgHome(fx, "gnupg-sign");
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", GNUPGHOME: signHome, HOME: fx.home };
  const sign = spawnSync(
    "gpg",
    ["--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--armor",
     "--detach-sign", "-o", join(fx.release, "SHASUMS256.txt.asc"),
     join(fx.release, "SHASUMS256.txt")],
    { encoding: "utf-8", timeout: RUN_TIMEOUT_MS, env },
  );
  if (sign.status !== 0) throw new Error(`gpg sign failed: ${sign.stderr}`);
  if (opts.tamperAfterSign) {
    const p = join(fx.release, "SHASUMS256.txt");
    writeFileSync(p, `${readFileSync(p, "utf-8")}# tampered after signing\n`);
  }
  const keyHome = opts.wrongKeyring ? gpgHome(fx, "gnupg-other") : signHome;
  const exp = spawnSync("gpg", ["--batch", "--export"], {
    timeout: RUN_TIMEOUT_MS,
    env: { ...env, GNUPGHOME: keyHome },
  });
  if (exp.status !== 0 || !exp.stdout?.length) throw new Error("gpg export failed");
  const keyring = join(fx.root, "keyring.gpg");
  writeFileSync(keyring, exp.stdout);
  return keyring;
}

describe("bun bootstrap pinning/verification (file:// fake release, no bun on PATH)", () => {
  test("1. pinned release installs after checksum verification; clone completes", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      const r = runInstaller(fx);
      expect(r.code).toBe(0);
      expect(r.out).toContain(`installing bun ${PIN} (${TARGET}, checksum-verified)`);
      expect(r.out).toContain("done.");
      const ver = spawnSync(installedBun(fx), ["--version"], { encoding: "utf-8" });
      expect(ver.stdout.trim()).toBe(PIN);
      expect(existsSync(join(fx.bin, "ra"))).toBe(true);
      expect(readFileSync(join(fx.home, ".bashrc"), "utf-8")).toContain("BUN_INSTALL");
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("2. checksum mismatch refuses by name, installs nothing, never clones", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx, { shasums: "wrong" });
      const r = runInstaller(fx);
      expect(r.code).toBe(1);
      expect(r.out).toContain("bun checksum mismatch");
      expect(r.out).toContain("refusing to install unverified bun");
      expect(existsSync(installedBun(fx))).toBe(false);
      expect(existsSync(fx.dest)).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("3. SHASUMS without the asset line refuses by name", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx, { shasums: "missing-line" });
      const r = runInstaller(fx);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`no valid SHA256 line for ${ASSET}`);
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("4. operator RA_BUN_SHA256 exact pin (uppercase) wins; SHASUMS not needed", () => {
    const fx = makeFixture();
    try {
      const sha = writeRelease(fx, { shasums: "absent" });
      const r = runInstaller(fx, { RA_BUN_SHA256: sha.toUpperCase() });
      expect(r.code).toBe(0);
      expect(spawnSync(installedBun(fx), ["--version"], { encoding: "utf-8" }).stdout.trim()).toBe(PIN);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("5. wrong/malformed RA_BUN_SHA256 refuses by name", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      const wrong = runInstaller(fx, { RA_BUN_SHA256: "f".repeat(64) });
      expect(wrong.code).toBe(1);
      expect(wrong.out).toContain("bun checksum mismatch");
      const malformed = runInstaller(fx, { RA_BUN_SHA256: "not-a-hash" });
      expect(malformed.code).toBe(1);
      expect(malformed.out).toContain("RA_BUN_SHA256 must be 64 hex");
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("6. hostile RA_BUN_VERSION / download base refuse before any download", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      for (const v of ["1.4.5;rm -rf /", "../1.4.5", "latest", "1.4", ""]) {
        if (v === "") continue; // empty = unset pin, covered by case 1
        const r = runInstaller(fx, { RA_BUN_VERSION: v });
        expect(r.code).toBe(1);
        expect(r.out).toContain("RA_BUN_VERSION must be a plain version");
      }
      const http = runInstaller(fx, { RA_BUN_DOWNLOAD_BASE: "http://example.invalid/bun" });
      expect(http.code).toBe(1);
      expect(http.out).toContain("must start with https:// or file://");
      const creds = runInstaller(fx, { RA_BUN_DOWNLOAD_BASE: "https://user:pass@example.invalid/bun" });
      expect(creds.code).toBe(1);
      expect(creds.out).toContain("must not embed credentials");
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("7. archive without bun-<target>/bun refuses by name", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx, { entry: "bun-other/bun" });
      const r = runInstaller(fx);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`did not contain bun-${TARGET}/bun`);
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("8. binary reporting the wrong version is removed and refused", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx, { bunVersion: "0.0.1" });
      const r = runInstaller(fx);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`expected pinned ${PIN}`);
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("9. RA_BUN_VERSION override installs that pinned version", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx, { bunVersion: "9.9.9" });
      const r = runInstaller(fx, { RA_BUN_VERSION: "9.9.9" });
      expect(r.code).toBe(0);
      expect(spawnSync(installedBun(fx), ["--version"], { encoding: "utf-8" }).stdout.trim()).toBe("9.9.9");
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("10. existing bun on PATH is untouched; bootstrap never runs", () => {
    const fx = makeFixture();
    try {
      // No release written: any bootstrap download would fail loudly.
      const stubBin = join(fx.root, "stubbin");
      mkdirSync(stubBin, { recursive: true });
      writeFileSync(join(stubBin, "bun"), '#!/bin/sh\necho "0.0.0-existing"\n');
      chmodSync(join(stubBin, "bun"), 0o755);
      const r = runInstaller(fx, { PATH: `${stubBin}:${fx.farm}` });
      expect(r.code).toBe(0);
      expect(r.out).not.toContain("installing bun");
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("11. static pins: no pipe-to-shell / bun.sh installer in installer or hints", () => {
    for (const rel of ["install-ra.sh", "install", "ra/src/doctor.ts"]) {
      const text = readFileSync(join(ROOT, rel), "utf-8");
      expect(text).not.toContain("bun.sh/install");
      // Exactly one pipe-to-shell may exist across these files: the
      // documented FeverBug one-liner in install-ra.sh's header
      // comment (release/commit pinning is its own queued residual).
      // No executable line may pipe curl to a shell.
      for (const line of text.split("\n")) {
        if (/curl[^\n]*\|\s*(ba)?sh\b/.test(line)) {
          expect(rel).toBe("install-ra.sh");
          expect(line.trimStart().startsWith("#")).toBe(true);
          expect(line).toContain("install-ra.sh | bash");
        }
      }
    }
    const installer = readFileSync(INSTALL_RA, "utf-8");
    expect(installer).toContain(`BUN_PIN_VERSION="${PIN}"`);
    expect(installer).toContain("SHASUMS256.txt");
  });

  test.skipIf(!HAS_GPG)("12. signed SHASUMS verifies against operator keyring and installs", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      const keyring = signShasums(fx);
      const r = runInstaller(fx, { RA_BUN_GPG_KEYRING: keyring, RA_BUN_REQUIRE_SIGNATURE: "1" });
      expect(r.code).toBe(0);
      expect(r.out).toContain("bun checksum signature verified (SHASUMS256.txt.asc)");
      expect(spawnSync(installedBun(fx), ["--version"], { encoding: "utf-8" }).stdout.trim()).toBe(PIN);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test.skipIf(!HAS_GPG)("13. SHASUMS tampered after signing refuses, installs nothing, never clones", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      const keyring = signShasums(fx, { tamperAfterSign: true });
      const r = runInstaller(fx, { RA_BUN_GPG_KEYRING: keyring });
      expect(r.code).toBe(1);
      expect(r.out).toContain("signature verification failed against RA_BUN_GPG_KEYRING");
      expect(existsSync(installedBun(fx))).toBe(false);
      expect(existsSync(fx.dest)).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test.skipIf(!HAS_GPG)("14. missing .asc refuses by name (never silently skipped)", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      const keyring = signShasums(fx);
      rmSync(join(fx.release, "SHASUMS256.txt.asc"));
      const r = runInstaller(fx, { RA_BUN_GPG_KEYRING: keyring });
      expect(r.code).toBe(1);
      expect(r.out).toContain("checksum signature download failed");
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test.skipIf(!HAS_GPG)("15. signature from a key outside the keyring refuses", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      const keyring = signShasums(fx, { wrongKeyring: true });
      const r = runInstaller(fx, { RA_BUN_GPG_KEYRING: keyring });
      expect(r.code).toBe(1);
      expect(r.out).toContain("signature verification failed");
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test("16. require-signature without keyring / hostile value / bad keyring refuse by name", () => {
    const fx = makeFixture();
    try {
      writeRelease(fx);
      const noKeyring = runInstaller(fx, { RA_BUN_REQUIRE_SIGNATURE: "1" });
      expect(noKeyring.code).toBe(1);
      expect(noKeyring.out).toContain("needs RA_BUN_GPG_KEYRING");
      const hostile = runInstaller(fx, { RA_BUN_REQUIRE_SIGNATURE: "yes" });
      expect(hostile.code).toBe(1);
      expect(hostile.out).toContain("RA_BUN_REQUIRE_SIGNATURE must be 1, 0, or unset");
      const missing = runInstaller(fx, { RA_BUN_GPG_KEYRING: join(fx.root, "nope.gpg") });
      expect(missing.code).toBe(1);
      expect(missing.out).toContain("must name a non-empty keyring file");
      const empty = join(fx.root, "empty.gpg");
      writeFileSync(empty, "");
      const emptyRun = runInstaller(fx, { RA_BUN_GPG_KEYRING: empty });
      expect(emptyRun.code).toBe(1);
      expect(emptyRun.out).toContain("must name a non-empty keyring file");
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test.skipIf(!HAS_GPG)("17. exact pin + keyring: agreeing anchors install, disagreeing pin refuses", () => {
    const fx = makeFixture();
    try {
      const sha = writeRelease(fx);
      const keyring = signShasums(fx);
      const disagree = runInstaller(fx, { RA_BUN_GPG_KEYRING: keyring, RA_BUN_SHA256: "f".repeat(64) });
      expect(disagree.code).toBe(1);
      expect(disagree.out).toContain("pin does not match the signed SHASUMS256.txt line");
      expect(existsSync(installedBun(fx))).toBe(false);
      const agree = runInstaller(fx, { RA_BUN_GPG_KEYRING: keyring, RA_BUN_SHA256: sha });
      expect(agree.code).toBe(0);
      expect(agree.out).toContain("bun checksum signature verified");
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);

  test.skipIf(!HAS_GPG)("18. keyring set but no gpgv/gpg on PATH refuses instead of skipping", () => {
    const fx = makeFixture(["gpgv", "gpg"]);
    try {
      writeRelease(fx);
      const keyring = signShasums(fx);
      const r = runInstaller(fx, { RA_BUN_GPG_KEYRING: keyring });
      expect(r.code).toBe(1);
      expect(r.out).toContain("neither gpgv nor gpg is on PATH");
      expect(existsSync(installedBun(fx))).toBe(false);
    } finally { fx.cleanup(); }
  }, TEST_TIMEOUT_MS);
});
