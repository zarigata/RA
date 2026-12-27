// Byte-cap residuals (2026-12-26 loop 2346Z queue): (1) provider-probe
// map writer serialised unbounded; (2) readMcpBodyCapped no-body
// fallback checked UTF-16 chars against a byte cap and ignored the
// deadline. Mocked lanes only — fake fetch, no network, no paid runs.
import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchMcpAuthJson, MCP_AUTH_METADATA_CAP } from "../src/mcp.ts";
import { probeProvider, ProbeError, PROVIDER_PROBE_MAP_MAX_BYTES } from "../src/provider-probe.ts";

type FetchImpl = (url: string, init: RequestInit) => Promise<Response>;
const META = "https://auth.example.com/.well-known/oauth-authorization-server";

/** Response-like with no stream body: text() is the only read path. */
function noBody(text: () => Promise<string>): Response {
  return {
    ok: true, status: 200, body: null,
    headers: new Headers(), text,
  } as unknown as Response;
}
const fetchOf = (res: Response): FetchImpl => async () => res;

describe("readMcpBodyCapped no-body fallback: bytes, not chars", () => {
  test("multibyte body under char cap but over byte cap refused by name", async () => {
    // € = 1 UTF-16 unit, 3 UTF-8 bytes: chars pass, bytes must refuse.
    const body = JSON.stringify({ a: "€".repeat(30_000) });
    expect(body.length).toBeLessThan(MCP_AUTH_METADATA_CAP);
    expect(Buffer.byteLength(body)).toBeGreaterThan(MCP_AUTH_METADATA_CAP);
    const err = await fetchMcpAuthJson(META, fetchOf(noBody(async () => body))).catch((e: Error) => e);
    expect(err.message).toContain(`exceeds ${MCP_AUTH_METADATA_CAP} bytes`);
  });

  test("multibyte body within byte cap accepted intact", async () => {
    const body = JSON.stringify({ a: "€".repeat(10_000) });
    const out = await fetchMcpAuthJson(META, fetchOf(noBody(async () => body)));
    expect(out.a).toBe("€".repeat(10_000));
  });

  test("empty no-body refused as malformed, not accepted", async () => {
    const err = await fetchMcpAuthJson(META, fetchOf(noBody(async () => ""))).catch((e: Error) => e);
    expect(err.message).toMatch(/malformed JSON/);
  });

  test("wedged text() hits the deadline by name", async () => {
    const started = Date.now();
    const err = await fetchMcpAuthJson(
      META, fetchOf(noBody(() => new Promise<string>(() => {}))), 50,
    ).catch((e: Error) => e);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(err.message).toContain("timed out after 50 ms");
  });
});

describe("provider-probe map writer byte cap", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "ra-probe-map-"));
    process.env.RA_PROVIDER_HEALTH_PATH = join(dir, "h.jsonl");
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  const asFetch = (fn: (url: string, init: RequestInit) => Promise<Response>) =>
    fn as unknown as typeof fetch;
  // 4096 models sharing one bare id => one 512-char assumed value is
  // stamped into every entry: config-side expansion past any sane cap.
  const hostileCfg = {
    provider: {
      gw: {
        options: { baseURL: "https://gw.example/v1", apiKey: "k" },
        identity: { assume: { x: "€".repeat(512) } },
      },
    },
  };
  const manyModels = () => {
    const data = Array.from({ length: 4096 }, (_, i) => ({ id: `p${i}/x` }));
    return new Response(JSON.stringify({ data }), { status: 200 });
  };

  test("over-cap map refused by name, prior map byte-identical", async () => {
    const mapPath = join(dir, "map.json");
    writeFileSync(mapPath, "PRIOR\n");
    const err = await probeProvider("gw", hostileCfg, {}, {
      fetchFn: asFetch(async () => manyModels()), mapPath,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ProbeError);
    expect(err.message).toContain(`${PROVIDER_PROBE_MAP_MAX_BYTES}-byte`);
    expect(readFileSync(mapPath, "utf-8")).toBe("PRIOR\n");
  });

  test("normal map written under cap, models intact", async () => {
    const mapPath = join(dir, "ok.json");
    const cfg = { provider: { gw: { options: { baseURL: "https://gw.example/v1", apiKey: "k" } } } };
    const res = new Response(JSON.stringify({ data: [{ id: "claude-opus-5" }] }), { status: 200 });
    const r = await probeProvider("gw", cfg, {}, { fetchFn: asFetch(async () => res), mapPath });
    expect(r.mapPath).toBe(mapPath);
    expect(statSync(mapPath).size).toBeLessThan(PROVIDER_PROBE_MAP_MAX_BYTES);
    expect(JSON.parse(readFileSync(mapPath, "utf-8")).models[0].id).toBe("claude-opus-5");
  });
});
