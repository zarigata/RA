// W1-m residual (2026-12-24): airgap.ts is a security gate, but
// null config/env and hostile getters raw-threw, a junk/cloud
// small model passed through localizeModel, any `ollama*` prefix
// counted as local, and isLocalUrl was an unanchored substring
// regex — localhost.evil.com / 127.0.0.1.evil.com / 10.evil.com /
// example.com/localhost all counted as local (fail OPEN in
// air-gapped webfetch). Now junk fails closed; normal behaviour
// unchanged.

import { describe, expect, test } from "bun:test";
import {
  isAirgapped, localizeModel, isLocalUrl,
  AIRGAP_FALLBACK_MODEL, AIRGAP_MODEL_MAX_CHARS, AIRGAP_HOST_MAX_CHARS,
} from "../src/airgap.ts";
import { toolWebFetch } from "../src/tools/index.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const base: RaConfig = { agent: {}, model: "ollama-cloud/glm-5.2" };
const hostile = (key: string) =>
  Object.defineProperty({}, key, { get() { throw new Error("boom"); } });

describe("airgap entry bounds (W1-m)", () => {
  test("isAirgapped: junk/unreadable restricts, never raw-throws", () => {
    for (const junk of [null, undefined, 42, "x", true, Symbol("x")]) {
      expect(isAirgapped(junk as never, {})).toBe(true);
    }
    // (undefined env takes the process.env default, by design.)
    for (const junk of [null, 42, "x", true, Symbol("x")]) {
      expect(isAirgapped(base, junk as never)).toBe(true);
    }
    expect(isAirgapped(hostile("airgap") as never, {})).toBe(true);
    expect(isAirgapped(base, hostile("RA_AIRGAP") as never)).toBe(true);
    // Unrecognised defined values are unreadable intent: restrict.
    expect(isAirgapped({ ...base, airgap: "true" as never }, {})).toBe(true);
    expect(isAirgapped(base, { RA_AIRGAP: "yes" })).toBe(true);
    expect(isAirgapped(base, { RA_AIRGAP: 1 as never })).toBe(true);
  });

  test("isAirgapped: normal config/env unchanged", () => {
    expect(isAirgapped({ ...base, airgap: true }, {})).toBe(true);
    expect(isAirgapped({ ...base, airgap: false }, {})).toBe(false);
    expect(isAirgapped(base, {})).toBe(false);
    expect(isAirgapped(base, { RA_AIRGAP: "1" })).toBe(true);
    expect(isAirgapped(base, { RA_AIRGAP: "true" })).toBe(true);
    expect(isAirgapped(base, { RA_AIRGAP: "0" })).toBe(false);
    expect(isAirgapped(base, { RA_AIRGAP: "false" })).toBe(false);
    expect(isAirgapped(base, { RA_AIRGAP: "" })).toBe(false);
  });

  test("localizeModel: junk/cloud small never passes through", () => {
    const small = "ollama-lan/gpt-oss:20b";
    for (const junk of [null, undefined, 42, {}, [], "", "/x", "ollama-lan/", "a\u0000b", "x".repeat(AIRGAP_MODEL_MAX_CHARS + 1)]) {
      expect(localizeModel(junk as never, small)).toBe(small);
      expect(localizeModel("zai/glm-5.2", junk as never)).toBe(AIRGAP_FALLBACK_MODEL);
    }
    // A cloud small model must not defeat the gate.
    expect(localizeModel("zai/glm-5.2", "anthropic/claude")).toBe(AIRGAP_FALLBACK_MODEL);
    expect(localizeModel("zai/glm-5.2", "ollama-cloud/glm-5.2")).toBe(AIRGAP_FALLBACK_MODEL);
    // Unknown ollama* providers are not proven local.
    expect(localizeModel("ollamafoo/glm", small)).toBe(small);
    expect(localizeModel("ollama-remote/glm", small)).toBe(small);
  });

  test("localizeModel: normal local/cloud routing unchanged", () => {
    const small = "ollama-lan/gpt-oss:20b";
    expect(localizeModel("ollama-cloud/glm-5.2", small)).toBe(small);
    expect(localizeModel("cloud/glm-5.2", small)).toBe(small);
    expect(localizeModel("zai/glm-5.2", small)).toBe(small);
    expect(localizeModel("ollama-lan/gpt-oss:20b", small)).toBe("ollama-lan/gpt-oss:20b");
    expect(localizeModel("ollama/qwen3:8b", small)).toBe("ollama/qwen3:8b");
    expect(localizeModel("qwen3:8b", small)).toBe("qwen3:8b");
    const atCap = "a".repeat(AIRGAP_MODEL_MAX_CHARS);
    expect(localizeModel(atCap, small)).toBe(atCap);
  });

  test("isLocalUrl: public hostnames containing local substrings are NOT local", () => {
    for (const h of [
      "localhost.evil.com", "evil-localhost.com", "127.0.0.1.evil.com",
      "192.168.evil.com", "10.evil.com", "172.16.evil.com",
      "example.com/localhost", "example.com?x=127.0.0.1",
      "localhost@evil.com", "192.168.1.999", "10.999.999.999",
      "172.32.0.1", "172.15.0.1", "169.254.169.254", "8.8.8.8",
      "0177.0.0.1", "2130706433", "0.0.0.0", "[fe80::1]", "[fd00::1]",
      "[::ffff:808:808]", "localhost:99999", "localhost:abc",
      "https://localhost.evil.com/x", "https://example.com/localhost",
    ]) {
      expect(isLocalUrl(h)).toBe(false);
    }
    for (const junk of [null, undefined, 42, true, {}, [], Symbol("x"), "", " ", "a b", "x".repeat(AIRGAP_HOST_MAX_CHARS + 1)]) {
      expect(isLocalUrl(junk as never)).toBe(false);
    }
    expect(isLocalUrl({ toString: () => "localhost" } as never)).toBe(false);
  });

  test("isLocalUrl: genuine local/LAN hosts still local; webfetch gate holds", async () => {
    for (const h of [
      "localhost", "localhost:11434", "foo.localhost", "localhost.",
      "127.0.0.1", "127.0.0.1:11434", "127.5.0.9", "10.0.0.1",
      "192.168.1.42", "172.16.0.1", "172.31.255.255", "[::1]",
      "[::1]:11434", "[::ffff:7f00:1]", "[::ffff:127.0.0.1]",
      "https://127.0.0.1:11434/api", "http://[::1]:11434/",
    ]) {
      expect(isLocalUrl(h)).toBe(true);
    }
    // The gate itself: air-gapped webfetch refuses the lookalike
    // host without any fetch, and the error names the host.
    let fetched = false;
    const out = await toolWebFetch("https://localhost.evil.com/x", 1000, true, undefined,
      (async () => { fetched = true; return new Response("no"); }) as never);
    expect(out).toContain("blocked in air-gapped mode");
    expect(fetched).toBe(false);
  });
});
