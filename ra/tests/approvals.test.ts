// tests/approvals.test.ts — P8 W1-B1 interactive approvals.
//
// Pins: broker modes (auto/read-only/plan), headless ask fails closed
// BY NAME (W2 law), session + always grants (always persists a rule
// to the resolved config), prompt rendering (tool + args + diff),
// key parsing, the cannot-check ask seam, and the agent-level
// regression: config `ask` no longer silently denies — it prompts
// when a surface exists and names the missing surface when not.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApprovalBroker,
  bashPrefixFor,
  brokerFromConfig,
  parseApprovalKey,
  persistApprovalRule,
  renderApprovalPrompt,
  type ApprovalDecision,
  type ApprovalRequest,
} from "../src/approvals.ts";
import { runTaskAgent } from "../src/agent.ts";
import type { RaConfig } from "../../anubis/src/config.ts";

const req = (over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  tool: "bash",
  summary: "bash: git status",
  detail: "git status --short",
  bashPrefix: "git status",
  reason: "permission-ask",
  ...over,
});

describe("approval broker (unit)", () => {
  test("auto mode allows without a surface", async () => {
    const b = new ApprovalBroker({ mode: "auto" });
    expect(await b.ask(req())).toBe(true);
    expect(b.events.map((e) => e.type)).toEqual(["approval.requested", "approval.decided"]);
  });

  test("headless ask fails closed BY NAME with the unblock", async () => {
    const b = new ApprovalBroker({ mode: "ask" });
    expect(await b.ask(req())).toBe(false);
    expect(b.lastDenial).toContain("no interactive approval surface");
    expect(b.lastDenial).toContain("--auto-approve");
    expect(b.lastDenial).toContain("bash");
  });

  test("read-only mode denies writes by name, check-ask still routes", async () => {
    const b = new ApprovalBroker({ mode: "read-only" });
    expect(await b.ask(req({ tool: "write", reason: "permission-ask" }))).toBe(false);
    expect(b.lastDenial).toContain("read-only");
    expect(await b.askCheck("lint", "linter missing")).toBe(false);
    expect(b.lastDenial).toContain("no interactive approval surface");
  });

  test("surface decisions: once does not grant, session grants, deny names itself", async () => {
    const decisions: ApprovalDecision[] = ["allow-once", "allow-once", "allow-session", "deny"];
    let prompts = 0;
    const b = new ApprovalBroker({ mode: "ask", surface: async () => decisions[prompts++]! });
    expect(await b.ask(req())).toBe(true);
    expect(await b.ask(req())).toBe(true); // prompted again: once ≠ grant
    expect(prompts).toBe(2);
    expect(await b.ask(req())).toBe(true); // session grant taken
    expect(await b.ask(req())).toBe(true); // granted, no prompt
    expect(prompts).toBe(3);
    expect(await b.ask(req({ tool: "write", summary: "write x" }))).toBe(false);
    expect(b.lastDenial).toContain("denied by user");
  });

  test("always persists a bash prefix rule to the config file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-approvals-"));
    const configPath = join(dir, "ra.json");
    writeFileSync(configPath, JSON.stringify({ model: "x/y" }), "utf-8");
    try {
      const b = new ApprovalBroker({ mode: "ask", configPath, surface: async () => "allow-always" });
      expect(await b.ask(req())).toBe(true);
      const cfg = JSON.parse(readFileSync(configPath, "utf-8")) as { permission?: { bashPrefixes?: string[] } };
      expect(cfg.permission?.bashPrefixes).toContain("git status");
      // A fresh broker built from that config honours the prefix.
      const b2 = brokerFromConfig({ permission: { bashPrefixes: cfg.permission!.bashPrefixes } } as unknown as RaConfig, { mode: "ask" });
      expect(await b2.ask(req())).toBe(true);
      expect(await b2.ask(req({ bashPrefix: "rm -rf", summary: "bash: rm -rf /", detail: "rm -rf /" }))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persistApprovalRule is atomic and merges tool rules", () => {
    const dir = mkdtempSync(join(tmpdir(), "ra-approvals-rule-"));
    const configPath = join(dir, "ra.json");
    writeFileSync(configPath, "{}", "utf-8");
    try {
      persistApprovalRule(configPath, { tool: "write" });
      persistApprovalRule(configPath, { tool: "write" });
      const cfg = JSON.parse(readFileSync(configPath, "utf-8")) as { permission?: { tool?: Record<string, string> } };
      expect(cfg.permission?.tool?.write).toBe("allow");
      expect(existsSync(`${configPath}.tmp.${process.pid}`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cannot-check seam: sync checkAsk denies by name, askCheck prompts", async () => {
    const headless = new ApprovalBroker({ mode: "ask" });
    expect(headless.checkAsk("typecheck", "tsc not found")).toBe(false);
    expect(headless.lastDenial).toContain("typecheck");
    let prompted = "";
    const interactive = new ApprovalBroker({
      mode: "ask",
      surface: async (r) => {
        prompted = r.summary;
        return "allow-once";
      },
    });
    expect(await interactive.askCheck("typecheck", "tsc not found")).toBe(true);
    expect(prompted).toBe("typecheck");
  });

  test("prompt rendering shows tool, args, diff and the four choices", () => {
    const lines = renderApprovalPrompt(
      req({ tool: "edit", summary: "edit src/a.ts", diffPreview: "- old line\n+ new line", reason: "edit-review" }),
    ).join("\n");
    expect(lines).toContain("edit");
    expect(lines).toContain("src/a.ts");
    expect(lines).toContain("+ new line");
    expect(lines).toContain("[y] allow once");
    expect(lines).toContain("[s] allow session");
    expect(lines).toContain("[a] always");
    expect(lines).toContain("[n] deny");
  });

  test("key parsing + bash prefix extraction", () => {
    expect(parseApprovalKey("y")).toBe("allow-once");
    expect(parseApprovalKey("s")).toBe("allow-session");
    expect(parseApprovalKey("a")).toBe("allow-always");
    expect(parseApprovalKey("n")).toBe("deny");
    expect(parseApprovalKey("?")).toBeNull();
    expect(bashPrefixFor("git status --short")).toBe("git status");
    expect(bashPrefixFor("ls -la")).toBe("ls");
    expect(bashPrefixFor("npm run test")).toBe("npm run");
  });
});

// ------------------------------------------------------------ agent-level

function sse(content: string, model?: string): Response {
  const payload = JSON.stringify({
    model,
    choices: [{ delta: { content } }],
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
  });
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
}

function startScriptedProvider(script: (assistantText: string) => string) {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "claude-sonnet-5.5" }] });
      if (url.pathname === "/v1/chat/completions") {
        const body = (await req.json()) as { model?: string; messages?: Array<{ role: string; content: string }> };
        const assistantText = (body.messages ?? []).filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
        return sse(script(assistantText), body.model);
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://localhost:${server.port}/v1` };
}

