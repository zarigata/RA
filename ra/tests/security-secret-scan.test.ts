// P10.6b full-history secret scan: detection, redaction law,
// placeholder classification, allowlist, hostile git inputs, CLI.
// Planted values are synthesised/concatenated, never literal, so the
// scanner run over this repo does not flag its own test fixtures.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  scanText,
  scanHistory,
  formatScanReport,
  fingerprint,
  lengthBucket,
  entropy,
  SecretScanError,
} from "../src/security/secret-scan.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

/** Deterministic high-entropy synthetic value (never a real secret). */
function synth(seed: number, len: number, alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"): string {
  let s = seed >>> 0;
  let out = "";
  for (let i = 0; i < len; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out += alphabet[s % alphabet.length];
  }
  return out;
}

const PLANTED = {
  provider: "sk-" + synth(11, 40),
  github: "ghp_" + synth(22, 40),
  githubPat: "github" + "_pat_" + synth(23, 30),
  aws: "AKIA" + synth(33, 16, "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"),
  slack: "xox" + "b-" + synth(44, 24),
  google: "AIza" + synth(55, 35, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"),
  nvidia: "nvapi-" + synth(66, 32),
  bearer: synth(77, 32),
  generic: synth(88, 28),
  urlPassword: synth(99, 18),
  jwt: "eyJ" + synth(111, 20) + "." + synth(112, 20) + "." + synth(113, 20),
  privateBody: synth(121, 64, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"),
};

function expectRedacted(serialised: string, values: string[]) {
  for (const v of values) {
    expect(serialised).not.toContain(v);
    // No 10-char substring of any planted value leaks either.
    for (let i = 0; i + 10 <= v.length; i += 7) {
      expect(serialised).not.toContain(v.slice(i, i + 10));
    }
  }
}

describe("secret scan: detection + redaction", () => {
  const text = [
    `const a = "${PLANTED.provider}";`,
    `const b = "${PLANTED.github}";`,
    `const c = "${PLANTED.githubPat}";`,
    `const d = "${PLANTED.aws}";`,
    `const e = "${PLANTED.slack}";`,
    `const f = "${PLANTED.google}";`,
    `const g = "${PLANTED.nvidia}";`,
    `Authorization: Bearer ${PLANTED.bearer}`,
    `api_key = "${PLANTED.generic}"`,
    `const u = "https://user:${PLANTED.urlPassword}@host.invalid/x";`,
    `const j = "${PLANTED.jwt}";`,
    "-----BEGIN " + "PRIVATE KEY-----",
    PLANTED.privateBody,
    "-----END " + "PRIVATE KEY-----",
  ].join("\n");

  test("every credential class detected as suspected-real", () => {
    const findings = scanText(text, "src/config.ts");
    const classes = findings.map((f) => f.class).sort();
    expect(classes).toEqual([
      "aws-access-key", "bearer-token", "generic-assignment", "github-token",
      "github-token", "google-api-key", "jwt", "nvidia-api-key",
      "private-key", "provider-key", "slack-token", "url-credentials",
    ]);
    expect(findings.every((f) => f.classification === "suspected-real")).toBe(true);
    expect(findings.every((f) => f.reason === null)).toBe(true);
    expect(findings.every((f) => /^[0-9a-f]{12}$/.test(f.fingerprint))).toBe(true);
  });

  test("redaction law: no value or substring in findings/report", () => {
    const findings = scanText(text, "src/config.ts");
    expectRedacted(JSON.stringify(findings), Object.values(PLANTED));
    const report = formatScanReport({
      repo: "/tmp/x", head: "abc1234", commitsScanned: 1, blobsScanned: 1,
      blobsSkippedBinary: 0, blobsSkippedOversized: 0, malformedLines: 0,
      emptyHistory: false, suspected: findings.length, placeholders: 0,
      byClass: {}, findings: findings.map((f) => ({ ...f, paths: ["src/config.ts"], commits: ["abc1234"], commitCount: 1, blobCount: 1 })),
    });
    expectRedacted(report, Object.values(PLANTED));
    expect(report).toContain("suspected-real");
  });

  test("line numbers are exact", () => {
    const findings = scanText(text, "src/config.ts");
    expect(findings.find((f) => f.class === "provider-key")!.lines).toEqual([1]);
    expect(findings.find((f) => f.class === "private-key")!.lines).toEqual([12]);
  });

  test("same value dedupes, lines merge; generic+provider is one finding", () => {
    const dup = [`api_key = "${PLANTED.provider}"`, `const again = "${PLANTED.provider}";`].join("\n");
    const findings = scanText(dup, "a.ts");
    expect(findings.length).toBe(1);
    expect(findings[0]!.class).toBe("provider-key");
    expect(findings[0]!.lines).toEqual([1, 2]);
  });

  test("env-style assignment detected; low-entropy generic skipped", () => {
    const env = `SERVICE_API_KEY=${synth(201, 30)}\npassword = "aaaaaaaaaaaaaa"\nsecret = "short"`;
    const findings = scanText(env, ".env");
    expect(findings.length).toBe(1);
    expect(findings[0]!.class).toBe("generic-assignment");
  });
});

describe("secret scan: placeholder classification (classified, not hidden)", () => {
  test("fixtures/placeholders/references classified with reasons", () => {
    const text = [
      `api_key = "your-api-key-here-please"`,
      `token = "test-token-for-unit-tests"`,
      `secret = "\${SERVICE_SECRET}"`,
      `password = "correct-horse-battery-staple"`,
      "-----BEGIN " + "PRIVATE KEY-----",
      `const k = "sk-` + "fake" + synth(301, 28) + `";`,
    ].join("\n");
    const findings = scanText(text, "tests/fixture.ts");
    expect(findings.length).toBeGreaterThanOrEqual(5);
    expect(findings.every((f) => f.classification === "fixture-placeholder")).toBe(true);
    expect(findings.every((f) => typeof f.reason === "string" && f.reason.length > 0)).toBe(true);
  });

  test("provider-shaped test-mode key stays suspected (still a credential)", () => {
    const findings = scanText(`const k = "sk-test-${synth(302, 32)}";`, "src/pay.ts");
    expect(findings.length).toBe(1);
    expect(findings[0]!.classification).toBe("suspected-real");
  });

  test("example env file classified; low-entropy repeated key classified", () => {
    const env = scanText(`API_KEY=${synth(303, 30)}`, "anubis/.env.example");
    expect(env[0]!.classification).toBe("fixture-placeholder");
    const repeated = scanText(`const k = "sk-${"ab12".repeat(10)}";`, "src/a.ts");
    expect(repeated[0]!.classification).toBe("fixture-placeholder");
    expect(repeated[0]!.reason).toContain("entropy");
  });

  test("allowlist by fingerprint and by path, with reason; bare entry matches nothing", () => {
    const text = `const k = "${PLANTED.provider}";`;
    const fp = fingerprint(PLANTED.provider);
    const byFp = scanText(text, "src/a.ts", [{ fingerprint: fp, reason: "rotated fixture, director approved" }]);
    expect(byFp[0]!.classification).toBe("fixture-placeholder");
    expect(byFp[0]!.reason).toContain("allowlist: rotated fixture");
    const byPath = scanText(text, "fixtures/keys.ts", [{ pathIncludes: "fixtures/", reason: "fixture dir" }]);
    expect(byPath[0]!.classification).toBe("fixture-placeholder");
    const bare = scanText(text, "src/a.ts", [{ reason: "match everything attempt" }]);
    expect(bare[0]!.classification).toBe("suspected-real");
  });

  test("units: fingerprint stable/one-way shape, buckets, entropy", () => {
    expect(fingerprint("x")).toBe(fingerprint("x"));
    expect(fingerprint("x")).not.toBe(fingerprint("y"));
    expect(lengthBucket(5)).toBe("<16");
    expect(lengthBucket(40)).toBe("32-63");
    expect(entropy("aaaa")).toBe(0);
    expect(entropy(synth(401, 64))).toBeGreaterThan(4);
  });
});

function gitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-secret-scan-"));
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    expect(r.status).toBe(0);
    return r.stdout;
  };
  git("init", "-q");
  git("config", "user.email", "scan@test.invalid");
  git("config", "user.name", "Scan Test");
  return dir;
}
function commitAll(dir: string, message: string) {
  spawnSync("git", ["add", "-A"], { cwd: dir });
  const r = spawnSync("git", ["commit", "-qm", message], { cwd: dir, encoding: "utf8" });
  expect(r.status).toBe(0);
}

