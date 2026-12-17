// tests/board-undo.test.ts — P9 queue: Board undo wired up.
// Preview → one-time confirm token → restore exactly what was
// previewed; changed/expired/replayed/busy restores nothing; hostile
// manifests (traversal, absolute, symlink) refuse by name. All local
// fixtures — no models, no network, recorded lane only.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BoardUndoManager, UNDO_PREVIEW_FILE_CAP } from "../src/server/board-undo.ts";
import {
  checkpointContent,
  checkpointStoreDir,
  clearCheckpoints,
  listCheckpoints,
  restoreCheckpoint,
  restoreLatest,
  restoreLatestDetailed,
  snapshotFile,
  snapshotFiles,
} from "../src/server/checkpoint.ts";
import { AgentTreeStore, buildBoardState, handleBoardApi, renderBoard, type BoardState } from "../src/server/web.ts";
import type { BoardRunManager } from "../src/server/board-run.ts";

function project(): string {
  return mkdtempSync(join(tmpdir(), "ra-undo-"));
}

function cleanup(cwd: string): void {
  clearCheckpoints(cwd);
  rmSync(cwd, { recursive: true, force: true });
}

function write(cwd: string, rel: string, content: string | Buffer): void {
  mkdirSync(dirname(join(cwd, rel)), { recursive: true });
  writeFileSync(join(cwd, rel), content);
}

/** Hand-write a manifest (+ optional store files) — the hostile path. */
function forgeManifest(
  cwd: string,
  checkpoints: Array<{ id: string; ts?: number; files: string[]; absent?: string[] }>,
  store: Record<string, string> = {},
): void {
  const dir = checkpointStoreDir(cwd);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify(checkpoints.map((c) => ({ cwd, ts: c.ts ?? Date.now(), ...c })), null, 2),
  );
  for (const [rel, content] of Object.entries(store)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
}

function previewOk(mgr: BoardUndoManager) {
  const out = mgr.preview();
  if (!out.ok) throw new Error(`preview failed: ${out.error} ${out.message}`);
  return out.value;
}

