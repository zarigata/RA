// W1-m: security/secret-scan entry null/hostile bounds.
// Planted values synthesised/concatenated, never literal.
import { describe, expect, test } from "bun:test";
import {
  scanText,
  scanHistory,
  formatScanReport,
  fingerprint,
  lengthBucket,
  entropy,
  placeholderReason,
  SecretScanError,
} from "../src/security/secret-scan.ts";

const synth = (seed: number, len: number) => {
  let s = seed >>> 0;
  let out = "";
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < len; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out += alpha[s % alpha.length];
  }
  return out;
};
const KEY = "sk-" + synth(77, 40);
const junk = [null, undefined, 123, {}, [], true] as never[];

describe("secret-scan entry bounds", () => {
  test("scalar entries deny-to-default / fail-safe, never raw-throw", () => {
    for (const j of junk) {
      expect(fingerprint(j)).toBe(fingerprint("" as never));
      expect(entropy(j)).toBe(0);
      // Junk value stays suspected (null), never placeholder.
      expect(placeholderReason(j, "x.ts")).toBeNull();
      expect(scanText(j, "x.ts")).toEqual([]);
    }
    expect(lengthBucket(NaN)).toBe("<16");
    expect(lengthBucket(Infinity)).toBe("<16");
    expect(lengthBucket("x" as never)).toBe("<16");
    expect(lengthBucket(40)).toBe("32-63");
    expect(placeholderReason(KEY, null as never)).toBeNull();
    // Valid behaviour unchanged.
    expect(fingerprint(KEY)).toHaveLength(12);
    expect(entropy("aaaa")).toBe(0);
    expect(entropy("ab")).toBe(1);
  });

  test("huge values: bounded analysis, marker beyond cap stays suspected", () => {
    const huge = "a-".repeat(2_000_000);
    expect(typeof placeholderReason(huge, "x.ts")).toBe("string"); // low-entropy/repeat within prefix
    const lateMarker = synth(9, 20_000) + "-example";
    expect(placeholderReason(lateMarker, "x.ts", "provider-key")).toBeNull();
    expect(entropy("ab".repeat(5_000_000))).toBeCloseTo(1, 5);
  });

  test("scanText allowlist junk/getters skipped, reason capped, valid entry still applies", () => {
    const hostile = [
      null,
      42,
      { get fingerprint() { throw new Error("boom"); }, reason: "r" },
      { pathIncludes: "x.ts", reason: "r".repeat(1_000_000) },
    ] as never[];
    const found = scanText(`const k="${KEY}";`, "x.ts", hostile);
    expect(found).toHaveLength(1);
    expect(found[0]!.classification).toBe("fixture-placeholder");
    expect(found[0]!.reason!.length).toBeLessThanOrEqual(2_048 + "allowlist: ".length);
    expect(scanText(`const k="${KEY}";`, 123 as never, {} as never)[0]!.classification).toBe("suspected-real");
    expect(scanText(`const k="${KEY}";`, "x.ts", [{ fingerprint: fingerprint(KEY), reason: "known fixture" }])[0]!.reason)
      .toBe("allowlist: known fixture");
  });

  test("repeated secret lines capped, deduped", () => {
    const text = Array(50_000).fill(`const k="${KEY}";`).join("\n");
    const found = scanText(text, "x.ts");
    expect(found).toHaveLength(1);
    expect(found[0]!.lines.length).toBe(1_000);
    expect(found[0]!.lines[0]).toBe(1);
  });

  test("scanHistory junk cwd/opts/git runner: named refusal or defaults, never fake-clean", () => {
    for (const j of junk) {
      expect(() => scanHistory(j)).toThrow(SecretScanError);
    }
    const emptyGit = (args: string[]) =>
      args[1] === "--git-dir"
        ? { status: 0, stdout: Buffer.from(".git\n"), stderr: "" }
        : { status: 0, stdout: Buffer.alloc(0), stderr: "" };
    // Junk opts fields fall back to defaults; injected git still used.
    const report = scanHistory("/tmp/fake", { git: emptyGit, maxBlobBytes: NaN, allowlist: "junk" } as never);
    expect(report.emptyHistory).toBe(true);
    expect(scanHistory("/tmp/fake", { git: emptyGit, maxBlobBytes: Infinity } as never).emptyHistory).toBe(true);
    // Throwing / junk-returning git runner: named refusal.
    expect(() => scanHistory("/tmp/fake", { git: () => { throw new Error("boom"); } })).toThrow(SecretScanError);
    expect(() => scanHistory("/tmp/fake", { git: (() => null) as never })).toThrow(SecretScanError);
    expect(() => scanHistory("/tmp/fake", { git: (() => ({ status: 0, stdout: 123, stderr: "" })) as never })).toThrow(SecretScanError);
    // Getter opts do not throw.
    const getterOpts = { git: emptyGit, get maxBlobBytes() { throw new Error("boom"); } };
    expect(scanHistory("/tmp/fake", getterOpts as never).emptyHistory).toBe(true);
  });

  test("formatScanReport getter-hostile report/findings/byClass never throws", () => {
    const hostile = {
      get findings() { throw new Error("boom"); },
      get repo() { throw new Error("boom"); },
      byClass: { get a() { throw new Error("boom"); } },
    };
    expect(formatScanReport(hostile as never)).toContain("secret scan");
    const hostileFinding = {
      repo: "r", head: null, commitsScanned: 1, blobsScanned: 1,
      blobsSkippedBinary: 0, blobsSkippedOversized: 0, malformedLines: 0,
      emptyHistory: false, suspected: 1, placeholders: 0, byClass: {},
      findings: [{ get classification() { throw new Error("boom"); }, commits: "junk", paths: null, lines: null }],
    };
    expect(formatScanReport(hostileFinding as never)).toContain("findings 1");
    expect(formatScanReport(null as never)).toContain("secret scan");
  });
});
