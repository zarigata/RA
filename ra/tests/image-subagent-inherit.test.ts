// tests/image-subagent-inherit.test.ts — W1-M4 residual (2026-12-18):
// subagent spawns inherit the parent turn's attached images. The parent
// model may delegate precisely because of what it saw; a blind child
// would hallucinate the visual. PROVISIONAL inherit-all (attach caps
// already bound count/size); child task text names the inheritance so
// the payload is never a silent surprise. Scripted fake gateway only —
// recorded lane, no paid model runs, no live vision claim.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runFullDevTask } from "../../anubis/src/runner.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body")]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpg-body")]);
const PNG_B64 = PNG.toString("base64");
const JPG_B64 = JPG.toString("base64");

let dir = "";
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "ra-img-inherit-")); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

// Scripted provider: parent delegates via TASK, child/grandchild answer
// DONE, parent wraps up when it sees the subagent result. Detection is
// by unique markers in the request body, never call order alone.
function startFakeProvider(opts: { nested?: boolean } = {}) {
  const bodies: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = JSON.stringify(await req.json());
        bodies.push(body);
        let content: string;
        if (body.includes("Subagent explore result") || body.includes("Subagent scout result")) {
          content = body.includes("Subagent scout result") && !body.includes("Subagent explore result")
            ? "DONE child relayed the nested result."
            : "DONE final answer.";
        } else if (body.includes("GRANDCHILDJOB")) {
          content = "DONE grandchild saw it.";
        } else if (body.includes("CHILDJOB")) {
          content = opts.nested ? "TASK scout GRANDCHILDJOB verify the nested image" : "DONE child saw the image.";
        } else {
          content = "TASK explore CHILDJOB describe the attached image";
        }
        const payload = JSON.stringify({
          model: "tiny",
          choices: [{ delta: { content } }],
          usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
        });
        return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1`, bodies };
}

function isolateConfig(url: string) {
  const home = mkdtempSync(join(tmpdir(), "ra-img-inherit-home-"));
  mkdirSync(join(home, ".ra"), { recursive: true });
  const prev = { HOME: process.env.HOME, RA_CONFIG: process.env.RA_CONFIG };
  process.env.HOME = home;
  process.env.RA_CONFIG = join(home, "ra.json");
  writeFileSync(process.env.RA_CONFIG, JSON.stringify({
    model: "fakelan/tiny",
    small_model: "fakelan/tiny",
    provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
    capability_router: { enabled: false },
    fallbacks: { default: ["fakelan/tiny"], models: { "fakelan/tiny": ["fakelan/tiny"] } },
    context: { adaptive: false },
  }), "utf-8");
  return () => {
    if (prev.HOME === undefined) delete process.env.HOME; else process.env.HOME = prev.HOME;
    if (prev.RA_CONFIG === undefined) delete process.env.RA_CONFIG; else process.env.RA_CONFIG = prev.RA_CONFIG;
    rmSync(home, { recursive: true, force: true });
  };
}

describe("subagent image inheritance (W1-M4 residual)", () => {
  test("child payload carries both parent images + inheritance note; parent wraps up", async () => {
    const { server, url, bodies } = startFakeProvider();
    const restore = isolateConfig(url);
    try {
      const result = await runFullDevTask("look at these [image attached: shot.png]", {
        stages: ["thoth"], cwd: dir, quiet: true,
        images: [
          { mime: "image/png", dataBase64: PNG_B64 },
          { mime: "image/jpeg", dataBase64: JPG_B64 },
        ],
      } as never);
      expect(bodies.length).toBe(3); // parent, child, parent wrap-up
      const child = bodies.find((b) => b.includes("CHILDJOB") && !b.includes("Subagent explore result"))!;
      expect(child).toContain(`data:image/png;base64,${PNG_B64}`);
      expect(child).toContain(`data:image/jpeg;base64,${JPG_B64}`);
      expect(child).toContain("[2 image(s) attached to the parent turn are included with this task.]");
      expect(JSON.stringify(result)).toContain("final answer");
    } finally { restore(); server.stop(true); }
  }, 60_000);

  test("nested spawn re-inherits through the child's own opts", async () => {
    const { server, url, bodies } = startFakeProvider({ nested: true });
    const restore = isolateConfig(url);
    try {
      await runFullDevTask("look at this [image attached: shot.png]", {
        stages: ["thoth"], cwd: dir, quiet: true,
        images: [{ mime: "image/png", dataBase64: PNG_B64 }],
      } as never);
      const grandchild = bodies.find((b) => b.includes("GRANDCHILDJOB") && !b.includes("Subagent scout result"))!;
      expect(grandchild).toBeDefined();
      expect(grandchild).toContain(`data:image/png;base64,${PNG_B64}`);
      expect(grandchild).toContain("[1 image(s) attached to the parent turn are included with this task.]");
    } finally { restore(); server.stop(true); }
  }, 60_000);

  test("no parent images: child payload unchanged, no note, no image parts", async () => {
    const { server, url, bodies } = startFakeProvider();
    const restore = isolateConfig(url);
    try {
      await runFullDevTask("look at the code", {
        stages: ["thoth"], cwd: dir, quiet: true,
      } as never);
      expect(bodies.length).toBe(3);
      for (const b of bodies) {
        expect(b).not.toContain("image_url");
        expect(b).not.toContain("attached to the parent turn");
      }
    } finally { restore(); server.stop(true); }
  }, 60_000);
});