function askConfig(url: string): RaConfig {
  return {
    model: "fakelan/claude-sonnet-5.5",
    small_model: "fakelan/claude-sonnet-5.5",
    agent: { ptah: { model: "fakelan/claude-sonnet-5.5" } },
    provider: { fakelan: { options: { baseURL: url }, models: { "claude-sonnet-5.5": { context: 200_000 } } } },
    permission: { tool: { write: "ask" } },
    capability_router: { enabled: false },
    context: { adaptive: false },
  } as unknown as RaConfig;
}

describe("agent ask routing (scripted fake provider)", () => {
  const writeScript = (seen: string) =>
    seen.includes("WRITE asked.txt") ? "DONE stopped" : "WRITE asked.txt\n```\nasked content\n```";

  test("config ask + no surface: named denial, file never written", async () => {
    const { server, url } = startScriptedProvider(writeScript);
    const cwd = mkdtempSync(join(tmpdir(), "ra-ask-headless-"));
    try {
      await runTaskAgent("ptah", "write asked.txt", askConfig(url), { cwd }, {}, { maxSteps: 4 }).catch(() => undefined);
      expect(existsSync(join(cwd, "asked.txt"))).toBe(false);
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("config ask + surface allow-once: prompt sees tool+args+diff, file written", async () => {
    const { server, url } = startScriptedProvider(writeScript);
    const cwd = mkdtempSync(join(tmpdir(), "ra-ask-prompt-"));
    const seen: ApprovalRequest[] = [];
    const broker = new ApprovalBroker({
      mode: "ask",
      surface: async (r) => {
        seen.push(r);
        return "allow-once";
      },
    });
    try {
      const result = await runTaskAgent("ptah", "write asked.txt", askConfig(url), { cwd }, {}, { maxSteps: 4, approvals: broker });
      expect(result.output).toContain("stopped");
      expect(seen.length).toBeGreaterThan(0);
      expect(seen[0]!.tool).toBe("write");
      expect(seen[0]!.summary + (seen[0]!.detail ?? "")).toContain("asked.txt");
      expect(seen[0]!.diffPreview ?? "").toContain("asked content");
      expect(existsSync(join(cwd, "asked.txt"))).toBe(true);
      expect(broker.events.some((e) => e.type === "approval.decided" && e.decision === "allow-once")).toBe(true);
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("config ask + surface deny: denial named, file never written", async () => {
    const { server, url } = startScriptedProvider(writeScript);
    const cwd = mkdtempSync(join(tmpdir(), "ra-ask-deny-"));
    const broker = new ApprovalBroker({ mode: "ask", surface: async () => "deny" });
    try {
      await runTaskAgent("ptah", "write asked.txt", askConfig(url), { cwd }, {}, { maxSteps: 4, approvals: broker }).catch(() => undefined);
      expect(existsSync(join(cwd, "asked.txt"))).toBe(false);
      expect(broker.lastDenial).toContain("denied by user");
    } finally {
      server.stop(true);
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
