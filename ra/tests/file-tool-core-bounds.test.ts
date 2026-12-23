// file-tool-core-bounds.test.ts — W1-m: tools/index.ts file-tool
// core null/hostile-shape bounds. Hostile shapes must never throw
// raw and never grant (no coerced "null" writes, no truthy approval,
// no empty-cwd escape to the process cwd): unreadable = named
// refusal / empty / deny, only exact values grant. Normal behaviour
// pinned byte-identical. Local only — no model calls.

import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  safePath, toolRead, toolWrite, toolEdit, toolMultiEdit, toolApplyEdit,
  toolMove, toolOutline, toolDiagnose, toolLspNav, previewWrite,
  previewEdit, previewMultiEdit, previewApplyEdit, toolGlob, toolGrep,
  walkGlobFiles, formatRgGrepResult, listDir, toolTodo, listTodos,
  formatTodos, sniffImageMime, expandMentions, expandMentionsWithImages,
  validateUploadedImages,
} from "../src/tools/index.ts";

const N = null as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const getterCtx = (cwd: string, key: string) =>
  Object.defineProperty({ cwd }, key, { enumerable: true, get() { throw new Error("boom"); } }) as never;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function proj() {
  const cwd = mkdtempSync(join(tmpdir(), "ra-filetool-"));
  dirs.push(cwd);
  writeFileSync(join(cwd, "a.txt"), "hello null world\n");
  writeFileSync(join(cwd, ".env"), "SECRET=1\n");
  return { cwd, ctx: { cwd } as never, read: () => readFileSync(join(cwd, "a.txt"), "utf-8") };
}

