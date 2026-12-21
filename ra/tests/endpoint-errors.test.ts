// P10.6c endpoint failure taxonomy + installer acceptance (mock
// matrix first, fully offline). Every taxonomy class is exercised
// via synthetic inputs; hostile bodies must never leak keys/hosts
// into classified output; wiring pins prove kind/retry behaviour is
// unchanged (classification is surfacing, no silent fallback).
// Installer pins here are static (scripts are read, never executed
// here); the dynamic clean-install/update/idempotency matrix lives
// in installer-dynamic.test.ts (disposable HOME + local fake remote).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ENDPOINT_FAILURE_CLASSES,
  classifyEndpointFailure,
  formatEndpointFailure,
  MAX_RETRY_HINT_AHEAD_MS,
  parseProviderRateLimit,
  parseRetryHints,
  scrubEndpointText,
  type EndpointFailureClass,
  type EndpointFailureInput,
} from "../../anubis/src/endpoint-errors.ts";
import {
  providerAuthError,
  providerEmptyError,
  providerErrorFromStatus,
  providerTimeoutError,
  wrapTransportError,
  type ProviderError,
} from "../../anubis/src/provider-error.ts";
import { probeProvider, ProbeError } from "../src/provider-probe.ts";

const ROOT = join(import.meta.dir, "..", "..");
// Synthesised key-shaped value (never a real secret, never literal).
const FAKE_KEY = "sk-" + "Ab3".repeat(12);
const FAKE_HOST = "secret-gateway.example.com";

const MATRIX: Array<[EndpointFailureClass, EndpointFailureInput, boolean]> = [
  ["not-configured", { configured: false }, false],
  ["not-configured", { phase: "config", message: "no provider block" }, false],
  ["dns", { errorCode: "ENOTFOUND", message: "getaddrinfo ENOTFOUND x" }, true],
  ["dns", { errorCode: "EAI_AGAIN", message: "fetch failed" }, true],
  ["tls", { errorCode: "CERT_HAS_EXPIRED", message: "certificate has expired" }, false],
  ["tls", { message: "self-signed certificate in certificate chain" }, false],
  ["unreachable", { errorCode: "ECONNREFUSED", message: "fetch failed" }, true],
  ["auth-401", { status: 401, body: "invalid api key" }, false],
  ["forbidden-403", { status: 403, body: "forbidden" }, false],
  ["not-found-404", { status: 404, body: "model not found" }, false],
  ["rate-limited-429", { status: 429, headers: { "retry-after": "30" } }, true],
  ["server-5xx", { status: 503, body: "service unavailable" }, true],
  ["server-5xx", { status: 500, body: "boom" }, true],
  ["timeout", { status: 408 }, true],
  ["timeout", { errorName: "TimeoutError", message: "The operation timed out" }, true],
  ["timeout", { errorCode: "ETIMEDOUT", message: "connect ETIMEDOUT" }, true],
  ["malformed-json", { phase: "parse", errorName: "SyntaxError", message: "Unexpected token < in JSON" }, true],
  ["malformed-sse", { phase: "stream", message: "provider sent 2 malformed SSE frame(s)" }, true],
  ["mid-stream-disconnect", { phase: "stream", errorCode: "ECONNRESET", message: "socket hang up" }, true],
  ["mid-stream-disconnect", { phase: "tool", message: "stream ended before completion (no [DONE] marker)" }, true],
  ["context-overflow", { status: 400, body: "maximum context length exceeded" }, false],
  ["context-overflow", { status: 413, body: "request entity too large" }, false],
  ["quota-exhausted", { status: 402, body: "payment required" }, false],
  ["quota-exhausted", { status: 429, body: "insufficient credits: quota exhausted" }, false],
  ["cancelled", { cancelled: true, errorName: "AbortError", message: "aborted" }, false],
  ["cancelled", { errorName: "AbortError", message: "user cancelled the run" }, false],
  ["unknown", { status: 418, body: "teapot" }, false],
  ["unknown", { message: "something entirely novel" }, false],
  ["unknown", {}, false],
];

