// tests/image-attach.test.ts — W1-M4 image attach reaches the provider
// payload. Mention expansion (sniff/caps/placeholders, hostile cases),
// wire mappers for all three client shapes, and a localhost fake-gateway
// proof that the bytes actually leave in the request body. No external
// network, no paid lanes.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expandMentions,
  expandMentionsWithImages,
  sniffImageMime,
  MAX_ATTACHED_IMAGES,
  MAX_IMAGE_BYTES,
} from "../src/tools/index.ts";
import {
  OllamaClient,
  toOpenAIWireMessages,
  toNativeWireMessages,
  type ChatMessage,
} from "../../anubis/src/ollama.ts";
import { toAnthropicPayload } from "../../anubis/src/anthropic.ts";

// Minimal valid headers per format (sniffer reads magic only).
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpeg-body")]);
const GIF = Buffer.from("GIF89a-gif-body");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x10, 0, 0, 0]), Buffer.from("WEBPwebp-body")]);

let dir = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ra-img-"));
  writeFileSync(join(dir, "shot.png"), PNG);
  writeFileSync(join(dir, "photo.jpg"), JPEG);
  writeFileSync(join(dir, "anim.gif"), GIF);
  writeFileSync(join(dir, "pic.webp"), WEBP);
  writeFileSync(join(dir, "fake.png"), "just text pretending to be a png");
  writeFileSync(join(dir, "diagram.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
  writeFileSync(join(dir, "notes.txt"), "hello\nworld\n");
  writeFileSync(join(dir, "blob.bin"), Buffer.from([1, 2, 0, 3, 4, 0, 5]));
  writeFileSync(join(dir, "renamed.dat"), PNG); // real PNG, wrong name
  writeFileSync(join(dir, "huge.png"), Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]));
  for (let i = 0; i < MAX_ATTACHED_IMAGES + 2; i++) writeFileSync(join(dir, `m${i}.png`), PNG);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("sniffImageMime", () => {
  test("recognises png/jpeg/gif/webp magic, rejects the rest", () => {
    expect(sniffImageMime(PNG)).toBe("image/png");
    expect(sniffImageMime(JPEG)).toBe("image/jpeg");
    expect(sniffImageMime(GIF)).toBe("image/gif");
    expect(sniffImageMime(WEBP)).toBe("image/webp");
    expect(sniffImageMime(Buffer.from("plain text"))).toBeNull();
    expect(sniffImageMime(new Uint8Array(0))).toBeNull();
    expect(sniffImageMime(Buffer.from([0x89, 0x50]))).toBeNull(); // truncated
  });
});