describe("board undo preview", () => {
  test("per-file statuses with real line counts; mutates nothing", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "a\nb\nc\n");
      write(cwd, "same.txt", "unchanged\n");
      write(cwd, "gone.txt", "was here\n");
      snapshotFiles(cwd, ["a.txt", "same.txt", "gone.txt", "new.txt"], "before edit");
      write(cwd, "a.txt", "a\nB\nc\nd\n");
      write(cwd, "new.txt", "created\nlines\n");
      rmSync(join(cwd, "gone.txt"));
      const manifestBefore = readFileSync(join(checkpointStoreDir(cwd), "manifest.json"), "utf-8");
      const mgr = new BoardUndoManager({ cwd });
      const { preview, token } = previewOk(mgr);
      expect(token).toBeTruthy();
      expect(preview).not.toBeNull();
      const byFile = new Map(preview!.files.map((f) => [f.file, f]));
      expect(byFile.get("a.txt")?.status).toBe("restore");
      expect(byFile.get("a.txt")?.added).toBe(2);
      expect(byFile.get("a.txt")?.removed).toBe(1);
      expect(byFile.get("same.txt")?.status).toBe("matches");
      expect(byFile.get("gone.txt")?.status).toBe("restore");
      expect(byFile.get("gone.txt")?.plain).toContain("brings back");
      expect(byFile.get("new.txt")?.status).toBe("remove");
      expect(byFile.get("new.txt")?.added).toBe(2);
      expect(preview!.summary).toContain("will go back");
      expect(preview!.warning).toContain("will be lost");
      expect(preview!.warning).toContain("used up");
      expect(preview!.olderUndoPoints).toBe(0);
      // Preview mutates nothing: files + manifest byte-identical.
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("a\nB\nc\nd\n");
      expect(existsSync(join(cwd, "new.txt"))).toBe(true);
      expect(readFileSync(join(checkpointStoreDir(cwd), "manifest.json"), "utf-8")).toBe(manifestBefore);
      expect(listCheckpoints(cwd).length).toBe(1);
    } finally {
      cleanup(cwd);
    }
  });

  test("no checkpoint: honest teaching response, no token", () => {
    const cwd = project();
    try {
      const mgr = new BoardUndoManager({ cwd });
      const value = previewOk(mgr);
      expect(value.preview).toBeNull();
      expect(value.token).toBeUndefined();
      expect(value.message).toContain("nothing to undo yet");
    } finally {
      cleanup(cwd);
    }
  });

  test("missing saved copy is named, absent-and-gone already matches", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "current\n");
      forgeManifest(cwd, [{ id: "cp-forge1", files: ["a.txt"], absent: ["never.txt"] }]);
      const { preview } = previewOk(new BoardUndoManager({ cwd }));
      const byFile = new Map(preview!.files.map((f) => [f.file, f]));
      expect(byFile.get("a.txt")?.status).toBe("missing-snapshot");
      expect(byFile.get("a.txt")?.plain).toContain("saved copy is missing");
      expect(byFile.get("never.txt")?.status).toBe("matches");
    } finally {
      cleanup(cwd);
    }
  });

  test("binary files labelled, counts null, bytes round-trip on confirm", () => {
    const cwd = project();
    try {
      const original = Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02, 0xff]);
      write(cwd, "img.bin", original);
      snapshotFiles(cwd, ["img.bin"]);
      write(cwd, "img.bin", Buffer.from([0x00, 0x09, 0x09]));
      const mgr = new BoardUndoManager({ cwd });
      const { preview, token } = previewOk(mgr);
      expect(preview!.files[0]?.status).toBe("restore");
      expect(preview!.files[0]?.binary).toBe(true);
      expect(preview!.files[0]?.added).toBeNull();
      const out = mgr.confirm(token);
      expect(out.ok).toBe(true);
      expect(readFileSync(join(cwd, "img.bin")).equals(original)).toBe(true);
    } finally {
      cleanup(cwd);
    }
  });

  test("huge file: line counts labelled unavailable, still restorable", () => {
    const cwd = project();
    try {
      write(cwd, "big.txt", "x".repeat(600_000));
      snapshotFiles(cwd, ["big.txt"]);
      write(cwd, "big.txt", "y".repeat(600_000));
      const mgr = new BoardUndoManager({ cwd });
      const { preview, token } = previewOk(mgr);
      expect(preview!.files[0]?.status).toBe("restore");
      expect(preview!.files[0]?.added).toBeNull();
      expect(mgr.confirm(token).ok).toBe(true);
      expect(readFileSync(join(cwd, "big.txt"), "utf-8")[0]).toBe("x");
    } finally {
      cleanup(cwd);
    }
  });

  test("display cap labelled with honest totals", () => {
    const cwd = project();
    try {
      const files = Array.from({ length: UNDO_PREVIEW_FILE_CAP + 50 }, (_, i) => `f${i}.txt`);
      for (const f of files) write(cwd, f, "v1\n");
      snapshotFiles(cwd, files);
      for (const f of files) write(cwd, f, "v2\n");
      const { preview } = previewOk(new BoardUndoManager({ cwd }));
      expect(preview!.files.length).toBe(UNDO_PREVIEW_FILE_CAP);
      expect(preview!.totalFiles).toBe(UNDO_PREVIEW_FILE_CAP + 50);
      expect(preview!.omittedFiles).toBe(50);
      expect(preview!.counts.restore).toBe(UNDO_PREVIEW_FILE_CAP + 50);
    } finally {
      cleanup(cwd);
    }
  });

  test("absurd entry count refuses by name, points at the terminal", () => {
    const cwd = project();
    try {
      forgeManifest(cwd, [{ id: "cp-huge", files: Array.from({ length: 2001 }, (_, i) => `f${i}.txt`) }]);
      const out = new BoardUndoManager({ cwd }).preview();
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.status).toBe(422);
        expect(out.error).toBe("undo_too_large");
        expect(out.message).toContain("ra undo");
      }
    } finally {
      cleanup(cwd);
    }
  });
});

