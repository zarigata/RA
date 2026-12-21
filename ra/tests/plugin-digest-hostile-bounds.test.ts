// W1-m residual (2026-12-21): treeDigest checked its byte cap AFTER
// readFileSync loaded each member whole — a 300 MB member cost
// +293 MB RSS / 1.35 s before refusal on HEAD 3226692, a multi-GB
// member OOM'd at the pin/verify gate; a fifo root blocked on open.
// Fix: stat-first refusal, chunked hashing with in-flight budget,
// non-regular root + nesting caps, all named PluginDigestErrors.
// Digest values must be byte-identical to the pre-fix algorithm.
import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, truncateSync } from "node:fs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { treeDigest, PluginDigestError, DIGEST_MAX_DEPTH } from "../src/plugins/digest.ts";

let ROOT = "";
beforeAll(() => { ROOT = mkdtempSync(join(tmpdir(), "ra-digest-hostile-")); });
afterAll(() => { rmSync(ROOT, { recursive: true, force: true }); });

describe("treeDigest hostile bounds", () => {
  test("oversize member refused by name from stat, not after loading it", () => {
    const dir = join(ROOT, "big"); mkdirSync(dir, { recursive: true });
    const f = join(dir, "big.bin"); writeFileSync(f, ""); truncateSync(f, 300 * 1024 * 1024);
    const t0 = Date.now();
    expect(() => treeDigest(dir)).toThrow(/exceeds 67108864 bytes.*big\.bin/);
    expect(Date.now() - t0).toBeLessThan(1000); // pre-fix: ~1.35 s + 293 MB RSS
    expect(() => treeDigest(f)).toThrow(PluginDigestError); // single-file root too
  });

  test("multi-chunk file digest identical to whole-buffer algorithm", () => {
    const dir = join(ROOT, "chunks"); mkdirSync(dir, { recursive: true });
    const data = Buffer.alloc(200_001); // > 3 chunks, ragged tail
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) % 251;
    writeFileSync(join(dir, "a.bin"), data);
    writeFileSync(join(dir, "empty"), "");
    const inner = createHash("sha256").update(data).digest("hex");
    const emptyInner = createHash("sha256").update("").digest("hex");
    const expected = "sha256:" + createHash("sha256")
      .update(`a.bin\0${inner}\n`).update(`empty\0${emptyInner}\n`).digest("hex");
    const got = treeDigest(dir);
    expect(got.digest).toBe(expected);
    expect(got.bytes).toBe(200_001);
    expect(got.files).toBe(2);
  });

  test("exact-at-cap passes, cap+1 and cumulative overflow refuse named", () => {
    const dir = join(ROOT, "cap"); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a"), "x".repeat(60));
    writeFileSync(join(dir, "b"), "y".repeat(40));
    expect(treeDigest(dir, { maxBytes: 100 }).bytes).toBe(100);
    expect(() => treeDigest(dir, { maxBytes: 99 })).toThrow(/exceeds 99 bytes.*b/);
  });

  test("replaceRootFile bytes count against the cap before hashing", () => {
    const dir = join(ROOT, "repl"); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "plugin.json"), "{}");
    expect(() => treeDigest(dir, { maxBytes: 10, replaceRootFile: { name: "plugin.json", bytes: "x".repeat(50) } }))
      .toThrow(/exceeds 10 bytes.*plugin\.json/);
    expect(treeDigest(dir, { maxBytes: 50, replaceRootFile: { name: "plugin.json", bytes: "x".repeat(50) } }).bytes).toBe(50);
  });

  test("fifo root refused by name instead of blocking on open", () => {
    const fifo = join(ROOT, "pipe");
    try { execSync(`mkfifo ${JSON.stringify(fifo)}`); } catch { return; } // platform without mkfifo
    expect(() => treeDigest(fifo)).toThrow(/non-regular plugin root/);
  });

  test("nesting beyond cap refused by name; shallow tree unaffected", () => {
    let p = join(ROOT, "deep"); mkdirSync(p, { recursive: true });
    for (let i = 0; i < 10; i++) { p = join(p, "a"); mkdirSync(p); }
    writeFileSync(join(p, "f.txt"), "x");
    expect(() => treeDigest(join(ROOT, "deep"), { maxDepth: 4 })).toThrow(/nesting exceeds 4 levels/);
    expect(treeDigest(join(ROOT, "deep")).files).toBe(1);
    expect(DIGEST_MAX_DEPTH).toBeGreaterThanOrEqual(32);
  });
});
