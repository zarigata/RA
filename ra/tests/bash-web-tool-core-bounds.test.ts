// bash-web-tool-core-bounds.test.ts — W1-m: tools/index.ts
// bash/background/test + web core null/hostile-shape bounds, plus
// the TUI !cmd swapped-argument defect. Hostile shapes must never
// throw raw and never grant (no job/command/fetch on unreadable
// input, no coerced shell target): unreadable = named refusal.
// Normal behaviour pinned. Local only — fake fetch, no model calls.

import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  toolBash, toolBashBackground, toolBashPoll, listBgJobs, resetBgJobs,
  toolTest, toolWebSearch, toolWebFetch, parseDuckDuckGoLite,
} from "../src/tools/index.ts";

const N = null as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const dirs: string[] = [];
afterEach(() => { resetBgJobs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function proj() {
  const cwd = mkdtempSync(join(tmpdir(), "ra-bashweb-"));
  dirs.push(cwd);
  return { cwd, ctx: { cwd } as never };
}
const noFetch = (async () => { throw new Error("must not fetch"); }) as never;

describe("bash/test core bounds", () => {
  test("toolBash: unreadable ctx/command refuse by name, normal echo identical shape", async () => {
    const { ctx } = proj();
    expect(await toolBash(ctx, "echo hi-bounds")).toContain("hi-bounds");
    for (const [c, cmd] of [[N, "echo hi"], [{}, "echo hi"], [{ cwd: "" }, "echo hi"], [ctx, N], [ctx, 123], [ctx, THROWER], [ctx, ["echo"]]] as never[][]) {
      expect(await toolBash(c as never, cmd as never)).toContain("unreadable");
    }
  });

  test("background: unreadable ctx/command start NO job; normal job polls", async () => {
    const { ctx } = proj();
    expect(await toolBashBackground(N, "echo hi")).toContain("unreadable");
    expect(await toolBashBackground(ctx, N)).toContain("unreadable");
    expect(await toolBashBackground(ctx, 42 as never)).toContain("unreadable");
    expect(listBgJobs().length).toBe(0);
    const started = await toolBashBackground(ctx, "echo bg-bounds");
    const id = started.match(/bg-\d+/)![0];
    let out = "";
    for (let i = 0; i < 50 && !out.includes("finished"); i++) {
      out = toolBashPoll(id);
      if (!out.includes("finished")) await Bun.sleep(50);
    }
    expect(out).toContain("bg-bounds");
  });

  test("poll: unreadable id refuses, huge id echo capped, only exact kill kills", async () => {
    const { ctx } = proj();
    expect(toolBashPoll(N)).toContain("unreadable");
    expect(toolBashPoll(123 as never)).toContain("unreadable");
    const huge = toolBashPoll("x".repeat(100_000));
    expect(huge).toContain("unknown background job");
    expect(huge.length).toBeLessThan(900);
    const started = await toolBashBackground(ctx, "sleep 30");
    const id = started.match(/bg-\d+/)![0];
    expect(toolBashPoll(id, 1 as never)).toContain("running");
    expect(toolBashPoll(id, "KILL")).toContain("running");
    expect(toolBashPoll(id, "kill")).toContain("Killed background job");
  });

  test("toolTest: unreadable ctx/target refuse, target never coerced into shell", async () => {
    const { cwd, ctx } = proj();
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    expect(await toolTest(N)).toContain("unreadable");
    expect(await toolTest(ctx, 123 as never)).toContain("unreadable");
    expect(await toolTest(ctx, THROWER)).toContain("unreadable");
    expect(await toolTest(ctx, ["x"] as never)).toContain("unreadable");
  });

  test("TUI !cmd calls toolBash(ctx, cmd) in that order", () => {
    const src = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf-8");
    expect(src).toContain("toolBash(ctx, cmd, 30_000)");
    expect(src).not.toContain("toolBash(cmd, ctx");
  });
});

describe("web core bounds", () => {
  test("websearch: unreadable query/env/fetch refuse with no fetch; airgap truthy blocks", async () => {
    expect(await toolWebSearch(N, {}, false, 100, noFetch)).toContain("needs a query");
    expect(await toolWebSearch(123 as never, {}, false, 100, noFetch)).toContain("needs a query");
    expect(await toolWebSearch("hi", N, false, 100, noFetch)).toContain("unreadable");
    expect(await toolWebSearch("hi", "env" as never, false, 100, noFetch)).toContain("unreadable");
    expect(await toolWebSearch("hi", {}, false, 100, N)).toContain("unreadable");
    expect(await toolWebSearch("hi", {}, 1 as never, 100, noFetch)).toContain("air-gapped");
  });

  test("websearch: non-string/throwing keys never sent; keyless path still works", async () => {
    let seenUrl = "";
    const fake = (async (u: string) => { seenUrl = u; return new Response("<html></html>"); }) as never;
    const out = await toolWebSearch("hi", { BRAVE_SEARCH_API_KEY: 123 } as never, false, 1000, fake);
    expect(seenUrl).toContain("duckduckgo");
    expect(out).toContain("no keyless results");
    const getterEnv = Object.defineProperty({}, "BRAVE_SEARCH_API_KEY", { get() { throw new Error("boom"); } });
    expect(await toolWebSearch("hi", getterEnv as never, false, 1000, fake)).toContain("no keyless results");
  });

  test("web timeouts: NaN/negative/Infinity fall back instead of 1ms abort", async () => {
    const slow = (async () => { await Bun.sleep(60); return new Response("slow-ok"); }) as never;
    for (const t of [NaN, -1, Infinity, 0, "x" as never]) {
      expect(await toolWebFetch("https://example.com", t as never, false, undefined, slow)).toContain("slow-ok");
    }
    const slowSearch = (async () => { await Bun.sleep(60); return new Response("<html></html>"); }) as never;
    expect(await toolWebSearch("hi", {}, false, NaN, slowSearch)).toContain("no keyless results");
  });

  test("webfetch: unreadable url/signal/fetch refuse with no fetch; normal fetch identical", async () => {
    expect(await toolWebFetch(N, 100, false, undefined, noFetch)).toContain("invalid URL");
    expect(await toolWebFetch(123 as never, 100, false, undefined, noFetch)).toContain("invalid URL");
    expect(await toolWebFetch("https://example.com", 100, false, { aborted: false } as never, noFetch)).toContain("unreadable");
    expect(await toolWebFetch("https://example.com", 100, false, undefined, N)).toContain("unreadable");
    const ok = (async () => new Response("hello-fetch")) as never;
    expect(await toolWebFetch("https://example.com", 1000, false, undefined, ok)).toContain("hello-fetch");
    const ctrl = new AbortController();
    expect(await toolWebFetch("https://example.com", 1000, false, ctrl.signal, ok)).toContain("hello-fetch");
  });

  test("hostile fetch responses are named errors, never raw throws; ddg unreadable = []", async () => {
    const nullRes = (async () => null) as never;
    expect(await toolWebFetch("https://example.com", 1000, false, undefined, nullRes)).toContain("Error: webfetch failed");
    expect(await toolWebSearch("hi", { BRAVE_SEARCH_API_KEY: "k" }, false, 1000, nullRes)).toContain("Error: websearch failed");
    expect(parseDuckDuckGoLite(N)).toEqual([]);
    expect(parseDuckDuckGoLite(123 as never)).toEqual([]);
    expect(parseDuckDuckGoLite("")).toEqual([]);
  });
});
