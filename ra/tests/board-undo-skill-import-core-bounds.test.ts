import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoardUndoManager, plainUndoReason } from "../src/server/board-undo.ts";
import { clearCheckpoints, snapshotFiles } from "../src/server/checkpoint.ts";
import {
  fetchSkillFromUrl, importSkill, importSkillFromUrl, installSkillMdBytes,
  isSkillImportUrl, probeSkillCollision, redactSkillUrl, SkillImportError,
  skillImportTargetDir, validateSkillMdBytes,
} from "../src/skills-import.ts";

// W1-m residual (2026-12-23): board-undo/skill-import delegate cores
// read opts/args directly — null opts + throwing getters crashed
// raw, non-function/throwing busy crashed preview, Infinity ttl
// never expired, 100k reasons/labels/sources echoed whole (source
// persisted in provenance), traversal names escaped the skills dir
// via skillImportTargetDir, string warnings spread char-by-char,
// hostile fetcher responses crashed raw (all proven live pre-fix).
// Offline; mocked fetcher only, no network.

const evil = (o: Record<string, unknown>, k: string) => {
  Object.defineProperty(o, k, { enumerable: true, get() { throw new Error("boom-" + k); } });
  return o;
};
const MD = "---\nname: ok-skill\ndescription: does a thing\n---\nbody\n";
const okFetcher = async () => ({
  status: 200,
  headers: { get: () => null },
  body: (async function* () { yield new TextEncoder().encode(MD); })(),
});

