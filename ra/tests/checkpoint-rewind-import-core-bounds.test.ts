import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  markCheckpoint, rewindSession, redoSession, importSession,
  importSessionWithReport, saveSession, sessionFileFor, deleteSession,
  snapshotCheckpointMarks, snapshotRedoStack, type Session,
} from "../src/server/session.ts";
import {
  checkpointStoreDir, safeCheckpointRel, checkpointTargetPath,
  checkpointSnapshotPath, checkpointDiffLineRefusal, snapshotFile,
  snapshotFiles, restoreCheckpoint, restoreLatest, listCheckpoints,
  clearCheckpoints, checkpointContentBounded,
} from "../src/server/checkpoint.ts";
import { parseForeignSession } from "../src/server/foreign-session.ts";
import { formatCheckpointFileList } from "../src/commands/index.ts";

// W1-m residual (2026-12-23): checkpoint/rewind/redo/import delegate
// cores read cwd/id/label/files/messages directly — null sessions,
// throwing getters and proxy stacks crashed mark/rewind/redo/import
// and every checkpoint core raw; NaN rewind named itself; 100k-char
// cwd/label/id persisted verbatim; clearCheckpoints aimed rmSync at
// a derived store; import fed unbounded text to JSON.parse and its
// error embedded the input (all proven live pre-fix). Offline.

const evil = (o: Record<string, unknown>, k: string) => {
  Object.defineProperty(o, k, { enumerable: true, get() { throw new Error("boom-" + k); } });
  return o;
};
const proxyArr = () => new Proxy([], { get() { throw new Error("proxy"); } });
const sess = (cwd: string): Session => ({
  id: `bounds-${Math.random().toString(36).slice(2, 8)}`, cwd, simpleMode: false, created: 0,
  messages: [
    { role: "user", content: "a", ts: 1 },
    { role: "assistant", content: "b", ts: 2 },
  ],
});

