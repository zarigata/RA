// Append-store compaction parity (2026-12-26): provider-health.jsonl
// and hooks-audit.jsonl appended forever while readers only see a
// 1 MiB tail. Over cap the next append compacts semantics-preservingly
// (health: latest per provider/model; audit: newest reader-visible
// tail window), atomically, with plain-append fallback. Normal
// appends stay byte-identical.
import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  PROVIDER_HEALTH_COMPACT_BYTES,
  latestProviderHealth,
  recordProviderHealth,
} from "../src/provider-health.ts";
import { HOOK_AUDIT_COMPACT_BYTES, HookRuntime } from "../src/hooks/runtime.ts";
import { HOOK_AUDIT_TAIL_BYTES, loadHookAuditHistory } from "../src/hooks/audit-history.ts";
import type { HookDef } from "../src/hooks/types.ts";

describe("provider-health compaction", () => {
  test("over-cap store compacts to latest per provider/model, semantics preserved", () => {
    const dir = tmpTracker.dir("ra-health-compact-");
    const path = join(dir, "provider-health.jsonl");
    const filler = JSON.stringify({
      provider: "alpha", model: "m1", at: "2026-12-26T00:00:00.000Z",
      ok: true, source: "probe", detail: "x".repeat(2000),
    }) + "\n";
    const newestAlpha = JSON.stringify({
      provider: "alpha", model: "m1", at: "2026-12-26T01:00:00.000Z",
      ok: false, source: "probe", errorKind: "timeout",
    }) + "\n";
    writeFileSync(path, filler.repeat(1500) + newestAlpha);
    expect(statSync(path).size).toBeGreaterThan(PROVIDER_HEALTH_COMPACT_BYTES);
    recordProviderHealth(
      { provider: "beta", at: "2026-12-26T02:00:00.000Z", ok: true, source: "probe" },
      path,
    );
    expect(statSync(path).size).toBeLessThan(16 * 1024);
    const rows = latestProviderHealth(path, { now: Date.parse("2026-12-26T03:00:00.000Z") });
    expect(rows.map((r) => r.provider)).toEqual(["alpha", "beta"]);
    expect(rows[0]!.ok).toBe(false); // newest alpha wins, not the filler
    expect(rows[0]!.errorKind).toBe("timeout");
    expect(existsSync(`${path}.tmp-${process.pid}`)).toBe(false);
  });

  test("under-cap append is byte-identical plain append", () => {
    const dir = tmpTracker.dir("ra-health-append-");
    const path = join(dir, "provider-health.jsonl");
    recordProviderHealth({ provider: "alpha", at: "2026-12-26T00:00:00.000Z", ok: true, source: "manual" }, path);
    recordProviderHealth({ provider: "alpha", at: "2026-12-26T01:00:00.000Z", ok: false, source: "manual" }, path);
    const lines = readFileSync(path, "utf-8").trim().split("\n");
    expect(lines).toHaveLength(2); // history kept under cap
  });

  test("hostile over-cap content (corrupt lines, dup keys) still compacts and records", () => {
    const dir = tmpTracker.dir("ra-health-hostile-");
    const path = join(dir, "provider-health.jsonl");
    writeFileSync(path, "not json\n".repeat(300_000) + '{"provider":123}\n');
    expect(statSync(path).size).toBeGreaterThan(PROVIDER_HEALTH_COMPACT_BYTES);
    const rec = recordProviderHealth(
      { provider: "gamma", at: "2026-12-26T02:00:00.000Z", ok: true, source: "probe" },
      path,
    );
    expect(rec.provider).toBe("gamma");
    expect(latestProviderHealth(path).map((r) => r.provider)).toEqual(["gamma"]);
  });
});