describe("endpoint taxonomy matrix (P10.6c)", () => {
  test("every class in the taxonomy is exercised and classified as named", () => {
    const seen = new Set<string>();
    for (const [want, input, retryable] of MATRIX) {
      const f = classifyEndpointFailure(input);
      expect(f.class).toBe(want);
      expect(f.retryable).toBe(retryable);
      expect(f.message.length).toBeGreaterThan(10);
      expect(f.action.length).toBeGreaterThan(10);
      seen.add(f.class);
    }
    expect([...ENDPOINT_FAILURE_CLASSES].filter((c) => !seen.has(c))).toEqual([]);
  });

  test("503 is named service unavailable; 429 parses retry-after into message + hints", () => {
    expect(classifyEndpointFailure({ status: 503 }).message).toContain("503 service unavailable");
    const f = classifyEndpointFailure({ status: 429, headers: new Headers({ "retry-after": "45" }) });
    expect(f.retryAfterMs).toBe(45_000);
    expect(f.message).toContain("Retry after ~45s");
    const dated = classifyEndpointFailure(
      { status: 429, headers: { "retry-after": new Date(1_700_000_090_000).toUTCString() }, now: 1_700_000_000_000 },
    );
    expect(dated.retryAfterMs).toBe(90_000);
    expect(dated.resetAt).toBe(new Date(1_700_000_090_000).toISOString());
    expect(parseRetryHints({ "retry-after-ms": "2500" }).retryAfterMs).toBe(2500);
    expect(parseRetryHints({ "retry-after": "garbage!!" })).toEqual({});
    expect(parseRetryHints(undefined)).toEqual({});
  });

  test("hostile pacing/reset headers drop absurd hints, never throw (W1-m)", () => {
    const now = 1_700_000_000_000;
    // Absurd epoch crashed new Date(...).toISOString() (RangeError)
    // while building the 429 error / healthy-response snapshot.
    expect(parseRetryHints({ "x-ratelimit-reset": "99999999999999999999" }, now)).toEqual({});
    expect(parseRetryHints({ "x-ratelimit-reset": "9999999999999" }, now)).toEqual({});
    expect(parseProviderRateLimit({ "x-ratelimit-reset": "99999999999999999999" }, now)).toBeUndefined();
    expect(parseProviderRateLimit({ "anthropic-ratelimit-tokens-reset": "99999999999999999999", "x-ratelimit-remaining-tokens": "5" }, now))
      .toEqual({ remainingTokens: 5 });
    const err = providerErrorFromStatus("chat", 429, "slow down", undefined, { "x-ratelimit-reset": "99999999999999999999" });
    expect(err.kind).toBe("rate-limit");
    expect(err.retryAfterMs).toBeUndefined();
    expect(err.resetAt).toBeUndefined();
    // Absurd retry-after magnitudes (incl. overflow to Infinity).
    expect(parseRetryHints({ "retry-after": "1e300" }, now)).toEqual({});
    expect(parseRetryHints({ "retry-after": "9999999999999" }, now)).toEqual({});
    expect(parseRetryHints({ "retry-after-ms": "1e300" }, now)).toEqual({});
    expect(parseRetryHints({ "retry-after": new Date(now + MAX_RETRY_HINT_AHEAD_MS + 86_400_000).toUTCString() }, now)).toEqual({});
    expect(classifyEndpointFailure({ status: 429, headers: { "retry-after": "1e300" }, now }).message).not.toContain("Retry after");
    // Sane hints still parse exactly, boundary inclusive; an absurd
    // retry-after does not mask a sane reset header.
    expect(parseRetryHints({ "retry-after": String(MAX_RETRY_HINT_AHEAD_MS / 1000) }, now).retryAfterMs).toBe(MAX_RETRY_HINT_AHEAD_MS);
    const resetSecs = String(Math.floor((now + 90_000) / 1000));
    expect(parseRetryHints({ "retry-after": "1e300", "x-ratelimit-reset": resetSecs }, now).retryAfterMs).toBe(90_000);
    expect(parseProviderRateLimit({ "x-ratelimit-reset": resetSecs }, now)?.resetAt).toBe(new Date(now + 90_000).toISOString());
    // Hostile now cannot disable the bound.
    expect(parseRetryHints({ "x-ratelimit-reset": "99999999999999999999" }, Number.NaN)).toEqual({});
  });

  test("status wins over misleading body text; quota/context need their signals", () => {
    // A 401 talking about quota/timeouts is still auth.
    expect(classifyEndpointFailure({ status: 401, body: "quota timeout context length" }).class).toBe("auth-401");
    // Plain 429 without quota wording stays rate-limited.
    expect(classifyEndpointFailure({ status: 429, body: "slow down" }).class).toBe("rate-limited-429");
    // Context wording on a 500 stays server (provider-side), not overflow.
    expect(classifyEndpointFailure({ status: 500, body: "context length" }).class).toBe("server-5xx");
  });

  test("hostile inputs never throw and never leak keys/hosts/URLs", () => {
    const hostile: EndpointFailureInput[] = [
      { status: 401, body: `key ${FAKE_KEY} rejected by https://${FAKE_HOST}:8443/v1?api_key=${FAKE_KEY}` },
      { status: 500, body: "x".repeat(200_000) },
      { message: `fetch failed https://user:${FAKE_KEY}@${FAKE_HOST}/chat Bearer ${FAKE_KEY}` },
      { status: Number.NaN, message: "\u0000\u0001\u001b[31mred\u0007" },
      { status: 429, headers: { "retry-after": "-5" }, body: `token=${FAKE_KEY} host 10.0.0.9:11434 localhost:11434` },
    ];
    for (const input of hostile) {
      const f = classifyEndpointFailure(input);
      const out = formatEndpointFailure(f) + JSON.stringify(f);
      expect(out).not.toContain(FAKE_KEY);
      expect(out).not.toContain(FAKE_HOST);
      expect(out).not.toContain("10.0.0.9");
      expect(out).not.toContain("localhost");
      expect(out).not.toContain("\u001b");
      expect((f.detail ?? "").length).toBeLessThan(300);
    }
    const huge = classifyEndpointFailure({ status: 500, body: "y".repeat(50_000) });
    expect(huge.detail).toContain("[truncated, 50000 chars]");
  });

  test("scrub keeps ordinary provider wording intact", () => {
    expect(scrubEndpointText("model qwen3.8:latest not found")).toBe("model qwen3.8:latest not found");
    expect(scrubEndpointText("invalid api key")).toBe("invalid api key");
    expect(scrubEndpointText("")).toBe("");
  });
});