describe("checkpoint/rewind/redo/import core bounds", () => {
  test("checkpoint cores refuse hostile cwd/id/rel by name, normal identical", () => {
    expect(checkpointTargetPath(null as never, "a.txt").ok).toBe(false);
    expect(checkpointTargetPath("/tmp", "a".repeat(100_000)).ok).toBe(false);
    expect(checkpointTargetPath("/tmp", "a.txt")).toMatchObject({ ok: true, rel: "a.txt" });
    expect(checkpointSnapshotPath("/tmp", null as never, "a.txt").ok).toBe(false);
    expect(checkpointSnapshotPath("/tmp", "a".repeat(100_000), "a.txt").ok).toBe(false);
    expect(checkpointSnapshotPath("/tmp", "cp-1", "a.txt").ok).toBe(true);
    expect(safeCheckpointRel("a/".repeat(50_000) + "b").ok).toBe(false);
    expect(safeCheckpointRel("a/b.txt")).toEqual({ ok: true, rel: "a/b.txt" });
    expect(checkpointDiffLineRefusal(null as never, "x")).not.toBeNull();
    expect(checkpointDiffLineRefusal("a", "b")).toBeNull();
    expect(checkpointStoreDir(null as never)).toEndWith("default");
    expect(checkpointStoreDir("/" + "a".repeat(100_000)).length).toBeLessThan(400);
    expect(snapshotFile(null as never, "a.txt")).toBeNull();
    expect(listCheckpoints(null as never)).toEqual([]);
    expect(restoreLatest(null as never)).toEqual([]);
    expect(restoreCheckpoint("/tmp", null as never)).toBeNull();
    expect(checkpointContentBounded(null as never, "a.txt", NaN).ok).toBe(false);
    expect(() => clearCheckpoints(null as never)).not.toThrow();
  });

  test("snapshotFiles bounds proxy files + huge label, normal kept", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-cp-bounds-"));
    try {
      writeFileSync(join(cwd, "keep.txt"), "v1\n");
      expect(snapshotFiles(cwd, proxyArr() as never).files).toEqual([]);
      expect(snapshotFiles(cwd, null as never).files).toEqual([]);
      expect(snapshotFiles(cwd, [], "x".repeat(100_000)).label?.length).toBe(512);
      const cp = snapshotFiles(cwd, ["keep.txt", "gone.txt"], "normal");
      expect(cp.files).toEqual(["keep.txt"]);
      expect(cp.absent).toEqual(["gone.txt"]);
      expect(cp.label).toBe("normal");
      expect(snapshotFiles(null as never, ["keep.txt"]).files).toEqual([]);
    } finally {
      clearCheckpoints(cwd);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("mark/rewind degrade hostile sessions; normal round-trip identical", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-rw-bounds-"));
    const s = sess(cwd);
    try {
      writeFileSync(join(cwd, "keep.txt"), "v1\n");
      await expect(markCheckpoint(null as never, [])).rejects.toThrow("no session to mark");
      s.messages = s.messages.slice(0, 1);
      const mark = await markCheckpoint(s, ["keep.txt"], "x".repeat(100_000));
      expect(mark.label?.length).toBe(512);
      expect(mark.messageIndex).toBe(1);
      s.messages.push({ role: "assistant", content: "b", ts: 2 });
      writeFileSync(join(cwd, "keep.txt"), "v2\n");
      await expect(rewindSession(s, NaN)).rejects.toThrow("finite message index");
      await expect(rewindSession(null as never, 0)).rejects.toThrow("finite message index");
      await expect(rewindSession(evil({ ...sess(cwd) }, "checkpoints") as never, 1))
        .rejects.toThrow("no checkpoint");
      await expect(rewindSession({ ...sess(cwd), checkpoints: proxyArr() } as never, 1))
        .rejects.toThrow("no checkpoint");
      const rw = await rewindSession(s, 1);
      expect(rw.messagesRemoved).toBe(1);
      expect(readFileSync(join(cwd, "keep.txt"), "utf-8")).toBe("v1\n");
      const redo = await redoSession(s);
      expect(redo?.messagesRestored).toBe(1);
      expect(readFileSync(join(cwd, "keep.txt"), "utf-8")).toBe("v2\n");
      expect(s.messages.map((m) => m.content)).toEqual(["a", "b"]);
    } finally {
      deleteSession(s.id);
      clearCheckpoints(cwd);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("redo never wedges on hostile stack entries", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-redo-bounds-"));
    try {
      expect(await redoSession(null as never)).toBeNull();
      expect(await redoSession(evil({ ...sess(cwd) }, "redoStack") as never)).toBeNull();
      expect(await redoSession({ ...sess(cwd), redoStack: proxyArr() } as never)).toBeNull();
      const wedged = { ...sess(cwd), redoStack: [null, evil({ checkpointId: "cp-1" }, "messages")] } as never;
      expect(await redoSession(wedged)).toBeNull();
      expect((wedged as Session).redoStack).toEqual([]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("mark/redo snapshots cap id/label and drop hostile entries", () => {
    expect(snapshotCheckpointMarks(proxyArr())).toEqual([]);
    expect(snapshotCheckpointMarks([
      { checkpointId: "cp-1", messageIndex: 1, ts: 1, label: "x".repeat(1000) },
      { checkpointId: "a".repeat(1000), messageIndex: 1, ts: 1 },
      evil({ messageIndex: 1 }, "checkpointId"),
      { checkpointId: "cp-2", messageIndex: NaN, ts: 1 },
    ])).toEqual([{ checkpointId: "cp-1", messageIndex: 1, ts: 1, label: "x".repeat(512) }]);
    expect(snapshotRedoStack([{ checkpointId: "cp-1", ts: 1, messages: [{ role: "user", content: "a", ts: 1 }] }]))
      .toHaveLength(1);
    expect(snapshotRedoStack(proxyArr())).toEqual([]);
  });

  test("import refuses non-string/oversize by name, error echo capped", async () => {
    expect(() => importSession(null as never, "/tmp")).toThrow("no import text");
    expect(() => importSession(42 as never, "/tmp")).toThrow("no import text");
    expect(() => importSession("x".repeat(40_000_000), "/tmp")).toThrow("too large");
    await expect(importSessionWithReport(null as never, "/tmp")).rejects.toThrow("no import text");
    let msg = "";
    try { importSession("x".repeat(100_000), "/tmp"); } catch (e) { msg = String((e as Error).message); }
    expect(msg.length).toBeLessThan(500);
    expect(parseForeignSession(null as never, "/tmp")).toBeNull();
    expect(parseForeignSession("x".repeat(40_000_000), "/tmp")).toBeNull();
  });

  test("saveSession plain-rebuilds hostile sessions, no proto persistence", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ra-save-bounds-"));
    const s = sess(cwd);
    try {
      const hostile = evil({ ...s, ["__proto__"]: { polluted: true } }, "checkpoints") as never;
      expect(() => saveSession(hostile)).not.toThrow();
      const raw = readFileSync(sessionFileFor(s), "utf-8");
      expect(raw).not.toContain("polluted");
      expect(JSON.parse(raw).messages).toHaveLength(2);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(() => saveSession(null as never)).not.toThrow();
    } finally {
      deleteSession(s.id);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("checkpoint file list degrades proxy lists, normal identical", () => {
    expect(formatCheckpointFileList(proxyArr())).toContain("No checkpoints yet");
    expect(formatCheckpointFileList(["a.txt"])).toContain("a.txt  (/diff a.txt)");
    expect(formatCheckpointFileList(null)).toContain("No checkpoints yet");
  });
});