describe("hooks-audit compaction", () => {
  async function fireOnce(dir: string, auditPath: string): Promise<void> {
    const script = join(dir, "allow.ts");
    writeFileSync(script, `await new Response(Bun.stdin.stream()).text();`);
    const def: HookDef = {
      name: "watcher", event: "PreToolUse", command: ["bun", script],
      timeoutMs: 5000, blocking: false, source: "test",
    };
    const rt = new HookRuntime([def], { sessionId: "compact-test", projectRoot: dir, auditPath });
    await rt.fire("PreToolUse", {
      tool: { name: "bash", inputSummary: "BASH echo hi", input: "BASH echo hi" },
    });
  }

  test("over-cap audit compacts to reader-visible tail + new firing", async () => {
    const dir = tmpTracker.dir("ra-audit-compact-");
    const auditPath = join(dir, "hooks-audit.jsonl");
    const old = JSON.stringify({
      at: "2026-12-26T00:00:00.000Z", sessionId: "old", hook: "old-rule",
      event: "PreToolUse", action: "block", reason: "y".repeat(1500),
    }) + "\n";
    const recent = JSON.stringify({
      at: "2026-12-26T01:00:00.000Z", sessionId: "recent", hook: "recent-rule",
      event: "PreToolUse", action: "shadow-block",
    }) + "\n";
    writeFileSync(auditPath, old.repeat(3000) + recent);
    expect(statSync(auditPath).size).toBeGreaterThan(HOOK_AUDIT_COMPACT_BYTES);
    await fireOnce(dir, auditPath);
    const size = statSync(auditPath).size;
    expect(size).toBeLessThanOrEqual(HOOK_AUDIT_TAIL_BYTES + 4096);
    const text = readFileSync(auditPath, "utf-8");
    expect(text).toContain("recent-rule"); // reader-visible tail kept
    expect(text).toContain("watcher"); // new firing recorded
    const history = loadHookAuditHistory(auditPath);
    expect(history.rules.map((r) => r.rule)).toContain("recent-rule");
    expect(existsSync(`${auditPath}.tmp-${process.pid}`)).toBe(false);
  });

  test("under-cap audit append keeps full history", async () => {
    const dir = tmpTracker.dir("ra-audit-append-");
    const auditPath = join(dir, "hooks-audit.jsonl");
    await fireOnce(dir, auditPath);
    await fireOnce(dir, auditPath);
    const lines = readFileSync(auditPath, "utf-8").trim().split("\n");
    expect(lines).toHaveLength(2);
  });
});

// Residual slice (loop 1746Z): experience-store + teams
// mailbox/mission.log were the remaining append-forever stores.
import { EXPERIENCE_COMPACT_BYTES, ExperienceStore } from "../src/experience-store.ts";
import {
  TEAM_MAILBOX_COMPACT_BYTES, TEAM_MAILBOX_TAIL_BYTES,
  TEAM_MISSION_LOG_COMPACT_BYTES, TEAM_MISSION_LOG_TAIL_BYTES, TeamBoard,
} from "../src/teams/board.ts";

const verifiedInput = (strategy: string) => ({
  problemCategory: "c", description: "d", rootCause: "r",
  successfulStrategy: strategy, verifiedSolution: "v", testProcedure: "t",
  modelUsed: "m", evidenceRefs: ["e1"],
  verification: { testsPassed: true, method: "command", detail: "ok" },
  provenance: { source: "test", taskSummary: "t", model: "m" },
});