describe("file-tool core bounds", () => {
  test("safePath: unreadable cwd/path is a named throw, empty cwd never resolves to process cwd", () => {
    const { cwd } = proj();
    expect(safePath(cwd, "a.txt")).toBe(join(cwd, "a.txt"));
    for (const [c, p] of [[N, "a.txt"], [cwd, N], [cwd, 123], [cwd, THROWER], ["", "a.txt"], ["   ", "a.txt"], [123, "a.txt"]] as never[][]) {
      expect(() => safePath(c as never, p as never)).toThrow(/unreadable/);
    }
    expect(() => safePath(cwd, "../escape.txt")).toThrow(/escapes project/);
  });

  test("read/outline/list: null ctx/path/dir refuse by name, normal read identical", async () => {
    const { cwd, ctx } = proj();
    expect(toolRead(ctx, "a.txt")).toBe("1|hello null world\n2|");
    expect(toolRead(N, "a.txt")).toContain("unreadable");
    expect(toolRead(ctx, N)).toContain("unreadable");
    expect(toolRead(getterCtx(cwd, "cwd2"), "a.txt")).toContain("hello");
    expect(toolRead(Object.defineProperty({}, "cwd", { get() { throw new Error("boom"); } }) as never, "a.txt")).toContain("unreadable");
    expect(toolOutline(ctx, N)).toContain("unreadable");
    expect(toolOutline(N, "a.txt")).toContain("unreadable");
    expect(listDir(ctx, N)).toContain("unreadable");
    expect(listDir(N)).toContain("unreadable");
    expect(listDir(ctx)).toContain("a.txt");
    expect(await toolDiagnose(N, "a.txt")).toContain("unreadable");
    expect(await toolDiagnose(ctx, N)).toContain("unreadable");
  });

  test("credential opt-in: only an array of strings grants; truthy sandbox shapes never throw or grant", () => {
    const { cwd } = proj();
    for (const allow of [1, "yes", true, { 0: ".env" }, [123], [THROWER]] as never[]) {
      const ctx = { cwd, sandbox: { allow_credential_paths: allow } } as never;
      expect(() => toolRead(ctx, ".env")).toThrow(/credential/);
    }
    expect(() => toolRead(getterCtx(cwd, "sandbox"), ".env")).toThrow(/credential/);
    expect(toolRead({ cwd, sandbox: { allow_credential_paths: [join(cwd, ".env")] } } as never, ".env")).toContain("SECRET");
  });

  test("capabilities getter throw denies instead of granting full tools", () => {
    const { cwd, read } = proj();
    expect(() => toolWrite(getterCtx(cwd, "capabilities"), "a.txt", "x")).toThrow(/not permitted/);
    expect(read()).toBe("hello null world\n");
  });

  test("write: non-string content refuses with no file; hostile accounting never throws after write", () => {
    const { cwd, ctx } = proj();
    for (const content of [N, 123, THROWER, ["x"], { trim: () => "x" }] as never[]) {
      expect(toolWrite(ctx, "b.txt", content)).toContain("unreadable");
      expect(existsSync(join(cwd, "b.txt"))).toBe(false);
    }
    expect(toolWrite(N, "b.txt", "hi")).toContain("unreadable");
    expect(toolWrite({ cwd, filesWritten: "x", mutations: "x" } as never, "b.txt", "hi")).toContain("Wrote b.txt");
    expect(toolWrite({ cwd, filesWritten: [join(cwd, "b.txt")], mutations: { count: "x" } } as never, "b.txt", "hi2")).toContain("Wrote");
    const mut = { count: 0 }; const fw: string[] = [];
    toolWrite({ cwd, mutations: mut, filesWritten: fw } as never, "c.txt", "hi");
    expect(mut.count).toBe(1); expect(fw).toEqual([join(cwd, "c.txt")]);
  });

  test("edit/multi/apply: coerced null never matches or writes; hostile ops refuse, file untouched", () => {
    const { ctx, read } = proj();
    expect(toolEdit(ctx, "a.txt", N, "X")).toContain("unreadable");
    expect(toolEdit(ctx, "a.txt", "hello", N)).toContain("unreadable");
    expect(toolEdit(ctx, "a.txt", "hello", "bye")).toBe("Edited a.txt");
    expect(read()).toBe("bye null world\n");
    for (const ops of [N, "ab", [N], [{ old: N, new: "Y" }], [{ old: "bye", new: N }], [{ old: "bye" }]] as never[]) {
      expect(toolMultiEdit(ctx, "a.txt", ops)).toContain("unreadable");
    }
    expect(read()).toBe("bye null world\n");
    expect(toolMultiEdit(ctx, "a.txt", [{ old: "bye", new: "hi" }])).toBe("Edited a.txt (1 edits)");
    expect(toolApplyEdit(ctx, "a.txt", "x", N)).toContain("unreadable");
    expect(toolApplyEdit(ctx, "a.txt", N, { editFormat: "search-replace" } as never)).toContain("unreadable");
    expect(toolApplyEdit(ctx, "a.txt", "x", { editFormat: 123 } as never)).toContain("unreadable");
  });

  test("hostile readFingerprints/baseline: mutation refuses by name, read still works", () => {
    const { cwd, read } = proj();
    for (const rf of ["x", {}, []] as never[]) {
      expect(toolWrite({ cwd, readFingerprints: rf } as never, "a.txt", "clobber")).toContain("unreadable");
      expect(toolRead({ cwd, readFingerprints: rf } as never, "a.txt")).toContain("hello");
    }
    expect(read()).toBe("hello null world\n");
    expect(toolWrite({ cwd, baseline: "x" } as never, "d.txt", "hi")).toContain("Wrote d.txt");
  });

  test("move: only exact-true destinationApproved grants; null opts refuse", () => {
    const { cwd, ctx } = proj();
    for (const opts of [N, {}, { destinationApproved: 1 }, { destinationApproved: "yes" }] as never[]) {
      expect(toolMove(ctx, "a.txt", "c.txt", opts)).toContain("Error:");
      expect(existsSync(join(cwd, "c.txt"))).toBe(false);
    }
    expect(toolMove(ctx, N, "c.txt", { destinationApproved: true })).toContain("unreadable");
    expect(toolMove(ctx, "a.txt", "c.txt", { destinationApproved: true })).toContain("Moved a.txt -> c.txt");
  });

  test("previews: hostile shapes are ok:false named errors, never throws or coerced diffs", () => {
    const { ctx } = proj();
    expect(previewWrite(ctx, "a.txt", N).ok).toBe(false);
    expect(previewWrite(N, "a.txt", "x").ok).toBe(false);
    expect(previewEdit(ctx, "a.txt", N, "X").ok).toBe(false);
    expect(previewEdit(ctx, "a.txt", "hello", N).ok).toBe(false);
    expect(previewMultiEdit(ctx, "a.txt", "ab" as never).ok).toBe(false);
    expect(previewMultiEdit(ctx, "a.txt", [N] as never).ok).toBe(false);
    expect(previewApplyEdit(ctx, "a.txt", "x", N).ok).toBe(false);
    const ok = previewEdit(ctx, "a.txt", "hello", "bye");
    expect(ok.ok && ok.newText).toBe("bye null world\n");
  });

  test("glob/grep/walk/formatRg: non-string patterns refuse, unreadable walk scans nothing", async () => {
    const { cwd, ctx } = proj();
    expect(await toolGlob(ctx, N)).toContain("unreadable");
    expect(await toolGlob(N, "*.txt")).toContain("unreadable");
    expect(await toolGlob(ctx, "*.txt")).toBe("a.txt");
    expect(await toolGrep(ctx, 123 as never)).toContain("unreadable");
    expect(await toolGrep(ctx, "hello", N)).toContain("unreadable");
    expect(await toolGrep(N, "hello")).toContain("unreadable");
    expect(walkGlobFiles(cwd, N)).toEqual({ files: [], scanned: 0, truncated: true, moreMatches: false });
    expect(walkGlobFiles("", "*.txt").files).toEqual([]);
    expect(walkGlobFiles(cwd, "*.txt", N).files).toEqual(["a.txt"]);
    expect(walkGlobFiles(cwd, "*.txt", { scanMax: "5" } as never).files).toEqual([]);
    expect(formatRgGrepResult(N)).toBe("(no matches)");
    expect(formatRgGrepResult("a.txt", N)).toBe("a.txt");
    expect(formatRgGrepResult("a.txt", { timedOut: "yes" } as never)).toBe("a.txt");
  });

  test("lsp: bogus kind / non-string symbol refuse by name", async () => {
    const { ctx } = proj();
    expect(await toolLspNav(ctx, "bogus" as never, "a.txt", "hello")).toContain("unreadable");
    expect(await toolLspNav(ctx, "definition", "a.txt", N)).toContain("unreadable");
    expect(await toolLspNav(ctx, "definition", "a.txt", "")).toContain("unreadable");
    expect(await toolLspNav(N, "definition", "a.txt", "hello")).toContain("unreadable");
  });

  test("todo: null command/ctx refuse; hostile stored/render shapes never throw or fake done", () => {
    const { cwd, ctx } = proj();
    expect(toolTodo(ctx, N)).toContain("unreadable");
    expect(toolTodo(N, "list")).toContain("unreadable");
    expect(listTodos(N)).toEqual([]);
    expect(toolTodo(ctx, "add first")).toContain("Added todo #1: first");
    expect(formatTodos(N)).toContain("no todos");
    expect(formatTodos("ab" as never)).toContain("no todos");
    const rendered = formatTodos([N, { id: 1, text: "x", done: "yes" }, { id: 2, text: THROWER, done: true }] as never);
    expect(rendered).toContain("#1 x");
    expect(rendered).not.toContain("☑ #1");
    expect(rendered).toContain("☑ #2");
    writeFileSync(join(cwd, ".ra", "todos.json"), JSON.stringify([null, { id: 5, text: "kept", done: "yes" }, "junk"]));
    expect(toolTodo(ctx, "list")).toContain("#5 kept");
    expect(toolTodo(ctx, "list")).not.toContain("[x] #5");
  });

  test("sniff/mentions/uploads: only real bytes grant; NaN alreadyAttached cannot exceed cap", () => {
    const { cwd } = proj();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(sniffImageMime(png)).toBe("image/png");
    expect(sniffImageMime(N)).toBeNull();
    expect(sniffImageMime([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0] as never)).toBeNull();
    expect(expandMentions(N, cwd)).toBe("");
    expect(expandMentions("@a.txt", N)).toBe("@a.txt");
    expect(expandMentionsWithImages(N, cwd)).toEqual({ text: "", images: [], attached: [], refused: [] });
    const b64 = Buffer.from(png).toString("base64");
    for (const already of [NaN, "x", -1, Infinity] as never[]) {
      expect(validateUploadedImages([{ name: "p.png", dataBase64: b64 }], already).images).toEqual([]);
    }
    expect(validateUploadedImages([{ name: "p.png", dataBase64: b64 }], 0).images.length).toBe(1);
  });
});