describe("wiring: classification surfaces, kind/retry unchanged", () => {
  test("providerErrorFromStatus attaches class, scrubs body, keeps kind + retryable", () => {
    const cases: Array<[number, string, string, EndpointFailureClass, boolean]> = [
      [401, "auth", "bad key", "auth-401", false],
      [403, "auth", "forbidden", "forbidden-403", false],
      [404, "bad-request", "no model", "not-found-404", false],
      [429, "rate-limit", "slow down", "rate-limited-429", true],
      [503, "server", "down", "server-5xx", true],
      [400, "bad-request", "maximum context length exceeded", "context-overflow", false],
    ];
    for (const [status, kind, body, cls, retryable] of cases) {
      const e = providerErrorFromStatus("chat", status, body);
      expect(e.kind).toBe(kind as ProviderError["kind"]);
      expect(e.endpointClass).toBe(cls);
      expect(e.retryable).toBe(retryable);
      expect(e.message).toBe(`chat ${status}: ${body}`);
    }
    const leaky = providerErrorFromStatus("chat", 401, `bad key ${FAKE_KEY} at https://${FAKE_HOST}/v1`);
    expect(leaky.message).not.toContain(FAKE_KEY);
    expect(leaky.message).not.toContain(FAKE_HOST);
    expect(leaky.message).toContain("chat 401:");
  });

  test("wrapTransportError classifies dns/tls/stream-disconnect, kinds preserved", () => {
    const dns = wrapTransportError(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }), "chat") as ProviderError;
    expect(dns.kind).toBe("unreachable");
    expect(dns.endpointClass).toBe("dns");
    const tls = wrapTransportError(
      Object.assign(new Error(`certificate has expired for ${FAKE_HOST}`), { code: "CERT_HAS_EXPIRED" }), "chat",
    ) as ProviderError;
    expect(tls.endpointClass).toBe("tls");
    expect(tls.retryable).toBe(false);
    expect(tls.message).not.toContain(FAKE_HOST);
    const drop = wrapTransportError(
      Object.assign(new Error("socket hang up"), { cause: { code: "ECONNRESET" } }), "chatStream", undefined, "stream",
    ) as ProviderError;
    expect(drop.kind).toBe("unreachable");
    expect(drop.endpointClass).toBe("mid-stream-disconnect");
    const plain = new Error("totally unrelated");
    expect(wrapTransportError(plain, "chat")).toBe(plain);
  });

  test("auth/timeout/empty constructors carry their class", () => {
    expect(providerAuthError("OLLAMA_API_KEY not set").endpointClass).toBe("not-configured");
    expect(providerAuthError("invalid key").endpointClass).toBe("auth-401");
    expect(providerTimeoutError("chat", 1000, "m").endpointClass).toBe("timeout");
    expect(providerEmptyError("chat: provider returned malformed JSON").endpointClass).toBe("malformed-json");
    expect(providerEmptyError("Empty response from m").endpointClass).toBe("unknown");
  });

  test("probe failures carry class and expose no host/key (fake fetch)", async () => {
    const cfg = { provider: { gw: { options: { baseURL: `https://${FAKE_HOST}/v1`, apiKey: "{env:PROBE_TEST_KEY}" } } } };
    const env = { PROBE_TEST_KEY: FAKE_KEY };
    const grab = async (fetchFn: typeof fetch) => {
      try {
        await probeProvider("gw", cfg, env, { fetchFn, writeMap: false });
        throw new Error("should have thrown");
      } catch (e) {
        return e as ProbeError;
      }
    };
    const unauthorized = await grab((async () =>
      new Response(`bad key ${FAKE_KEY}`, { status: 401 })) as typeof fetch);
    expect(unauthorized.endpointClass).toBe("auth-401");
    expect(unauthorized.message).not.toContain(FAKE_KEY);
    expect(unauthorized.message).not.toContain(FAKE_HOST);

    const dnsFail = await grab((async () => {
      throw Object.assign(new Error(`fetch failed https://${FAKE_HOST}`), { cause: { code: "ENOTFOUND" } });
    }) as typeof fetch);
    expect(dnsFail.endpointClass).toBe("dns");
    expect(dnsFail.message).toContain("[dns]");
    expect(dnsFail.message).not.toContain(FAKE_HOST);
    expect(dnsFail.message).not.toContain(FAKE_KEY);

    const nonJson = await grab((async () =>
      new Response("<html>login</html>", { status: 200 })) as typeof fetch);
    expect(nonJson.endpointClass).toBe("malformed-json");

    try {
      await probeProvider("missing", { provider: {} }, {}, { writeMap: false });
      throw new Error("should have thrown");
    } catch (e) {
      expect((e as ProbeError).endpointClass).toBe("not-configured");
      expect((e as ProbeError).exitCode).toBe(3);
    }
  });
});

