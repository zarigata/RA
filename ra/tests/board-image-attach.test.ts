// tests/board-image-attach.test.ts — W1-M4 residual (2026-12-18):
// Board composer attach button/picker (+ drag/drop + paste). Uploaded
// images ride POST /api/run {attachments:[{name,dataBase64}]} and are
// validated by the SAME seam as @mention attach (magic-byte sniff,
// 4-per-turn / 5 MiB caps shared with mentions, refusal-by-name,
// placeholder text only in prompt/history). Client-declared mime is
// never trusted. Scripted executors only — recorded lane, no paid runs.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateUploadedImages, MAX_IMAGE_BYTES, MAX_ATTACHED_IMAGES } from "../src/tools/index.ts";
import { BoardRunManager, type BoardRunExecutor } from "../src/server/board-run.ts";
import { handleRunApi, renderBoard, buildBoardState, AgentTreeStore, CLIENT_JS, BOARD_CSS } from "../src/server/web.ts";
import { requestBodyCap } from "../src/server/daemon.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body")]);
const PNG2 = Buffer.concat([PNG, Buffer.from("-two")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpeg-body")]);
const b64 = (b: Buffer) => b.toString("base64");

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ra-board-img-"));
  writeFileSync(join(dir, "shot.png"), PNG);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("validateUploadedImages (shared attach seam)", () => {
  test("valid png/jpeg attach; sniffed mime wins over client claim + name", () => {
    const r = validateUploadedImages([
      { name: "photo.jpg", mime: "image/gif", dataBase64: b64(PNG) },
      { name: "scan.png", dataBase64: b64(JPEG) },
    ]);
    expect(r.images.map((i) => i.mime)).toEqual(["image/png", "image/jpeg"]);
    expect(r.attached).toEqual(["photo.jpg", "scan.png"]);
    expect(r.refused).toEqual([]);
    expect(r.placeholders.join("\n")).toContain("[image attached: photo.jpg (image/png,");
  });

  test("hostile: empty, fake, svg/bmp name, bad base64, non-object refused by name", () => {
    const r = validateUploadedImages([
      { name: "empty.png", dataBase64: "" },
      { name: "fake.png", dataBase64: b64(Buffer.from("not an image at all")) },
      { name: "logo.svg", dataBase64: b64(PNG) },
      { name: "old.bmp", dataBase64: b64(PNG2) },
      { name: "junk.png", dataBase64: "!!!not-base64!!!" },
      "nope",
      null,
    ]);
    expect(r.images).toHaveLength(0);
    const refused = r.refused.join(" | ");
    for (const n of ["empty.png", "fake.png", "logo.svg", "old.bmp", "junk.png"]) expect(refused).toContain(n);
    expect(r.placeholders.join("\n")).toContain("[image not attached: fake.png");
  });

  test("unnamed valid picture attaches under a plain fallback name (paste path)", () => {
    const r = validateUploadedImages([{ dataBase64: b64(PNG) }]);
    expect(r.images).toHaveLength(1);
    expect(r.attached).toEqual(["picture"]);
  });

  test("oversize refused before/after decode; count cap shared with mentions", () => {
    const huge = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]);
    const r = validateUploadedImages([{ name: "huge.png", dataBase64: b64(huge) }]);
    expect(r.images).toHaveLength(0);
    expect(r.refused.join(" ")).toContain("huge.png");
    expect(r.refused.join(" ")).toContain("attachment cap");
    // 3 already attached via @mention -> only 1 upload slot left.
    const many = validateUploadedImages(
      [1, 2, 3].map((n) => ({ name: `p${n}.png`, dataBase64: b64(Buffer.concat([PNG, Buffer.from(String(n))])) })),
      MAX_ATTACHED_IMAGES - 1,
    );
    expect(many.images).toHaveLength(1);
    expect(many.refused.join(" ")).toContain("p2.png");
    expect(many.refused.join(" ")).toContain(`at most ${MAX_ATTACHED_IMAGES} images per turn`);
  });

  test("double-attach of identical bytes refused; name is basename-only, capped, control-stripped", () => {
    const r = validateUploadedImages([
      { name: "../../etc/passwd.png", dataBase64: b64(PNG) },
      { name: "copy.png", dataBase64: b64(PNG) },
      { name: "a\u0007b\u001b[31m.png", dataBase64: b64(PNG2) },
    ]);
    expect(r.images).toHaveLength(2);
    expect(r.attached[0]).toBe("passwd.png");
    expect(r.refused.join(" ")).toContain("copy.png");
    expect(r.refused.join(" ")).toContain("already attached");
    expect(r.attached.join(" ")).not.toContain("\u0007");
    expect(r.attached.join(" ")).not.toContain("..");
  });

  test("non-array / absent attachments are an honest empty result, never a throw", () => {
    for (const raw of [undefined, null, "x", 42, {}]) {
      const r = validateUploadedImages(raw as never);
      expect(r.images).toEqual([]);
      expect(r.attached).toEqual([]);
    }
  });
});

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error("until() timed out");
    await tick(5);
  }
}
function boardManager(executor: BoardRunExecutor) {
  const recorded: Array<[string, string]> = [];
  const m = new BoardRunManager({
    cwd: dir, executor,
    recordSession: (role, content) => recorded.push([role, content]),
    cancelActive: () => true,
  });
  return { m, recorded };
}
const runReq = (body: unknown) => new Request("http://127.0.0.1/api/run", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

describe("POST /api/run attachments", () => {
  test("picker image attaches: executor images + placeholder, snapshot names it, record keeps words only", async () => {
    let seen: { prompt: string; images?: Array<{ mime: string; dataBase64: string }> } | null = null;
    const { m, recorded } = boardManager(async (ctx) => { seen = ctx as never; return { summary: "Saw it.", filesWritten: [] }; });
    const res = await handleRunApi(runReq({
      prompt: "what is wrong in this screenshot?",
      attachments: [{ name: "screen.png", mime: "image/png", dataBase64: b64(PNG) }],
    }), { boardRun: m, cwd: dir });
    expect(res.status).toBe(202);
    await until(() => m.snapshot().status === "done");
    expect(seen!.images).toEqual([{ mime: "image/png", dataBase64: b64(PNG) }]);
    expect(seen!.prompt).toContain("[image attached: screen.png");
    expect(seen!.prompt).not.toContain("png-body");
    expect(m.snapshot().attachedImages).toEqual(["screen.png"]);
    expect(m.snapshot().message).toContain("screen.png");
    expect(recorded[0]).toEqual(["user", "what is wrong in this screenshot?"]);
  });

  test("mention + picker share the 4 cap; refused picker image named, run still starts", async () => {
    let seen: { prompt: string; images?: unknown[] } | null = null;
    const { m } = boardManager(async (ctx) => { seen = ctx as never; return { summary: "Done.", filesWritten: [] }; });
    const res = await handleRunApi(runReq({
      prompt: "compare @shot.png with these",
      attachments: [
        { name: "a.png", dataBase64: b64(PNG2) },
        { name: "fake.png", dataBase64: b64(Buffer.from("hello")) },
      ],
    }), { boardRun: m, cwd: dir });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { run: { message: string } };
    expect(body.run.message).toContain("fake.png");
    await until(() => m.snapshot().status === "done");
    expect(seen!.images).toHaveLength(2);
    expect(seen!.prompt).toContain("[image not attached: fake.png");
    expect(m.snapshot().attachedImages).toEqual(["shot.png", "a.png"]);
  });

  test("non-array attachments refuse plainly, nothing starts", async () => {
    const { m } = boardManager(async () => ({ summary: "x", filesWritten: [] }));
    const res = await handleRunApi(runReq({ prompt: "hi", attachments: "screen.png" }), { boardRun: m, cwd: dir });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; message: string };
    expect(body.error).toBe("attachments_invalid");
    expect(body.message).toContain("Nothing was started");
    expect(m.snapshot().status).toBe("idle");
  });

  test("/api/run body cap fits the attach contract (4 x 5 MiB base64 + prompt)", () => {
    const worst = MAX_ATTACHED_IMAGES * Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 400_000;
    expect(requestBodyCap("/api/run", "POST")).toBeGreaterThanOrEqual(worst);
    // PromptUp never takes images: its cap stays prompt-sized.
    expect(requestBodyCap("/api/promptup", "POST")).toBeLessThan(1_048_576);
  });
});