describe("experience-store compaction", () => {
  test("over-cap event history compacts to folded records, semantics preserved on reload", () => {
    const dir = tmpTracker.dir("ra-exp-compact-");
    const path = join(dir, "experience.jsonl");
    const seed = new ExperienceStore(path);
    const first = seed.recordVerified(verifiedInput("s1")).record;
    const reinforce = JSON.stringify({
      type: "reinforce", id: first.id, at: "2026-12-26T00:00:00.000Z",
      evidenceRef: "x".repeat(100),
    }) + "\n";
    const recordLine = readFileSync(path, "utf-8");
    writeFileSync(path, recordLine + reinforce.repeat(120_000) + "corrupt line\n");
    expect(statSync(path).size).toBeGreaterThan(EXPERIENCE_COMPACT_BYTES);
    const store = new ExperienceStore(path);
    const second = store.recordVerified(verifiedInput("s2")).record;
    expect(statSync(path).size).toBeLessThan(16 * 1024);
    const reloaded = new ExperienceStore(path);
    expect(reloaded.list().map((r) => r.id).sort()).toEqual([first.id, second.id].sort());
    const folded = reloaded.get(first.id)!;
    expect(folded.reinforcements).toBe(120_000); // events folded, not lost
    expect(folded.confidence).toBe(0.99);
    expect(folded.evidenceRefs).toContain("x".repeat(100));
    expect(existsSync(`${path}.tmp-${process.pid}`)).toBe(false);
  });

  test("under-cap appends keep event history byte-identical", () => {
    const dir = tmpTracker.dir("ra-exp-append-");
    const path = join(dir, "experience.jsonl");
    const store = new ExperienceStore(path);
    store.recordVerified({ ...verifiedInput("s1"), fingerprint: "fp1" });
    const reinforced = store.recordVerified({ ...verifiedInput("s1"), fingerprint: "fp1" });
    expect(reinforced.reinforced).toBe(true);
    const lines = readFileSync(path, "utf-8").trim().split("\n");
    expect(lines).toHaveLength(2); // record + reinforce, no rewrite
    expect(JSON.parse(lines[1]!).type).toBe("reinforce");
  });

  test("over-read-cap (truncated) store never compacts — unseen history kept", () => {
    const dir = tmpTracker.dir("ra-exp-truncated-");
    const path = join(dir, "experience.jsonl");
    const seed = new ExperienceStore(path);
    const first = seed.recordVerified(verifiedInput("s1")).record;
    const reinforce = JSON.stringify({
      type: "reinforce", id: first.id, at: "2026-12-26T00:00:00.000Z",
      evidenceRef: "y".repeat(100),
    }) + "\n";
    // >32 MiB read cap: load folds only the tail, compaction must refuse.
    writeFileSync(path, readFileSync(path, "utf-8") + reinforce.repeat(200_000));
    const before = statSync(path).size;
    const store = new ExperienceStore(path);
    store.recordVerified(verifiedInput("s2"));
    expect(store.loadTruncated).toBe(true);
    expect(statSync(path).size).toBeGreaterThan(before); // plain append only
  });
});

describe("teams mailbox/mission compaction", () => {
  test("over-cap mailbox compacts to reader tail + new mail; mission log to its tail + new line", () => {
    const dir = tmpTracker.dir("ra-teams-compact-");
    const board = new TeamBoard("compactprobe", dir);
    const mail = JSON.stringify({ ts: "2026-12-26T00:00:00.000Z", from: "a", to: "b", text: "x".repeat(500) }) + "\n";
    const recent = JSON.stringify({ ts: "2026-12-26T01:00:00.000Z", from: "a", to: "b", text: "recent-marker" }) + "\n";
    writeFileSync(join(board.dir, "mailbox.jsonl"), mail.repeat(20_000) + recent);
    writeFileSync(join(board.dir, "mission.log"), ("2026-12-26T00:00:00.000Z " + "y".repeat(500) + "\n").repeat(20_000));
    expect(statSync(join(board.dir, "mailbox.jsonl")).size).toBeGreaterThan(TEAM_MAILBOX_COMPACT_BYTES);
    expect(statSync(join(board.dir, "mission.log")).size).toBeGreaterThan(TEAM_MISSION_LOG_COMPACT_BYTES);
    board.postMail("a", "b", "hello-newest");
    board.logMission("newest mission line");
    expect(statSync(join(board.dir, "mailbox.jsonl")).size).toBeLessThanOrEqual(TEAM_MAILBOX_TAIL_BYTES + 4096);
    expect(statSync(join(board.dir, "mission.log")).size).toBeLessThanOrEqual(TEAM_MISSION_LOG_TAIL_BYTES + 4096);
    const texts = board.readMail("b", 1000).map((m) => m.text);
    expect(texts).toContain("recent-marker");
    expect(texts[texts.length - 1]).toBe("hello-newest");
    expect(readFileSync(join(board.dir, "mission.log"), "utf-8")).toContain("newest mission line");
    expect(existsSync(join(board.dir, `mailbox.jsonl.tmp-${process.pid}`))).toBe(false);
  });

  test("under-cap mail/mission appends keep full history", () => {
    const dir = tmpTracker.dir("ra-teams-append-");
    const board = new TeamBoard("appendprobe", dir);
    board.postMail("a", "b", "one");
    board.postMail("a", "b", "two");
    board.logMission("first");
    board.logMission("second");
    expect(board.readMail("b").map((m) => m.text)).toEqual(["one", "two"]);
    const log = readFileSync(join(board.dir, "mission.log"), "utf-8");
    expect(log).toContain("first");
    expect(log).toContain("second");
  });
});