describe("board-undo/skill-import core bounds", () => {
  test("plainUndoReason bounds null/hostile/huge, normal identical", () => {
    expect(plainUndoReason(null as never)).toContain("not a plain file name");
    expect(plainUndoReason("x".repeat(100_000)).length).toBeLessThanOrEqual(512);
    expect(plainUndoReason("path climbs out of the project (..)")).toBe("it points outside this project");
  });

  test("manager snapshots hostile opts; busy fails closed; ttl bounded", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-undo-bounds-"));
    try {
      writeFileSync(join(cwd, "a.txt"), "v1\n");
      snapshotFiles(cwd, ["a.txt"], "before");
      writeFileSync(join(cwd, "a.txt"), "v2\n");
      expect(new BoardUndoManager(null as never).preview().ok).toBe(true);
      expect(new BoardUndoManager(evil({}, "cwd") as never).preview().ok).toBe(true);
      const busyThrow = new BoardUndoManager({ cwd, busy: () => { throw new Error("x"); } });
      expect(busyThrow.preview()).toMatchObject({ ok: false, status: 409 });
      const busyBad = new BoardUndoManager({ cwd, busy: "yes" as never });
      expect(busyBad.preview().ok).toBe(true);
      const inf = new BoardUndoManager({ cwd, tokenTtlMs: Infinity, now: () => 1_000_000 });
      const out = inf.preview();
      if (!out.ok) throw new Error("preview failed");
      expect(out.value.expiresAt).toBe(1_000_000 + 600_000);
      const nanNow = new BoardUndoManager({ cwd, now: () => NaN });
      expect(nanNow.preview().ok).toBe(true);
      expect(nanNow.confirm("x".repeat(100_000))).toMatchObject({ ok: false, status: 400 });
      expect(nanNow.deny(null as never)).toBe(false);
      // Normal round-trip identical.
      const mgr = new BoardUndoManager({ cwd });
      const p = mgr.preview();
      if (!p.ok || !p.value.token) throw new Error("no token");
      expect(mgr.confirm(p.value.token).ok).toBe(true);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v1\n");
    } finally {
      clearCheckpoints(cwd);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("importSkill refuses hostile source/opts by name, echo capped", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-si-bounds-"));
    try {
      for (const bad of [null, "", "x".repeat(100_000), "a\0b"]) {
        try {
          importSkill(bad as never, null as never);
          throw new Error("should refuse");
        } catch (e) {
          expect(e).toBeInstanceOf(SkillImportError);
          expect((e as Error).message.length).toBeLessThan(300);
        }
      }
      expect(() => importSkill("nope", evil({}, "cwd") as never)).toThrow(SkillImportError);
      expect(() => importSkill("nope", { cwd: null as never })).toThrow(SkillImportError);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("targetDir/probe never traverse; normal identical", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-si-bounds-"));
    try {
      const parent = join(cwd, ".ra", "skills");
      expect(skillImportTargetDir("../../etc", cwd, { home: cwd })).toBe(join(parent, ".invalid-skill-name"));
      expect(skillImportTargetDir("a".repeat(100_000), cwd, { home: cwd })).toBe(join(parent, ".invalid-skill-name"));
      expect(skillImportTargetDir("ok-skill", cwd, { home: cwd })).toBe(join(parent, "ok-skill"));
      expect(skillImportTargetDir(null as never, null as never, null as never)).toEndWith(".invalid-skill-name");
      const probe = probeSkillCollision("../../etc", cwd, { home: cwd });
      expect(probe.collision).toBe(true);
      expect(probe.targetDir).toBe(join(parent, ".invalid-skill-name"));
      expect(probeSkillCollision("ok-skill", cwd, null as never).name).toBe("ok-skill");
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("validate/install bytes bound hostile shapes; normal identical", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-si-bounds-"));
    try {
      expect(() => validateSkillMdBytes(null as never, "lbl")).toThrow(SkillImportError);
      expect(() => validateSkillMdBytes("hi" as never, "lbl")).toThrow(/malformed bytes/);
      try {
        validateSkillMdBytes(Buffer.from("hi"), "y".repeat(100_000));
        throw new Error("should refuse");
      } catch (e) { expect((e as Error).message.length).toBeLessThan(600); }
      expect(validateSkillMdBytes(Buffer.from(MD), "lbl").name).toBe("ok-skill");
      expect(() => installSkillMdBytes(null as never)).toThrow(SkillImportError);
      const res = installSkillMdBytes({
        data: Buffer.from(MD), source: "s".repeat(100_000), sourceKind: "paste",
        warnings: "nope" as never, cwd, opts: { home: cwd, now: (() => { throw new Error("clock"); }) as never },
      });
      expect(res.source.length).toBeLessThanOrEqual(4097);
      expect(res.warnings.every((w) => w.length > 1)).toBe(true);
      const manifest = readFileSync(join(cwd, ".ra", "skills", "ok-skill", ".ra-import.json"), "utf-8");
      expect(manifest.length).toBeLessThan(6000);
      expect(existsSync(res.installedPath)).toBe(true);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });

  test("isUrl/redact bound hostile shapes; normal identical", () => {
    expect(isSkillImportUrl(null as never)).toBe(false);
    expect(isSkillImportUrl({ toString() { throw new Error("ts"); } } as never)).toBe(false);
    expect(isSkillImportUrl("https://h.example/SKILL.md")).toBe(true);
    expect(redactSkillUrl(null as never)).toBe("(redacted url)");
    expect(redactSkillUrl(evil({}, "href") as never)).toBe("(redacted url)");
    expect(redactSkillUrl(new URL("https://u:p@h.example/a?x=1#s"))).toBe("https://h.example/a?redacted#redacted");
  });

  test("fetch bounds hostile fetcher/responses; normal identical", async () => {
    const url = "https://h.example/SKILL.md";
    await expect(fetchSkillFromUrl(url, { fetcher: "x" as never })).rejects.toThrow(SkillImportError);
    await expect(fetchSkillFromUrl("x".repeat(100_000), { fetcher: okFetcher as never })).rejects.toThrow(SkillImportError);
    await expect(fetchSkillFromUrl(url, { fetcher: (async () => null) as never })).rejects.toThrow(/malformed response/);
    await expect(fetchSkillFromUrl(url, { fetcher: (async () => evil({}, "status")) as never })).rejects.toThrow(/malformed response/);
    await expect(fetchSkillFromUrl(url, {
      fetcher: (async () => ({ status: 301, headers: null, body: null })) as never,
    })).rejects.toThrow(/no Location/);
    await expect(fetchSkillFromUrl(url, {
      fetcher: (async () => ({ status: 200, headers: { get: () => null }, body: {} })) as never,
    })).rejects.toThrow(/no usable body/);
    await expect(fetchSkillFromUrl(url, {
      fetcher: (async () => ({
        status: 200, headers: { get: () => null },
        body: { [Symbol.asyncIterator]() { throw new Error("iterboom"); } },
      })) as never,
    })).rejects.toThrow(/malformed body/);
    const fetched = await fetchSkillFromUrl(url, { fetcher: okFetcher as never });
    expect(fetched.name).toBe("ok-skill");
  });

  test("importFromUrl bounds callbacks; normal identical", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-si-bounds-"));
    try {
      await expect(importSkillFromUrl("https://h.example/SKILL.md", {
        cwd, home: cwd, yes: true, fetcher: okFetcher as never,
        onPlan: () => { throw new Error("planboom"); },
      })).rejects.toThrow(/showing the import plan failed/);
      expect(existsSync(join(cwd, ".ra", "skills", "ok-skill"))).toBe(false);
      await expect(importSkillFromUrl("https://h.example/SKILL.md", {
        cwd, home: cwd, isTTY: true, fetcher: okFetcher as never,
        confirm: () => { throw new Error("confirmboom"); },
      })).rejects.toThrow(/confirmation failed/);
      const res = await importSkillFromUrl("https://h.example/SKILL.md", {
        cwd, home: cwd, yes: true, fetcher: okFetcher as never,
      });
      expect(res.name).toBe("ok-skill");
      expect(existsSync(res.installedPath)).toBe(true);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });
});
