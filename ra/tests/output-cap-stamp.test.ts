// tests/output-cap-stamp.test.ts — P11.4 residual: output cap stamp.
//
// The settings record claimed "not-sent-provider-default" for every
// run, but the native Anthropic wire REQUIRES max_tokens: the client
// always sends it (default, or the agent's thinking-budget
// companion). Pins: only an explicitly recorded wire derives the
// sent cap (profile family alone never does — gateway Claude sends
// none), given caps outrank the wire default, hostile wire strings
// derive nothing and never stamp, bench/CLI callers stamp the wire
// only where claude/* routing is known, and the stamped number is
// the same constant the wire builder sends (single source).

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { genericProfile } from "../src/harness/matrix.ts";
import { buildResolvedConfig, formatResolvedConfig } from "../src/harness/resolved-config.ts";
import { benchSettingsInputs } from "../src/bench/run.ts";
import { ANTHROPIC_DEFAULT_MAX_TOKENS } from "../../anubis/src/context-limits.ts";
import { buildAnthropicRequest } from "../../anubis/src/anthropic.ts";
import { isClaudeModel } from "../../anubis/src/model-id.ts";

const limits = (input: Parameters<typeof buildResolvedConfig>[0]) =>
  buildResolvedConfig(input).settings.contextLimits;

describe("output cap stamp (P11.4 residual)", () => {
  test("anthropic wire, thinking budget rides: sent = budget + default headroom", () => {
    // Generic profile, builder/volume: effort medium -> budget 8192.
    const c = limits({ servedModel: "claude/claude-sonnet-4-5", profile: genericProfile(), outputWireKind: "anthropic" });
    expect(c.outputSource).toBe("wire-default");
    expect(c.givenOutputTokens).toBeNull();
    expect(c.sentOutputTokens).toBe(8192 + ANTHROPIC_DEFAULT_MAX_TOKENS);
  });

  test("anthropic wire, effort none: sent = client default exactly", () => {
    const p = { ...genericProfile(), reasoning: "none" as const, tier: "local-small" as const };
    const c = limits({ servedModel: "claude/x", profile: p, outputWireKind: "anthropic" });
    expect(c.outputSource).toBe("wire-default");
    expect(c.sentOutputTokens).toBe(ANTHROPIC_DEFAULT_MAX_TOKENS);
    // Single source: the wire builder sends the same default.
    const req = buildAnthropicRequest("https://example.invalid/v1", "k", "m", [{ role: "user", content: "hi" }]);
    expect(req.body.max_tokens).toBe(c.sentOutputTokens);
  });

  test("given cap outranks wire default; sent = given", () => {
    const c = limits({
      servedModel: "claude/x", profile: genericProfile(),
      outputWireKind: "anthropic", givenOutputTokens: 4096,
    });
    expect(c.outputSource).toBe("given");
    expect(c.sentOutputTokens).toBe(4096);
  });

  test("no recorded wire: not-sent, even for an anthropic-family profile", () => {
    const p = { ...genericProfile(), family: "anthropic" };
    const c = limits({ servedModel: "gateway/claude-sonnet-4-5", profile: p });
    expect(c.outputSource).toBe("not-sent-provider-default");
    expect(c.sentOutputTokens).toBeNull();
  });

  test("non-anthropic wires send no cap", () => {
    for (const wire of ["openai-compat", "ollama", "cloud", ""]) {
      const c = limits({ servedModel: "gateway/x", profile: genericProfile(), outputWireKind: wire });
      expect(c.outputSource).toBe("not-sent-provider-default");
      expect(c.sentOutputTokens).toBeNull();
    }
  });

  test("hostile wire string derives nothing and never stamps", () => {
    const hostile = "https://secret-gateway.invalid:8443/v1 api_key=supersecretvalue123";
    const c = buildResolvedConfig({
      servedModel: "gateway/x", profile: genericProfile(), outputWireKind: hostile,
    });
    expect(c.settings.contextLimits.outputSource).toBe("not-sent-provider-default");
    expect(JSON.stringify(c)).not.toContain("supersecretvalue123");
    expect(JSON.stringify(c)).not.toContain("secret-gateway");
    const huge = limits({
      servedModel: "gateway/x", profile: genericProfile(),
      outputWireKind: "x".repeat(100_000),
    });
    expect(huge.sentOutputTokens).toBeNull();
  });

  test("format line names wire-default with the sent number", () => {
    const c = buildResolvedConfig({
      servedModel: "claude/x", profile: genericProfile(), outputWireKind: "anthropic",
    });
    expect(formatResolvedConfig(c)).toContain(`output wire-default (${c.settings.contextLimits.sentOutputTokens})`);
  });

  test("bench inputs: wire stamps only on live lane with claude/* model", () => {
    const live = { config: {}, env: {} } as Parameters<typeof benchSettingsInputs>[1];
    expect(benchSettingsInputs({ model: "claude/claude-sonnet-4-5" }, live).outputWireKind).toBe("anthropic");
    expect(benchSettingsInputs({ model: "anthropic/claude-opus-4-5" }, live).outputWireKind).toBe("anthropic");
    // Gateway-served Claude weights: no cap sent, no stamp.
    expect(benchSettingsInputs({ model: "gateway/claude-sonnet-4-5" }, live).outputWireKind).toBeUndefined();
    // Recorded lane runs nothing here.
    expect(benchSettingsInputs({ model: "claude/claude-sonnet-4-5" }).outputWireKind).toBeUndefined();
  });

  test("isClaudeModel routing predicate (single source)", () => {
    expect(isClaudeModel("claude/claude-sonnet-4-5")).toBe(true);
    expect(isClaudeModel("Anthropic/claude-opus-4-5")).toBe(true);
    expect(isClaudeModel("gateway/claude-sonnet-4-5")).toBe(false);
    expect(isClaudeModel("claude-sonnet-4-5")).toBe(false);
    expect(isClaudeModel("")).toBe(false);
  });

  test("CLI config: claude/* target stamps wire-default, gateway target does not", () => {
    const CLI = join(import.meta.dir, "..", "src", "cli.ts");
    const run = (model: string) => {
      const r = spawnSync(process.execPath, [CLI, "harness", "config", model, "--json"], {
        encoding: "utf-8", timeout: 60_000,
      });
      expect(r.status).toBe(0);
      return JSON.parse(r.stdout).config.settings.contextLimits;
    };
    const claude = run("claude/claude-sonnet-4-5");
    expect(claude.outputSource).toBe("wire-default");
    expect(claude.sentOutputTokens).toBeGreaterThanOrEqual(ANTHROPIC_DEFAULT_MAX_TOKENS);
    const gateway = run("gateway/claude-sonnet-4-5");
    expect(gateway.outputSource).toBe("not-sent-provider-default");
    expect(gateway.sentOutputTokens).toBeNull();
  }, 60_000);
});