describe("board undo confirm contract", () => {
  test("confirm restores, removes created, consumes, next point remains", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "oldest\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "middle\n");
      snapshotFiles(cwd, ["a.txt", "created.txt"]);
      write(cwd, "a.txt", "newest\n");
      write(cwd, "created.txt", "oops\n");
      const mgr = new BoardUndoManager({ cwd });
      const first = previewOk(mgr);
      expect(first.preview!.olderUndoPoints).toBe(1);
      const out = mgr.confirm(first.token);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.restored).toEqual(["a.txt"]);
        expect(out.value.removed).toEqual(["created.txt"]);
        expect(out.value.remainingUndoPoints).toBe(1);
        expect(out.value.message).toContain("used up");
      }
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("middle\n");
      expect(existsSync(join(cwd, "created.txt"))).toBe(false);
      // Next undo point is the older one.
      const second = previewOk(mgr);
      expect(mgr.confirm(second.token).ok).toBe(true);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("oldest\n");
      expect(previewOk(mgr).preview).toBeNull();
    } finally {
      cleanup(cwd);
    }
  });

  test("token is one-time: replay and unknown refuse, nothing restored twice", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      const mgr = new BoardUndoManager({ cwd });
      const { token } = previewOk(mgr);
      expect(mgr.confirm(token).ok).toBe(true);
      write(cwd, "a.txt", "v3\n");
      const replay = mgr.confirm(token);
      expect(replay.ok).toBe(false);
      if (!replay.ok) expect(replay.status).toBe(404);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v3\n");
      const unknown = mgr.confirm("not-a-token");
      expect(unknown.ok).toBe(false);
      const missing = mgr.confirm(undefined);
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error).toBe("token_required");
    } finally {
      cleanup(cwd);
    }
  });

  test("expired token refuses 410 and restores nothing", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      let now = 1_000_000;
      const mgr = new BoardUndoManager({ cwd, now: () => now, tokenTtlMs: 60_000 });
      const { token } = previewOk(mgr);
      now += 61_000;
      const out = mgr.confirm(token);
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.status).toBe(410);
        expect(out.error).toBe("undo_expired");
      }
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v2\n");
      expect(listCheckpoints(cwd).length).toBe(1);
    } finally {
      cleanup(cwd);
    }
  });

  test("deny invalidates the token (Keep everything)", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      const mgr = new BoardUndoManager({ cwd });
      const { token } = previewOk(mgr);
      expect(mgr.deny(token)).toBe(true);
      expect(mgr.deny(token)).toBe(false);
      expect(mgr.confirm(token).ok).toBe(false);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v2\n");
    } finally {
      cleanup(cwd);
    }
  });

  test("file edited after preview: confirm refuses, nothing restored", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      write(cwd, "b.txt", "b1\n");
      snapshotFiles(cwd, ["a.txt", "b.txt"]);
      write(cwd, "a.txt", "v2\n");
      write(cwd, "b.txt", "b2\n");
      const mgr = new BoardUndoManager({ cwd });
      const { token } = previewOk(mgr);
      write(cwd, "a.txt", "v3 — edited after preview\n");
      const out = mgr.confirm(token);
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.status).toBe(409);
        expect(out.error).toBe("undo_changed");
      }
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toContain("v3");
      expect(readFileSync(join(cwd, "b.txt"), "utf-8")).toBe("b2\n");
      expect(listCheckpoints(cwd).length).toBe(1);
    } finally {
      cleanup(cwd);
    }
  });

  test("saved copy tampered after preview: confirm refuses", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      const cp = snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      const mgr = new BoardUndoManager({ cwd });
      const { token } = previewOk(mgr);
      writeFileSync(join(checkpointStoreDir(cwd), cp.id, "a.txt"), "tampered\n");
      const out = mgr.confirm(token);
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error).toBe("undo_changed");
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v2\n");
    } finally {
      cleanup(cwd);
    }
  });

  test("newer checkpoint after preview: stale refusal, nothing restored", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      const mgr = new BoardUndoManager({ cwd });
      const { token } = previewOk(mgr);
      snapshotFiles(cwd, ["a.txt"]); // a newer undo point appears
      const out = mgr.confirm(token);
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.status).toBe(409);
        expect(out.error).toBe("undo_stale");
      }
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v2\n");
      expect(listCheckpoints(cwd).length).toBe(2);
    } finally {
      cleanup(cwd);
    }
  });

  test("busy: preview and confirm refuse 409; approval kept for retry", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      let busy = false;
      const mgr = new BoardUndoManager({ cwd, busy: () => busy });
      const { token } = previewOk(mgr);
      busy = true;
      const busyPreview = mgr.preview();
      expect(busyPreview.ok).toBe(false);
      if (!busyPreview.ok) expect(busyPreview.status).toBe(409);
      const busyConfirm = mgr.confirm(token);
      expect(busyConfirm.ok).toBe(false);
      if (!busyConfirm.ok) expect(busyConfirm.error).toBe("undo_busy");
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v2\n");
      busy = false;
      expect(mgr.confirm(token).ok).toBe(true);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v1\n");
    } finally {
      cleanup(cwd);
    }
  });
});

