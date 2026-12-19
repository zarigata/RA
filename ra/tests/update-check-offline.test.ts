// update-check-offline.test.ts — W1-m residual: `ra update` GitHub
// releases check body-cap audit. Recorded/mocked lane only: every
// fetch is an injected fake — no real network, ever. Pins: named
// deadline racing fetch AND body, streamed cap before parse, unread
// bodies cancelled on 404/non-ok, strict tag_name shape, error text
// scrubbed, honest offline wording preserved.

import { describe, expect, test } from "bun:test";
import {
  checkForUpdate, formatUpdateCheck, UPDATE_CHECK_MAX_BYTES,
} from "../src/update.ts";

type FetchFn = typeof fetch;
const asFetch = (fn: (url: string, init: RequestInit) => Promise<Response>): FetchFn =>
  fn as unknown as FetchFn;

function trackedBody(chunks: Array<Uint8Array | string>, status = 200) {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === "string" ? new TextEncoder().encode(c) : c);
      controller.close();
    },
    cancel() { cancelled = true; },
  });
  return { res: new Response(stream, { status }), wasCancelled: () => cancelled };
}

describe("update check: happy path preserved", () => {
  test("newer tag reported; url + headers + abort signal sent", async () => {
    let seenUrl = ""; let seenInit: RequestInit = {};
    const out = await checkForUpdate(asFetch(async (url, init) => {
      seenUrl = url; seenInit = init;
      return Response.json({ tag_name: "v99999.0.0", body: "notes" });
    }));
    expect(out.latest).toBe("99999.0.0");
    expect(out.updateAvailable).toBe(true);
    expect(out.error).toBeUndefined();
    expect(seenUrl).toBe("https://api.github.com/repos/zarigata/RA/releases/latest");
    expect((seenInit.headers as Record<string, string>).Accept).toBe("application/vnd.github+json");
    expect(seenInit.signal).toBeInstanceOf(AbortSignal);
  });

  test("chunked body reassembles; older tag = up to date", async () => {
    const { res } = trackedBody(['{"tag_', 'name":"v0.0.1"}']);
    const out = await checkForUpdate(asFetch(async () => res));
    expect(out.latest).toBe("0.0.1");
    expect(out.updateAvailable).toBe(false);
  });
});

describe("update check: hostile/wedged endpoint", () => {
  test("fetch that never answers hits the named deadline", async () => {
    const started = Date.now();
    const out = await checkForUpdate(
      asFetch(() => new Promise<Response>(() => {})),
      "zarigata/RA",
      { timeoutMs: 60 },
    );
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(out.latest).toBeNull();
    expect(out.error).toContain("timed out after 60ms");
  });

  test("slow-drip body past deadline is cut, not awaited", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"tag_name":')); },
      // never closes, never enqueues again
    });
    const out = await checkForUpdate(
      asFetch(async () => new Response(stream, { status: 200 })),
      "zarigata/RA",
      { timeoutMs: 60 },
    );
    expect(out.error).toContain("timed out after 60ms");
  });

  test("oversize body refused during download, reader cancelled", async () => {
    let cancelled = false;
    const big = new Uint8Array(UPDATE_CHECK_MAX_BYTES + 1).fill(0x61);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(big); },
      cancel() { cancelled = true; },
    });
    const out = await checkForUpdate(asFetch(async () => new Response(stream, { status: 200 })));
    expect(out.latest).toBeNull();
    expect(out.error).toContain("refusing to buffer");
    expect(cancelled).toBe(true);
  });

  test("404 and non-ok cancel the unread body (no socket held)", async () => {
    const a = trackedBody(["{}"], 404);
    const out404 = await checkForUpdate(asFetch(async () => a.res));
    expect(out404.error).toContain("no published releases yet");
    expect(a.wasCancelled()).toBe(true);
    const b = trackedBody(["rate limited"], 403);
    const out403 = await checkForUpdate(asFetch(async () => b.res));
    expect(out403.error).toBe("GitHub releases check HTTP 403");
    expect(b.wasCancelled()).toBe(true);
  });

  test("malformed JSON / hostile tag shapes resolve latest=null, no throw", async () => {
    for (const payload of ["not json", "[]", "null", '{"tag_name":42}', '{"tag_name":null}',
      JSON.stringify({ tag_name: "v" + "9".repeat(500) })]) {
      const { res } = trackedBody([payload]);
      const out = await checkForUpdate(asFetch(async () => res));
      expect(out.latest).toBeNull();
      expect(out.updateAvailable).toBe(false);
    }
    const { res } = trackedBody(["not json"]);
    expect((await checkForUpdate(asFetch(async () => res))).error).toContain("invalid JSON");
  });

  test("empty body named, not a silent up-to-date", async () => {
    const out = await checkForUpdate(asFetch(async () => new Response(null, { status: 200 })));
    expect(out.latest).toBeNull();
    expect(out.error).toContain("empty body");
  });
});

describe("update check: offline honesty", () => {
  test("offline failure named with next step; error text scrubbed + capped", async () => {
    const out = await checkForUpdate(asFetch(async () => {
      throw new Error("network down\u001b[31m" + "x".repeat(500));
    }));
    expect(out.error).toContain("update check failed: network down");
    expect(out.error).not.toContain("\u001b");
    expect((out.error ?? "").length).toBeLessThan(260);
    expect(formatUpdateCheck(out)).toContain("check your network");
  });

  test("non-Error throw still named", async () => {
    const out = await checkForUpdate(asFetch(async () => { throw "boom"; }));
    expect(out.error).toBe("update check failed: boom");
  });
});