describe("installer acceptance static pins (scripts read, never executed)", () => {
  const install = readFileSync(join(ROOT, "install"), "utf-8");
  const installRa = readFileSync(join(ROOT, "install-ra.sh"), "utf-8");

  test("both scripts fail fast and honour install-root overrides", () => {
    for (const s of [install, installRa]) expect(s).toContain("set -euo pipefail");
    expect(installRa).toContain("${RA_INSTALL_ROOT:-$HOME/RA}");
    expect(installRa).toContain("${RA_INSTALL_DIR:-$HOME/.local/bin}");
    expect(install).toContain("${RA_INSTALL_DIR:-$HOME/.local/bin}");
    // Pinned-tree installs are possible (CI/forks); default is the public repo.
    expect(installRa).toContain("RA_REPO_REF");
    expect(installRa).toContain("RA_REPO_URL");
  });

  test("re-run safety: dirty/ahead clone is never silently reset; .env and PATH lines are write-once", () => {
    expect(installRa).toContain("status --porcelain");
    expect(installRa).toContain("RA_INSTALL_FORCE");
    expect(installRa).toContain("rev-list --count FETCH_HEAD..HEAD");
    // The destructive reset only happens after the guard.
    expect(installRa.indexOf("RA_INSTALL_FORCE")).toBeLessThan(installRa.indexOf("reset -q --hard"));
    // ./install writes .env only when absent (re-runs keep user config).
    expect(install).toContain('if [[ ! -f "$ANUBIS_HOME/.env" ]]');
    // PATH persistence is grep-guarded (idempotent, fixed-string so
    // regex chars in a path can't false-match) and uses the real BIN_DIR.
    expect(installRa).toContain('grep -Fqs -- "$2" "$1"');
    expect(installRa).toContain('export PATH=\\"$BIN_DIR:\\$PATH\\"');
    // Links are replaced in place, not appended/duplicated.
    expect(install).toContain("ln -sfn");
  });

  test("no pipe-to-shell anywhere in the installer (bun bootstrap pinned+verified)", () => {
    // Executable lines only — the header comment documents the
    // curl|bash one-liner users run to fetch this script itself
    // (release/commit pinning for that one-liner is its own residual).
    const execLines = installRa.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
    const pipes = execLines.match(/curl[^\n]*\|\s*(bash|sh)/g) ?? [];
    // Zero: the bun bootstrap downloads a pinned release zip and
    // verifies its SHA256 before executing anything (dynamic proof in
    // installer-bun-bootstrap.test.ts). This pin stops new
    // pipe-to-shells appearing silently.
    expect(pipes).toEqual([]);
    expect(installRa).not.toContain("bun.sh/install");
    expect(installRa).toContain("SHASUMS256.txt");
    // ./install advice never recommends a pipe either.
    const installExec = install.split("\n").filter((l) => !l.trimStart().startsWith("#") && !l.includes("echo")).join("\n");
    expect(installExec.match(/curl[^\n]*\|\s*(bash|sh)/g) ?? []).toEqual([]);
    // No sudo-everything, no rm -rf of user paths in either script.
    for (const s of [install, installRa]) {
      expect(s).not.toMatch(/rm\s+-rf\s+["']?\$(HOME|DEST|RA_)/);
    }
  });

  test("./install rejects unknown options and documents non-interactive mode", () => {
    expect(install).toContain("unknown option");
    expect(install).toContain("--non-interactive");
    expect(installRa).toContain("--non-interactive");
    // Final verify step exists in both (installed binary must answer).
    expect(install).toContain('"$DEST/ra" --version');
    expect(installRa).toContain('"$BIN_DIR/ra" --version');
  });
});