describe("hostile manifest hardening (checkpoint.ts level, CLI covered)", () => {
  test("traversal / absolute / backslash entries refused by name, outside untouched", () => {
    const cwd = project();
    const outside = project();
    try {
      write(outside, "victim.txt", "do not touch\n");
      write(cwd, "ok.txt", "current\n");
      const escapeRel = `../${outside.split("/").pop()}/victim.txt`;
      forgeManifest(
        cwd,
        [{ id: "cp-hostile", files: ["ok.txt", escapeRel, "/etc/passwd", "..\\windows.txt", "a/../../b.txt"], absent: [escapeRel] }],
        { "cp-hostile/ok.txt": "saved\n" },
      );
      const mgr = new BoardUndoManager({ cwd });
      const { preview, token } = previewOk(mgr);
      const refused = preview!.files.filter((f) => f.status === "refused");
      expect(refused.length).toBe(4);
      for (const f of refused) expect(f.reason).toBeTruthy();
      const out = mgr.confirm(token);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.restored).toEqual(["ok.txt"]);
        expect(out.value.refused.length).toBe(4);
      }
      expect(readFileSync(join(cwd, "ok.txt"), "utf-8")).toBe("saved\n");
      expect(readFileSync(join(outside, "victim.txt"), "utf-8")).toBe("do not touch\n");
    } finally {
      cleanup(cwd);
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("hostile checkpoint id cannot aim store reads outside", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "current\n");
      forgeManifest(cwd, [{ id: "../../etc", files: ["a.txt"] }]);
      const { preview, token } = previewOk(new BoardUndoManager({ cwd }));
      expect(preview!.files[0]?.status).toBe("refused");
      const mgr = new BoardUndoManager({ cwd });
      const p2 = previewOk(mgr);
      const out = mgr.confirm(p2.token);
      expect(out.ok).toBe(true);
      if (out.ok) expect(out.value.restored).toEqual([]);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("current\n");
      expect(token).toBeTruthy();
    } finally {
      cleanup(cwd);
    }
  });

  test("symlinked target and symlinked directory refuse; link target untouched", () => {
    const cwd = project();
    const outside = project();
    try {
      write(outside, "secret.txt", "outside\n");
      write(cwd, "real.txt", "v1\n");
      snapshotFiles(cwd, ["real.txt", "link.txt", "dirlink/inner.txt"]);
      // After the save, link.txt becomes a symlink out of the project,
      // and dirlink a symlinked directory.
      symlinkSync(join(outside, "secret.txt"), join(cwd, "link.txt"));
      symlinkSync(outside, join(cwd, "dirlink"));
      write(cwd, "real.txt", "v2\n");
      const mgr = new BoardUndoManager({ cwd });
      const { preview, token } = previewOk(mgr);
      const byFile = new Map(preview!.files.map((f) => [f.file, f]));
      expect(byFile.get("link.txt")?.status).toBe("refused");
      expect(byFile.get("link.txt")?.reason).toContain("symbolic link");
      expect(byFile.get("dirlink/inner.txt")?.status).toBe("refused");
      const out = mgr.confirm(token);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.restored).toEqual(["real.txt"]);
        expect(out.value.removed).toEqual([]);
      }
      expect(readFileSync(join(outside, "secret.txt"), "utf-8")).toBe("outside\n");
      expect(existsSync(join(outside, "inner.txt"))).toBe(false);
    } finally {
      cleanup(cwd);
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("symlink inside the snapshot store refuses the read", () => {
    const cwd = project();
    const outside = project();
    try {
      write(outside, "planted.txt", "planted\n");
      write(cwd, "a.txt", "current\n");
      forgeManifest(cwd, [{ id: "cp-store", files: ["a.txt"] }]);
      mkdirSync(join(checkpointStoreDir(cwd), "cp-store"), { recursive: true });
      symlinkSync(join(outside, "planted.txt"), join(checkpointStoreDir(cwd), "cp-store", "a.txt"));
      const { preview } = previewOk(new BoardUndoManager({ cwd }));
      expect(preview!.files[0]?.status).toBe("refused");
      expect(preview!.files[0]?.reason).toContain("symbolic link");
    } finally {
      cleanup(cwd);
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("CLI restoreLatest: absent deleted, refused named in detailed report", () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt", "created.txt"]);
      write(cwd, "a.txt", "v2\n");
      write(cwd, "created.txt", "new\n");
      const done = restoreLatest(cwd);
      expect(done).toContain("a.txt");
      expect(done).toContain("created.txt");
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v1\n");
      expect(existsSync(join(cwd, "created.txt"))).toBe(false);
      forgeManifest(cwd, [{ id: "cp-x", files: ["../escape.txt"] }], {});
      const report = restoreLatestDetailed(cwd);
      expect(report.restored).toEqual([]);
      expect(report.refused[0]?.file).toBe("../escape.txt");
      expect(report.remaining).toBe(0);
    } finally {
      cleanup(cwd);
    }
  });

  test("restoreCheckpoint + snapshotFile + checkpointContent refuse unsafe paths", () => {
    const cwd = project();
    try {
      expect(snapshotFile(cwd, "../outside.txt")).toBeNull();
      expect(snapshotFile(cwd, "/etc/passwd")).toBeNull();
      write(cwd, "a.txt", "v1\n");
      const cp = snapshotFiles(cwd, ["a.txt", "../escape.txt"]);
      expect(cp.files).toEqual(["a.txt"]);
      expect(checkpointContent(cwd, "../../etc/passwd")).toBeNull();
      expect(checkpointContent(cwd, "a.txt")).toBe("v1\n");
      forgeManifest(cwd, [{ id: "cp-y", files: ["../escape.txt", "a.txt"] }], { "cp-y/a.txt": "saved\n" });
      write(cwd, "a.txt", "v2\n");
      const out = restoreCheckpoint(cwd, "cp-y");
      expect(out?.restored).toEqual(["a.txt"]);
      expect(out?.refused.length).toBe(1);
    } finally {
      cleanup(cwd);
    }
  });
});