describe("secret scan: full history over a temp repo", () => {
  test("finds removed secrets, counts binary/oversized, redacted", () => {
    const dir = gitRepo();
    try {
      writeFileSync(join(dir, "config.ts"), `export const key = "${PLANTED.provider}";\n`);
      commitAll(dir, "add config");
      // Remove the secret, add binary + oversized blobs carrying copies.
      writeFileSync(join(dir, "config.ts"), "export const key = process.env.KEY;\n");
      writeFileSync(join(dir, "blob.bin"), Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(PLANTED.github)]));
      writeFileSync(join(dir, "big.txt"), "x".repeat(4096) + PLANTED.slack);
      commitAll(dir, "remove secret, add blobs");

      const report = scanHistory(dir, { maxBlobBytes: 2048 });
      expect(report.commitsScanned).toBe(2);
      expect(report.blobsSkippedBinary).toBe(1);
      expect(report.blobsSkippedOversized).toBe(1);
      expect(report.suspected).toBe(1);
      const f = report.findings.find((x) => x.classification === "suspected-real")!;
      expect(f.class).toBe("provider-key");
      expect(f.paths).toContain("config.ts");
      expect(f.lines).toEqual([1]);
      expect(f.commitCount).toBe(1); // introducing commit, even though removed at HEAD
      expectRedacted(JSON.stringify(report) + formatScanReport(report), Object.values(PLANTED));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("empty repo and non-repo are named, not crashes", () => {
    const dir = gitRepo();
    try {
      const report = scanHistory(dir);
      expect(report.emptyHistory).toBe(true);
      expect(report.findings).toEqual([]);
      expect(formatScanReport(report)).toContain("empty history");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(() => scanHistory(tmpdir())).toThrow(SecretScanError);
  });

  test("malformed git output is counted, never guessed", () => {
    const oid = "a".repeat(40);
    const git = (args: string[]) => {
      const ok = (s: string) => ({ status: 0, stdout: Buffer.from(s), stderr: "" });
      if (args[0] === "rev-parse" && args[1] === "--git-dir") return ok(".git\n");
      if (args[0] === "rev-parse") return ok("abc1234\n");
      if (args[0] === "rev-list" && args[1] === "--all" && !args.includes("--objects")) return ok(oid + "\n");
      if (args[0] === "log") return ok(`C ${oid}\nGARBAGE LINE\n:100644 100644 ${"0".repeat(40)} ${oid} A\tf.ts\n`);
      if (args[0] === "rev-list") return ok(`${oid} f.ts\nnot-an-oid line\n`);
      if (args[0] === "cat-file" && args[1] === "--batch-check") return ok(`${oid} blob 5\nweird\n`);
      if (args[0] === "cat-file") return ok("DESYNCED HEADER\nhello\n");
      return { status: 1, stdout: Buffer.alloc(0), stderr: "" };
    };
    const report = scanHistory("/tmp/fake", { git });
    expect(report.malformedLines).toBeGreaterThanOrEqual(3);
    expect(report.findings).toEqual([]);
  });
});

describe("secret scan: CLI", () => {
  test("scan-history exit codes + redacted JSON; usage errors exit 2", () => {
    const dir = gitRepo();
    try {
      writeFileSync(join(dir, "a.ts"), `const k = "${PLANTED.provider}";\n`);
      commitAll(dir, "plant");
      const bad = spawnSync(process.execPath, [CLI, "security", "scan-history", "--cwd", dir, "--json"], { encoding: "utf8" });
      expect(bad.status).toBe(1);
      const parsed = JSON.parse(bad.stdout);
      expect(parsed.suspected).toBe(1);
      expectRedacted(bad.stdout + bad.stderr, Object.values(PLANTED));

      writeFileSync(join(dir, "a.ts"), "const k = process.env.KEY;\n");
      commitAll(dir, "still in history");
      const stillBad = spawnSync(process.execPath, [CLI, "security", "scan-history", "--cwd", dir], { encoding: "utf8" });
      expect(stillBad.status).toBe(1); // history, not just HEAD

      const usage = spawnSync(process.execPath, [CLI, "security", "nope"], { encoding: "utf8" });
      expect(usage.status).toBe(2);
      const help = spawnSync(process.execPath, [CLI, "help", "security"], { encoding: "utf8" });
      expect(help.status).toBe(0);
      expect(help.stdout).toContain("scan-history");
      expect(help.stdout).toContain("redacted");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const clean = gitRepo();
    try {
      writeFileSync(join(clean, "a.ts"), "export const x = 1;\n");
      commitAll(clean, "clean");
      const ok = spawnSync(process.execPath, [CLI, "security", "scan-history", "--cwd", clean], { encoding: "utf8" });
      expect(ok.status).toBe(0);
      expect(ok.stdout).toContain("suspected-real 0");
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
  });
});