describe("expandMentionsWithImages", () => {
  test("image mention attaches payload + placeholder, no binary in text", () => {
    const r = expandMentionsWithImages("what is in @shot.png ?", dir);
    expect(r.images).toHaveLength(1);
    expect(r.images[0]!.mime).toBe("image/png");
    expect(Buffer.from(r.images[0]!.dataBase64, "base64").equals(PNG)).toBe(true);
    expect(r.attached).toEqual(["shot.png"]);
    expect(r.text).toContain("[image attached: shot.png (image/png,");
    expect(r.text).not.toContain("png-body");
  });

  test("all four formats attach with sniffed mime", () => {
    const r = expandMentionsWithImages("@shot.png @photo.jpg @anim.gif @pic.webp", dir);
    expect(r.images.map((i) => i.mime)).toEqual(["image/png", "image/jpeg", "image/gif", "image/webp"]);
  });

  test("real image under a non-image name still attaches (sniff wins)", () => {
    const r = expandMentionsWithImages("see @renamed.dat", dir);
    expect(r.images).toHaveLength(1);
    expect(r.images[0]!.mime).toBe("image/png");
  });

  test("fake image (text with .png name) is refused honestly, never inlined", () => {
    const r = expandMentionsWithImages("see @fake.png", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("[image not attached: fake.png");
    expect(r.text).not.toContain("pretending");
  });

  test("svg is not sent (script-bearing) — placeholder, no inline", () => {
    const r = expandMentionsWithImages("see @diagram.svg", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("[image not attached: diagram.svg");
    expect(r.text).not.toContain("<script>");
  });

  test("oversize image refused with cap named", () => {
    const r = expandMentionsWithImages("see @huge.png", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("exceeds the");
    expect(r.text).toContain("attachment cap");
  });

  test("over-count mentions placeholder after the cap", () => {
    const mentions = Array.from({ length: MAX_ATTACHED_IMAGES + 2 }, (_, i) => `@m${i}.png`).join(" ");
    const r = expandMentionsWithImages(mentions, dir);
    expect(r.images).toHaveLength(MAX_ATTACHED_IMAGES);
    expect(r.text).toContain(`at most ${MAX_ATTACHED_IMAGES} images per turn`);
  });

  test("line range on an image is refused with guidance", () => {
    const r = expandMentionsWithImages("see @shot.png#L1-2", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("line ranges don't apply");
  });

  test("binary non-image file is never inlined as garbage", () => {
    const r = expandMentionsWithImages("see @blob.bin", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("[binary file not inlined: blob.bin");
  });

  test("text mentions and line ranges keep prior behaviour", () => {
    const r = expandMentionsWithImages("read @notes.txt and @notes.txt#L2", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("hello\nworld");
    expect(r.text).toContain("2|world");
  });

  test("email token untouched; missing/escaping image mentions named honestly", () => {
    // 2026-12-18 residual slice: a missing or project-escaping image
    // mention placeholders by name (never silent, never an existence
    // oracle for outside paths) instead of staying literal.
    const r = expandMentionsWithImages("mail a@b.com about @missing.png and @../outside.png", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("a@b.com");
    expect(r.text).toContain("[image not attached: missing.png");
    expect(r.text).toContain("[image not attached: ../outside.png");
    expect(r.refused).toHaveLength(2);
  });

  test("expandMentions (string API) placeholders images instead of garbage", () => {
    const out = expandMentions("see @shot.png", dir);
    expect(out).toContain("[image attached: shot.png");
    expect(out).not.toContain("png-body");
  });

  test("empty and huge inputs are safe", () => {
    expect(expandMentionsWithImages("", dir)).toEqual({ text: "", images: [], attached: [], refused: [] });
    const big = "x".repeat(200_000) + " @shot.png";
    const r = expandMentionsWithImages(big, dir);
    expect(r.images).toHaveLength(1);
  });
});

const IMG = { mime: "image/png", dataBase64: PNG.toString("base64") };
const MSGS: ChatMessage[] = [
  { role: "system", content: "sys" },
  { role: "user", content: "describe this", images: [IMG] },
  { role: "assistant", content: "ok" },
];

describe("wire mappers", () => {
  test("openai-compat: image message becomes content parts, others untouched", () => {
    const wire = toOpenAIWireMessages(MSGS) as any[];
    expect(wire[0]).toBe(MSGS[0]); // same object — byte-identical payload
    expect(wire[2]).toBe(MSGS[2]);
    expect(wire[1]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "describe this" },
        { type: "image_url", image_url: { url: `data:image/png;base64,${IMG.dataBase64}` } },
      ],
    });
  });

  test("openai-compat: image-only message drops the empty text part", () => {
    const wire = toOpenAIWireMessages([{ role: "user", content: "", images: [IMG] }]) as any[];
    expect(wire[0].content).toEqual([
      { type: "image_url", image_url: { url: `data:image/png;base64,${IMG.dataBase64}` } },
    ]);
  });

  test("native ollama: images ride the images[] array, content stays string", () => {
    const wire = toNativeWireMessages(MSGS) as any[];
    expect(wire[0]).toBe(MSGS[0]);
    expect(wire[1]).toEqual({ role: "user", content: "describe this", images: [IMG.dataBase64] });
  });

  test("anthropic: image block precedes text; image-only turn survives", () => {
    const p = toAnthropicPayload(MSGS);
    expect(p.system).toBe("sys");
    expect(p.messages[0]).toEqual({
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: IMG.dataBase64 } },
        { type: "text", text: "describe this" },
      ],
    });
    const only = toAnthropicPayload([{ role: "user", content: "", images: [IMG] }]);
    expect(only.messages).toHaveLength(1);
    expect((only.messages[0]!.content as any[])[0].type).toBe("image");
  });

  test("anthropic: text-only payload unchanged", () => {
    const p = toAnthropicPayload([
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ]);
    expect(p.messages).toEqual([{ role: "user", content: "hi" }]);
  });
});

describe("fake gateway proof (localhost)", () => {
  let server: ReturnType<typeof Bun.serve>;
  let url = "";
  let lastBody: any = null;
  let lastPath = "";
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      async fetch(req) {
        lastPath = new URL(req.url).pathname;
        lastBody = await req.json().catch(() => null);
        if (lastPath.endsWith("/chat/completions")) {
          return Response.json({ model: "fake", choices: [{ message: { content: "saw it" } }], usage: null });
        }
        return Response.json({ model: "fake", message: { content: "saw it" }, prompt_eval_count: 1, eval_count: 1 });
      },
    });
    url = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => server.stop(true));

  test("cloud client sends image_url part to /chat/completions", async () => {
    const client = new OllamaClient({ baseURL: `${url}/v1`, apiKey: "test", kind: "cloud" });
    const r = await client.chat("fake", MSGS);
    expect(r.content).toBe("saw it");
    expect(lastPath).toBe("/v1/chat/completions");
    const user = lastBody.messages[1];
    expect(user.content[1].type).toBe("image_url");
    expect(user.content[1].image_url.url).toBe(`data:image/png;base64,${IMG.dataBase64}`);
    // text-only neighbours stay plain strings on the wire
    expect(lastBody.messages[0]).toEqual({ role: "system", content: "sys" });
  });

  test("local client sends images[] to native /api/chat", async () => {
    const client = new OllamaClient({ baseURL: url, apiKey: "", kind: "local" });
    const r = await client.nativeChat("fake", MSGS);
    expect(r.content).toBe("saw it");
    expect(lastPath).toBe("/api/chat");
    expect(lastBody.messages[1]).toEqual({ role: "user", content: "describe this", images: [IMG.dataBase64] });
  });

  test("text-only request body carries no image fields anywhere", async () => {
    const client = new OllamaClient({ baseURL: `${url}/v1`, apiKey: "test", kind: "cloud" });
    await client.chat("fake", [{ role: "user", content: "plain" }]);
    expect(JSON.stringify(lastBody)).not.toContain("image");
    expect(lastBody.messages).toEqual([{ role: "user", content: "plain" }]);
  });
});