describe("board undo API (handleBoardApi)", () => {
  const req = (path: string, body?: unknown) =>
    new Request(`http://127.0.0.1${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body ?? {}),
    });

  test("preview → confirm round-trip across fresh deps objects (daemon shape)", async () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      const previewRes = await handleBoardApi(req("/api/undo/preview"), new URL("http://127.0.0.1/api/undo/preview"), { cwd });
      expect(previewRes?.status).toBe(200);
      const previewBody = (await previewRes!.json()) as { ok: boolean; token: string; preview: { summary: string } };
      expect(previewBody.ok).toBe(true);
      expect(previewBody.preview.summary).toContain("will go back");
      // Extra path/cwd/checkpoint fields are ignored — token only.
      const confirmRes = await handleBoardApi(
        req("/api/undo", { token: previewBody.token, path: "/etc/passwd", cwd: "/etc", checkpointId: "cp-nope" }),
        new URL("http://127.0.0.1/api/undo"),
        { cwd },
      );
      expect(confirmRes?.status).toBe(200);
      const confirmBody = (await confirmRes!.json()) as { ok: boolean; result: { restored: string[] } };
      expect(confirmBody.result.restored).toEqual(["a.txt"]);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v1\n");
    } finally {
      cleanup(cwd);
    }
  });

  test("invalid JSON, missing token, unknown token, deny route", async () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      const bad = await handleBoardApi(req("/api/undo", "{nope"), new URL("http://127.0.0.1/api/undo"), { cwd });
      expect(bad?.status).toBe(400);
      expect(((await bad!.json()) as { error: string }).error).toBe("invalid_json");
      const missing = await handleBoardApi(req("/api/undo", {}), new URL("http://127.0.0.1/api/undo"), { cwd });
      expect(missing?.status).toBe(400);
      const unknown = await handleBoardApi(req("/api/undo", { token: "nope" }), new URL("http://127.0.0.1/api/undo"), { cwd });
      expect(unknown?.status).toBe(404);
      const previewRes = await handleBoardApi(req("/api/undo/preview"), new URL("http://127.0.0.1/api/undo/preview"), { cwd });
      const { token } = (await previewRes!.json()) as { token: string };
      const deny = await handleBoardApi(req("/api/undo/deny", { token }), new URL("http://127.0.0.1/api/undo/deny"), { cwd });
      expect(deny?.status).toBe(200);
      const after = await handleBoardApi(req("/api/undo", { token }), new URL("http://127.0.0.1/api/undo"), { cwd });
      expect(after?.status).toBe(404);
      expect(readFileSync(join(cwd, "a.txt"), "utf-8")).toBe("v2\n");
    } finally {
      cleanup(cwd);
    }
  });

  test("busy Board run manager refuses preview 409 in plain words", async () => {
    const cwd = project();
    try {
      write(cwd, "a.txt", "v1\n");
      snapshotFiles(cwd, ["a.txt"]);
      write(cwd, "a.txt", "v2\n");
      const busyRun = { busy: true } as unknown as BoardRunManager;
      const res = await handleBoardApi(req("/api/undo/preview"), new URL("http://127.0.0.1/api/undo/preview"), {
        cwd,
        boardRun: busyRun,
      });
      expect(res?.status).toBe(409);
      const body = (await res!.json()) as { error: string; message: string };
      expect(body.error).toBe("undo_busy");
      expect(body.message).toContain("Nothing was changed");
    } finally {
      cleanup(cwd);
    }
  });
});

describe("board undo render", () => {
  function controlledState(populated = false): BoardState {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
    state.intelligence = null;
    state.hybridBench = null;
    state.sessions = [];
    state.tree = [];
    state.moa = [];
    state.swarm = [];
    state.providers = { configured: [], rows: [] };
    state.workflowRuns = [];
    state.compare = null;
    state.compareError = null;
    state.tasks = [];
    state.checkpoints = populated
      ? [
          { id: "cp-newest", ts: Date.now(), files: ["index.html", "style.css"] },
          { id: "cp-older", ts: Date.now() - 60_000, files: ["index.html"] },
        ]
      : [];
    return state;
  }

  test("starter panel is wired: live preview body, plain words, no jargon", () => {
    const html = renderBoard(controlledState(true));
    const starter = html.slice(html.indexOf('id="starter-mode"'), html.indexOf('id="band"'));
    expect(starter).toContain('id="undo-panel"');
    expect(starter).toContain('aria-live="polite"');
    expect(starter).not.toContain("not wired up yet");
    expect(starter).toContain("nothing changes until you say yes");
    expect(starter.toLowerCase()).not.toContain("checkpoint");
    // Client contract: preview → Yes/Keep, token-only confirm, Esc.
    expect(html).toContain("apiFetch('/api/undo/preview'");
    expect(html).toContain("apiFetch('/api/undo'");
    expect(html).toContain("apiFetch('/api/undo/deny'");
    expect(html).toContain("Yes, undo it");
    expect(html).toContain("Keep everything");
    expect(html).toContain("Could not reach FeverBug on this computer");
  }, 30_000);

  test("starter empty state still teaches", () => {
    const html = renderBoard(controlledState(false));
    expect(html).toContain("There is nothing to undo yet");
  });

  test("advanced: latest checkpoint undoable, older view-only with reason", () => {
    const html = renderBoard(controlledState(true), { mode: "advanced" });
    expect(html).toContain("cp-newest");
    expect(html).toContain('class="btn undo-advanced-btn"');
    expect(html).toContain("Undo this checkpoint");
    expect(html).toContain('id="undo-advanced-panel"');
    expect(html).toContain("View/diff only — undo goes newest-first");
    // Exactly one undo affordance (the latest).
    expect(html.split("undo-advanced-btn").length - 1).toBeGreaterThanOrEqual(1);
    expect((html.match(/<button type="button" class="btn undo-advanced-btn"/g) ?? []).length).toBe(1);
  });

  test("palette carries Undo the last change", () => {
    const html = renderBoard(controlledState(true));
    expect(html).toContain("Undo the last change");
    expect(html).toContain('data-action="undo"');
  });
});

describe("board undo starter plain-words", () => {
  test("preview plainFile: name in folder, secret-looking hidden + counted, plain saved-when", () => {
    const cwd = project();
    try {
      write(cwd, "src/index.html", "<h1>v1</h1>\n");
      write(cwd, ".env", "FAKE=1\n");
      write(cwd, "config/api-token.txt", "fake\n");
      snapshotFiles(cwd, ["src/index.html", ".env", "config/api-token.txt"]);
      write(cwd, "src/index.html", "<h1>v2</h1>\n");
      const now = Date.now();
      const mgr = new BoardUndoManager({ cwd, now: () => now });
      const { preview } = previewOk(mgr);
      const byFile = new Map(preview!.files.map((f) => [f.file, f]));
      expect(byFile.get("src/index.html")?.plainFile).toBe("index.html in src");
      expect(byFile.get("src/index.html")?.privateFile).toBeUndefined();
      expect(byFile.get(".env")?.plainFile).toBe("a private file");
      expect(byFile.get(".env")?.privateFile).toBe(true);
      expect(byFile.get("config/api-token.txt")?.plainFile).toBe("a private file");
      expect(preview!.privateFileCount).toBe(2);
      expect(preview!.plainSavedWhen).toMatch(/^today at \d{1,2}:\d{2} (am|pm)$/);
      const plain = JSON.stringify(preview!.files.map((f) => [f.plainFile, f.plain, f.plainReason ?? ""]));
      expect(plain).not.toContain(".env");
      expect(plain).not.toContain("api-token");
      expect(plain).not.toContain("src/index.html");
    } finally {
      cleanup(cwd);
    }
  });

  test("refused hostile entries: plain label + plain reason, raw reason kept for advanced", () => {
    const cwd = project();
    try {
      forgeManifest(cwd, [{ id: "cp-hostile", files: ["../outside.txt", "/home/someone/.env", "dir\\win.txt"] }]);
      const { preview } = previewOk(new BoardUndoManager({ cwd }));
      for (const f of preview!.files) {
        expect(f.status).toBe("refused");
        expect(f.plain).toStartWith("will not be touched — ");
        expect(f.plainReason).toBeTruthy();
        expect(f.reason).toBeTruthy();
      }
      const plain = JSON.stringify(preview!.files.map((f) => [f.plainFile, f.plain]));
      expect(plain).not.toContain("someone");
      expect(plain).not.toContain(".env");
      expect(plain).not.toContain("..");
      expect(preview!.files.find((f) => f.file === "/home/someone/.env")?.plainFile).toBe("a private file");
      expect(preview!.files.find((f) => f.file === "../outside.txt")?.plainReason).toBe("it points outside this project");
      expect(preview!.files.find((f) => f.file === "dir\\win.txt")?.plainReason).toBe("the saved name uses Windows-style separators");
    } finally {
      cleanup(cwd);
    }
  });

  test("symlink refusal plain reason carries no path; binary plain text has no jargon", () => {
    const cwd = project();
    try {
      write(cwd, "real/pic.bin", Buffer.from([0, 1, 2, 0]));
      snapshotFiles(cwd, ["real/pic.bin", "linkdir/secret-notes.txt"]);
      write(cwd, "real/pic.bin", Buffer.from([0, 9, 9, 0]));
      mkdirSync(join(cwd, "elsewhere"), { recursive: true });
      write(cwd, "elsewhere/secret-notes.txt", "x\n");
      symlinkSync(join(cwd, "elsewhere"), join(cwd, "linkdir"));
      const { preview } = previewOk(new BoardUndoManager({ cwd }));
      const link = preview!.files.find((f) => f.file === "linkdir/secret-notes.txt");
      expect(link?.status).toBe("refused");
      expect(link?.plainReason).toBe("it passes through a shortcut link — undo never follows those");
      expect(link?.plain).not.toContain("linkdir");
      expect(link?.reason).toContain("symbolic link");
      const bin = preview!.files.find((f) => f.file === "real/pic.bin");
      expect(bin?.plain).toContain("not a text file");
      expect(bin?.plain).not.toContain("binary");
      expect(bin?.plainFile).toBe("pic.bin in real");
    } finally {
      cleanup(cwd);
    }
  });

  test("confirm result plain lists hide secret names; raw lists unchanged", () => {
    const cwd = project();
    try {
      write(cwd, "src/app.ts", "v1\n");
      write(cwd, ".env", "FAKE=1\n");
      snapshotFiles(cwd, ["src/app.ts", ".env", "created.txt"]);
      write(cwd, "src/app.ts", "v2\n");
      write(cwd, ".env", "FAKE=2\n");
      write(cwd, "created.txt", "new\n");
      const mgr = new BoardUndoManager({ cwd });
      const { token } = previewOk(mgr);
      const out = mgr.confirm(token);
      if (!out.ok) throw new Error(out.message);
      expect(out.value.restored).toContain(".env");
      expect(out.value.plainRestored).toContain("app.ts in src");
      expect(out.value.plainRestored).toContain("a private file");
      expect(out.value.plainRemoved).toEqual(["created.txt"]);
      expect(out.value.privateFileCount).toBe(1);
      const plain = JSON.stringify([out.value.plainRestored, out.value.plainRemoved, out.value.plainRefused]);
      expect(plain).not.toContain(".env");
      expect(plain).not.toContain("src/app.ts");
    } finally {
      cleanup(cwd);
    }
  });

  test("client: starter undo reads plain fields only, advanced keeps raw, warning both", () => {
    const state = buildBoardState(new AgentTreeStore(), Date.now(), "/tmp");
    const html = renderBoard(state);
    const slice = html.slice(html.indexOf("function undoCountsText"), html.indexOf("function openUndoPanel"));
    expect(slice).toContain("advanced ? f.file : (f.plainFile || 'a file')");
    expect(slice).toContain("p.plainSavedWhen");
    expect(slice).toContain("out.result.plainRestored");
    expect(slice).toContain("out.result.plainRefused");
    expect(slice).toContain("advanced ? (names || []) : (plainNames || [])");
    expect(slice).toContain("Careful: this undo point covers");
    expect(slice).toContain("'not a text file'");
    // Raw savedAt only on the advanced meta line.
    expect(slice).not.toContain("'Saved ' + undoWhen(p.savedAt)");
  }, 30_000);
});
