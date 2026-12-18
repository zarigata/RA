// tests/image-mention-surfaces.test.ts — W1-M4 residual (2026-12-18):
// CLI `ra run` / Board composer @mention image expansion. The TUI seam
// (expandMentionsWithImages -> RunTaskAgentOptions.images, 92c81b0) is
// reused, never paralleled: the pipeline runner expands opt-in for
// user-word surfaces (bench/IDE prompts stay literal), Board expands
// only the user's words (skill bodies are author content, never
// expanded). Fake gateway / scripted executors only — recorded lane,
// no paid model runs, no live vision claim.

import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandMentionsWithImages, MAX_IMAGE_BYTES } from "../src/tools/index.ts";
import { planCompactionV2, pruneToolOutputs } from "../src/compaction.ts";
import { runFullDevTask } from "../../anubis/src/runner.ts";
import { BoardRunManager, type BoardRunExecutor } from "../src/server/board-run.ts";
import { handleRunApi } from "../src/server/web.ts";
import { substituteSkillArguments } from "../src/skills.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body")]);
const PNG_B64 = PNG.toString("base64");

let dir = "";
let outside = "";
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ra-img-surf-"));
  outside = mkdtempSync(join(tmpdir(), "ra-img-out-"));
  writeFileSync(join(dir, "shot.png"), PNG);
  writeFileSync(join(dir, "notes.txt"), "hello notes\n");
  writeFileSync(join(dir, "empty.png"), "");
  writeFileSync(join(dir, "huge.png"), Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]));
  writeFileSync(join(outside, "secret.png"), PNG);
  symlinkSync(join(outside, "secret.png"), join(dir, "link.png"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("expansion honesty (refused list, missing, traversal, punctuation)", () => {
  test("missing image mention is named honestly, never left to guess", () => {
    const r = expandMentionsWithImages("look at @missing.png please", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).toContain("[image not attached: missing.png");
    expect(r.refused.join(" ")).toContain("missing.png");
  });

  test("path traversal and symlink escape never read outside the project", () => {
    const r = expandMentionsWithImages("see @../secret.png and @link.png", dir);
    expect(r.images).toHaveLength(0);
    expect(r.text).not.toContain("png-body");
    expect(r.text).toContain("[image not attached:");
    expect(r.refused.length).toBe(2);
  });

  test("sentence punctuation after the mention still attaches", () => {
    const r = expandMentionsWithImages("what is in @shot.png? Also (@shot.png).", dir);
    expect(r.images).toHaveLength(2);
    expect(r.text).toContain("]?");
    expect(r.text).toContain("]).");
  });

  test("empty image file refused; oversize refused with reason recorded", () => {
    const r = expandMentionsWithImages("@empty.png @huge.png", dir);
    expect(r.images).toHaveLength(0);
    expect(r.refused.join(" ")).toContain("empty.png");
    expect(r.refused.join(" ")).toContain("huge.png");
    expect(r.refused.join(" ")).toContain("attachment cap");
  });

  test("non-image missing mention and email stay untouched (no false refusal)", () => {
    const r = expandMentionsWithImages("mail a@b.com about @scope/pkg and @missing.txt", dir);
    expect(r.text).toContain("a@b.com");
    expect(r.text).toContain("@scope/pkg");
    expect(r.text).toContain("@missing.txt");
    expect(r.refused).toEqual([]);
  });
});

describe("compaction keeps attached images (head anchor + prune)", () => {
  const img = { mime: "image/png", dataBase64: PNG_B64 };
  const msgs = () => [
    { role: "system" as const, content: "sys" },
    { role: "user" as const, content: "Task: look [image attached: shot.png]", images: [img] },
    ...Array.from({ length: 8 }, (_, i) => ({
      role: (i % 2 ? "assistant" : "user") as "assistant" | "user",
      content: `Tool result:\n${"x".repeat(4000)} ${i}`,
    })),
  ];

  test("planCompactionV2 head carries the image message by reference", () => {
    const m = msgs();
    const plan = planCompactionV2(m, { thresholdChars: 100, verbatimTail: 2 });
    expect(plan).not.toBeNull();
    expect(plan!.head[1]).toBe(m[1]);
    expect((plan!.head[1] as { images?: unknown[] }).images).toEqual([img]);
  });

  test("pruneToolOutputs never strips the anchor's images", () => {
    const m = msgs();
    const r = pruneToolOutputs(m, { verbatimTail: 2 });
    expect(r).not.toBeNull();
    expect(r!.messages[1]).toBe(m[1]);
  });
});

// ---- pipeline runner against a fake OpenAI-compat provider ----
function startFakeProvider() {
  const bodies: Array<{ messages?: Array<{ role: string; content: unknown }> }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "tiny" }] });
      if (url.pathname === "/v1/chat/completions") {
        bodies.push((await req.json()) as never);
        const payload = JSON.stringify({
          model: "tiny",
          choices: [{ delta: { content: "DONE looked at it." } }],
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
  const home = mkdtempSync(join(tmpdir(), "ra-img-home-"));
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

const bodyText = (b: unknown) => JSON.stringify(b);

describe("runFullDevTask mention expansion (CLI/Board pipeline seam)", () => {
  test("opt-in: @shot.png reaches every stage payload as image part; task identity preserved", async () => {
    const { server, url, bodies } = startFakeProvider();
    const restore = isolateConfig(url);
    const notes: Array<{ attached: string[]; refused: string[] }> = [];
    try {
      const result = await runFullDevTask("describe @shot.png", {
        stages: ["thoth", "maat"], cwd: dir, quiet: true,
        expandMentions: true,
        onMentions: (info) => notes.push(info),
      } as never);
      expect(result.task).toBe("describe @shot.png"); // identity: checkpoint/history
      expect((result as { attachedImages?: string[] }).attachedImages).toEqual(["shot.png"]);
      expect(notes).toEqual([{ attached: ["shot.png"], refused: [] }]);
      expect(bodies.length).toBeGreaterThanOrEqual(2);
      for (const b of bodies) {
        expect(bodyText(b)).toContain(`data:image/png;base64,${PNG_B64}`);
        expect(bodyText(b)).toContain("[image attached: shot.png");
        expect(bodyText(b)).not.toContain("png-body");
      }
    } finally { restore(); server.stop(true); }
  }, 60_000);

  test("default (bench/IDE): prompt stays literal, no image part, no expansion", async () => {
    const { server, url, bodies } = startFakeProvider();
    const restore = isolateConfig(url);
    try {
      await runFullDevTask("describe @shot.png", { stages: ["thoth"], cwd: dir, quiet: true });
      expect(bodies.length).toBeGreaterThanOrEqual(1);
      for (const b of bodies) {
        expect(bodyText(b)).not.toContain("image_url");
        expect(bodyText(b)).toContain("@shot.png");
      }
    } finally { restore(); server.stop(true); }
  }, 60_000);

  test("refused mention: placeholder in payload, refusal named on result, no garbage", async () => {
    const { server, url, bodies } = startFakeProvider();
    const restore = isolateConfig(url);
    try {
      const result = await runFullDevTask("describe @huge.png and @missing.png", {
        stages: ["thoth"], cwd: dir, quiet: true, expandMentions: true,
      } as never);
      expect((result as { refusedMentions?: string[] }).refusedMentions?.join(" ")).toContain("huge.png");
      expect((result as { refusedMentions?: string[] }).refusedMentions?.join(" ")).toContain("missing.png");
      for (const b of bodies) {
        expect(bodyText(b)).not.toContain("image_url");
        expect(bodyText(b)).toContain("[image not attached: huge.png");
        expect(bodyText(b)).not.toContain("png-body");
      }
    } finally { restore(); server.stop(true); }
  }, 60_000);

  test("pre-attached images opt threads to stages (Board path)", async () => {
    const { server, url, bodies } = startFakeProvider();
    const restore = isolateConfig(url);
    try {
      await runFullDevTask("describe [image attached: shot.png (image/png, 16 B)]", {
        stages: ["thoth"], cwd: dir, quiet: true,
        images: [{ mime: "image/png", dataBase64: PNG_B64 }],
      } as never);
      expect(bodies.length).toBeGreaterThanOrEqual(1);
      expect(bodyText(bodies[0])).toContain(`data:image/png;base64,${PNG_B64}`);
    } finally { restore(); server.stop(true); }
  }, 60_000);
});

// ---- Board composer ----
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

describe("Board composer @mention expansion", () => {
  test("@shot.png attaches: executor prompt placeholder + images, snapshot names it, record keeps user words", async () => {
    let seen: { prompt: string; images?: Array<{ mime: string; dataBase64: string }> } | null = null;
    const { m, recorded } = boardManager(async (ctx) => { seen = ctx as never; return { summary: "Saw it.", filesWritten: [] }; });
    const res = await handleRunApi(runReq({ prompt: "what is in @shot.png?" }), { boardRun: m, cwd: dir });
    expect(res.status).toBe(202);
    await until(() => m.snapshot().status === "done");
    expect(seen!.prompt).toContain("[image attached: shot.png");
    expect(seen!.prompt).not.toContain("png-body");
    expect(seen!.images).toEqual([{ mime: "image/png", dataBase64: PNG_B64 }]);
    expect(m.snapshot().attachedImages).toEqual(["shot.png"]);
    expect(m.snapshot().message).toContain("shot.png");
    expect(recorded[0]).toEqual(["user", "what is in @shot.png?"]);
  });

  test("missing image: run still starts, refusal named in message, no images, placeholder in prompt", async () => {
    let seen: { prompt: string; images?: unknown[] } | null = null;
    const { m } = boardManager(async (ctx) => { seen = ctx as never; return { summary: "No image.", filesWritten: [] }; });
    const res = await handleRunApi(runReq({ prompt: "look at @missing.png" }), { boardRun: m, cwd: dir });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { run: { message: string } };
    expect(body.run.message).toContain("missing.png");
    await until(() => m.snapshot().status === "done");
    expect(seen!.prompt).toContain("[image not attached: missing.png");
    expect(seen!.images ?? []).toEqual([]);
    expect(m.snapshot().attachedImages).toEqual([]);
  });

  test("skill run: user @shot.png attaches, skill body @notes.txt never expanded", async () => {
    let seen: { prompt: string; images?: unknown[] } | null = null;
    const { m } = boardManager(async (ctx) => { seen = ctx as never; return { summary: "Done.", filesWritten: [] }; });
    const registry = [{ name: "look", source: "user", body: "Method: read @notes.txt first.\n\nTask: $ARGUMENTS" }];
    const res = await handleRunApi(runReq({ prompt: "describe @shot.png", skill: "look" }), {
      boardRun: m, cwd: dir,
      loadSkillsModule: async () => ({
        discoverSkills: () => ({ skills: registry.map((s) => ({ name: s.name, source: s.source })), diagnostics: [] }),
        getSkill: (name: string) => registry.find((s) => s.name === name) ?? null,
        substituteSkillArguments,
      }),
    });
    expect(res.status).toBe(202);
    await until(() => m.snapshot().status === "done");
    expect(seen!.images).toHaveLength(1);
    expect(seen!.prompt).toContain("[image attached: shot.png");
    expect(seen!.prompt).toContain("@notes.txt"); // author content untouched
    expect(seen!.prompt).not.toContain("hello notes");
  });
});

// ---- CLI spawn against fake gateway ----
describe("ra run @mention expansion (spawn, fake gateway)", () => {
  test("@shot.png reaches provider payload; stderr names attachment; stdout contract clean", async () => {
    const { server, url, bodies } = startFakeProvider();
    const home = mkdtempSync(join(tmpdir(), "ra-img-cli-home-"));
    const cfgPath = join(home, "ra.json");
    writeFileSync(cfgPath, JSON.stringify({
      model: "fakelan/tiny", small_model: "fakelan/tiny",
      provider: { fakelan: { options: { baseURL: url }, models: { tiny: { context: 8192 } } } },
      capability_router: { enabled: false },
      fallbacks: { default: ["fakelan/tiny"], models: { "fakelan/tiny": ["fakelan/tiny"] } },
      context: { adaptive: false },
    }), "utf-8");
    try {
      const proc = Bun.spawn(["bun", join(import.meta.dir, "..", "src", "cli.ts"),
        "run", "describe @shot.png", "--agent", "thoth", "--cwd", dir], {
        cwd: dir,
        env: { ...process.env, HOME: home, RA_CONFIG: cfgPath },
        stdin: "ignore", stdout: "pipe", stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([
        new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited,
      ]);
      expect(code).toBe(0);
      expect(err).toContain("shot.png");
      expect(out).not.toContain("png-body");
      expect(bodies.length).toBeGreaterThanOrEqual(1);
      expect(bodyText(bodies[0])).toContain(`data:image/png;base64,${PNG_B64}`);
    } finally {
      server.stop(true);
      rmSync(home, { recursive: true, force: true });
    }
  }, 90_000);
});