describe("composer picker surface (markup + client + css)", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
  test("attach button + labelled file input + removable-chip host, plain words, svg icon", () => {
    expect(html).toContain('id="attach-btn"');
    expect(html).toContain('id="attach-input"');
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="image/png,image/jpeg,image/gif,image/webp"');
    expect(html).toContain("Attach a picture");
    expect(html).toContain('id="composer-attachments"');
    expect(html).toContain('aria-live="polite"');
    // Crafted inline SVG, no emoji icon.
    const btn = html.slice(html.indexOf('id="attach-btn"') - 200, html.indexOf('id="attach-btn"') + 600);
    expect(btn).toContain("<svg");
  });

  test("client: picker + drag/drop + paste feed one add path; chips removable; run posts attachments; cleared on accept", () => {
    expect(CLIENT_JS).toContain("attach-input");
    expect(CLIENT_JS).toContain("addComposerFiles");
    expect(CLIENT_JS).toContain("'drop'");
    expect(CLIENT_JS).toContain("'paste'");
    expect(CLIENT_JS).toContain("clipboardData");
    expect(CLIENT_JS).toContain("attachments:");
    expect(CLIENT_JS).toContain("Remove picture");
    expect(CLIENT_JS).toContain("clearComposerAttachments");
    // Client pre-checks mirror the caps in plain words (server re-checks).
    expect(CLIENT_JS).toContain("at most 4 pictures");
    expect(CLIENT_JS).toContain("5 MB");
  });

  test("client JS parses as a whole (template-literal escapes cannot break the page)", () => {
    expect(() => new Function(CLIENT_JS)).not.toThrow();
  });

  test("css: chips wrap narrow, drop state visible, reduced-motion already global", () => {
    expect(BOARD_CSS).toContain(".composer-attachments");
    expect(BOARD_CSS).toContain(".attachment-chip");
    expect(BOARD_CSS).toContain(".composer.drag-over");
    expect(BOARD_CSS).toContain("prefers-reduced-motion");
    expect(BOARD_CSS).toContain("--brand-lime");
  });
});
