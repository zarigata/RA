// permission-escalation-core-bounds.test.ts — W1-m: permission /
// approvals / escalation core null/hostile-shape bounds. Hostile
// shapes must never throw raw and never grant: unreadable = deny /
// ask / exclude-all. Normal behaviour pinned byte-identical.
// Recorded/local only — no model calls (mocked surface/transport).

import { describe, test, expect } from "bun:test";
import {
  TOOL_VERBS, toolPermission, canRunTool, restrictedTools,
  resolveCapabilities, assertTool, assertBash, splitShellSegments,
} from "../src/permission.ts";
import {
  PERMISSION_MODES, APPROVAL_CHOICES, isPermissionMode, bashPrefixFor,
  bashPrefixMatches, persistedRulesFromConfig, ApprovalBroker,
  brokerFromConfig, parseApprovalKey, renderApprovalPrompt, editDiffPreview,
} from "../src/approvals.ts";
import {
  sanitizeText, pathExcluded, loadIgnorePatterns, buildEscalationPackage,
  parseMentorResponse, selectEscalation, EscalationController,
  evaluateCompletion, runIndependentVerification, runEscalation,
  recordEscalationOutcome,
} from "../src/escalation.ts";
import { permissionRows, formatPermissions } from "../src/permissions-view.ts";

const N = null as never;
const SYM = Symbol("x") as never;
const THROWER = { toString() { throw new Error("boom"); } } as never;
const getter = (key: string) => Object.defineProperty({}, key, { get() { throw new Error("boom"); } }) as never;
const req = (tool = "bash", extra: object = {}) => ({ tool, summary: "run it", reason: "permission-ask", ...extra }) as never;

describe("permission core bounds", () => {
  test("toolPermission unreadable/invalid = ask, never allow, never throws", () => {
    for (const bad of [N, undefined, 123, "x", [], getter("permission")]) {
      expect(toolPermission(bad as never, "bash")).toBe("ask");
    }
    expect(toolPermission({} as never, "bash")).toBe("allow");
    expect(toolPermission({ permission: { tool: { bash: "deny" } } } as never, "bash")).toBe("deny");
    expect(toolPermission({ permission: { tool: { bash: "bogus" } } } as never, "bash")).toBe("ask");
    expect(toolPermission({ permission: { tool: { bash: 123 } } } as never, "bash")).toBe("ask");
    expect(toolPermission({ permission: { tool: "bash" } } as never, "bash")).toBe("ask");
    expect(toolPermission({ permission: { tool: { "*": "ask", edit: "deny" } } } as never, "write")).toBe("deny");
    expect(toolPermission({} as never, N)).toBe("ask");
    expect(toolPermission({} as never, THROWER)).toBe("ask");
  });

  test("canRunTool: only exact allow / exact-true approval grants", () => {
    const ask = { permission: { tool: { bash: "ask" } } } as never;
    const bogus = { permission: { tool: { bash: "bogus" } } } as never;
    expect(canRunTool(bogus, "bash", { autoApprove: true })).toBe(true); // ask + autoApprove
    expect(canRunTool(bogus, "bash")).toBe(false);
    expect(canRunTool(N, "bash")).toBe(false);
    expect(canRunTool(ask, "bash", { autoApprove: "yes" as never })).toBe(false);
    expect(canRunTool(ask, "bash", { onAsk: (() => "yes") as never })).toBe(false);
    expect(canRunTool(ask, "bash", { onAsk: () => true })).toBe(true);
    expect(canRunTool(ask, "bash", { onAsk: () => { throw new Error("boom"); } })).toBe(false);
    expect(canRunTool(ask, "bash", N)).toBe(false);
    expect(canRunTool({ permission: { tool: { bash: "allow" } } } as never, "bash")).toBe(true);
    expect(canRunTool({ permission: { tool: { bash: "deny" } } } as never, "bash", { autoApprove: true })).toBe(false);
  });

  test("resolveCapabilities hostile shapes deny, never widen, never throw", () => {
    const dead = resolveCapabilities(N);
    expect(dead.readOnly).toBe(true);
    expect([...dead.tools]).toEqual(["done"]);
    expect([...resolveCapabilities({} as never, N).tools]).toEqual(["done"]);
    expect([...resolveCapabilities({} as never, {}, "bash" as never).tools]).toEqual(["done"]);
    expect([...resolveCapabilities({} as never, {}, [N, 123, "READ"] as never).tools].sort()).toEqual(["done", "read"]);
    const bogusRole = resolveCapabilities({} as never, { bash: "bogus" } as never);
    expect(bogusRole.tools.has("bash")).toBe(true); // ask keeps capability; broker decides
    expect(resolveCapabilities({} as never, { bash: "deny" }).tools.has("bash")).toBe(false);
    const parent = { tools: "readbash", readOnly: false, bashLayers: "x" } as never;
    const narrowed = resolveCapabilities({} as never, {}, undefined, [], parent);
    expect([...narrowed.tools]).toEqual(["done"]);
    expect(() => assertBash(narrowed, "ls")).toThrow(/not permitted/);
    const badRules = resolveCapabilities({} as never, {}, undefined, "git" as never);
    expect(() => assertBash(badRules, "git status")).toThrow(/not permitted/);
    const ok = resolveCapabilities({} as never);
    expect(ok.tools.has("bash")).toBe(true);
    expect(ok.readOnly).toBe(false);
  });

  test("assertTool/assertBash/splitShellSegments hostile = named denial / cannot-check", () => {
    expect(splitShellSegments(N)).toBeNull();
    expect(splitShellSegments("ls && pwd")).toEqual(["ls", "pwd"]);
    expect(() => assertTool({} as never, "bash")).toThrow(/not permitted/);
    expect(() => assertTool({ tools: "bash" } as never, "bash")).toThrow(/not permitted/);
    expect(() => assertTool(undefined, "bash")).not.toThrow();
    const caps = resolveCapabilities({} as never, {}, undefined, [{ pattern: "git *", level: "allow" }]);
    expect(() => assertBash(caps, N)).toThrow(/not permitted/);
    expect(() => assertBash(caps, "")).toThrow(/not permitted/);
    expect(() => assertBash({ tools: new Set(), readOnly: false, bashLayers: "x" } as never, "ls")).toThrow(/not permitted/);
    expect(() => assertBash({ tools: new Set(), readOnly: false, bashLayers: [{ rules: "git", fallback: "allow" }] } as never, "ls")).toThrow(/not permitted/);
    expect(() => assertBash({ tools: new Set(), readOnly: false, bashLayers: [{ rules: [{ pattern: 1, level: "allow" }, N], fallback: "bogus" }] } as never, "ls")).toThrow(/not permitted/);
    expect(() => assertBash(undefined, "ls")).not.toThrow();
  });

  test("registries frozen; restrictedTools/rows hostile-safe", () => {
    expect(Object.isFrozen(TOOL_VERBS)).toBe(true);
    expect(() => (TOOL_VERBS as string[]).push("evil")).toThrow();
    expect(restrictedTools(N)).toEqual([]);
    expect(restrictedTools({ permission: { tool: { bash: "deny", read: "allow", edit: "bogus" } } } as never).sort()).toEqual(["bash", "edit"]);
    expect(permissionRows(N, N).every((r) => r.level === "ask")).toBe(true);
    expect(formatPermissions(N, THROWER)).toContain("mode: ask");
    expect(formatPermissions({ permission: "x" } as never, "/tmp/ra.json")).toContain("persisted bash prefixes");
  });

  test("permissions viewer: throwing getters/proxies never crash, defaults named", () => {
    const proxy = { permission: { tool: new Proxy({}, { get() { throw new Error("boom"); } }) } } as never;
    for (const bad of [getter("permission"), getter("edit_review"), getter("sandbox"),
      { permission: getter("mode") }, { sandbox: getter("mode") },
      { permission: getter("tool") }, { permission: { tool: getter("bash") } }, proxy] as never[]) {
      expect(() => formatPermissions(bad, "/tmp/ra.json")).not.toThrow();
      expect(formatPermissions(bad, "/tmp/ra.json")).toContain("mode: ask");
      expect(() => permissionRows(bad, "/tmp/ra.json")).not.toThrow();
    }
    expect(permissionRows(getter("permission"), "/x").every((r) => r.source === "default")).toBe(true);
  });

  test("permissions viewer: blank/non-string fields default, falsy rule still config-sourced", () => {
    const blank = formatPermissions({ permission: { mode: "" }, edit_review: {}, sandbox: { mode: 1, network: null } } as never, "/x");
    expect(blank).toContain("mode: ask");
    expect(blank).toContain("edit review: auto");
    expect(blank).toContain("sandbox: mode=workspace-write network=deny");
    const falsy = permissionRows({ permission: { tool: { bash: 0, "*": false } } } as never, "/tmp/ra.json");
    expect(falsy.find((r) => r.tool === "bash")).toMatchObject({ level: "ask", source: "config /tmp/ra.json" });
    expect(falsy.find((r) => r.tool === "read")?.source).toBe("config /tmp/ra.json (wildcard *)");
    const normal = formatPermissions({ permission: { mode: "auto", tool: { bash: "deny" } }, edit_review: "manual" } as never, "/tmp/ra.json");
    expect(normal).toContain("mode: auto");
    expect(normal).toContain("edit review: manual");
  });
});

describe("approvals core bounds", () => {
  test("mode/key/prefix helpers hostile-safe, registries frozen", () => {
    expect(Object.isFrozen(PERMISSION_MODES)).toBe(true);
    expect(Object.isFrozen(APPROVAL_CHOICES)).toBe(true);
    expect(() => (PERMISSION_MODES as string[]).push("auto2")).toThrow();
    for (const bad of [N, undefined, 123, SYM, "AUTO", ""]) expect(isPermissionMode(bad as never)).toBe(false);
    expect(isPermissionMode("auto")).toBe(true);
    expect(bashPrefixFor(N)).toBe("");
    expect(bashPrefixFor("git status --short")).toBe("git status");
    expect(bashPrefixFor("ls -la")).toBe("ls");
    expect(bashPrefixMatches("git" as never, "git status")).toBe(false);
    expect(bashPrefixMatches(["git"], N)).toBe(false);
    expect(bashPrefixMatches([N, "", " git", "git"] as never, "git status")).toBe(true);
    expect(bashPrefixMatches(["g"], "git status")).toBe(false);
    for (const bad of [N, undefined, 123, SYM, THROWER]) expect(parseApprovalKey(bad as never)).toBeNull();
    expect(parseApprovalKey("")).toBe("allow-once");
    expect(parseApprovalKey("n")).toBe("deny");
  });

  test("persistedRulesFromConfig hostile = empty, string never char-splits", () => {
    expect(persistedRulesFromConfig(N)).toEqual({ tools: new Set(), bashPrefixes: [] });
    expect(persistedRulesFromConfig(getter("permission"))).toEqual({ tools: new Set(), bashPrefixes: [] });
    const r = persistedRulesFromConfig({ permission: { tool: { bash: "allow", edit: "ask" }, bashPrefixes: "git" } } as never);
    expect([...r.tools]).toEqual(["bash"]);
    expect(r.bashPrefixes).toEqual([]);
    const r2 = persistedRulesFromConfig({ permission: { tool: {}, bashPrefixes: ["git", "", 1, N] } } as never);
    expect(r2.bashPrefixes).toEqual(["git"]);
  });

  test("broker hostile opts never grant: string grants, bogus mode/decision, throwing surface/event", async () => {
    const strung = new ApprovalBroker({ persistedTools: "bash", persistedBashPrefixes: "git" } as never);
    expect(strung.granted(req("b"))).toBeNull();
    expect(strung.granted(req("bash", { detail: "g status" }))).toBeNull();
    expect(await strung.ask(req())).toBe(false);
    const bogusMode = new ApprovalBroker({ mode: "bogus" } as never);
    expect(bogusMode.mode).toBe("ask");
    bogusMode.setMode("bogus" as never);
    expect(bogusMode.mode).toBe("ask");
    expect(await new ApprovalBroker(N).ask(req())).toBe(false);
    const bogusDecision = new ApprovalBroker({ surface: async () => "bogus" as never });
    expect(await bogusDecision.ask(req())).toBe(false);
    expect(bogusDecision.lastDenial).toContain("denied");
    const throwing = new ApprovalBroker({ surface: async () => { throw new Error("boom"); } });
    expect(await throwing.ask(req())).toBe(false);
    const badEvent = new ApprovalBroker({ mode: "auto", onEvent: () => { throw new Error("boom"); } });
    expect(await badEvent.ask(req())).toBe(true); // mode-auto still decides; event sink cannot crash/grant
    expect(await new ApprovalBroker({ mode: "auto" }).ask(N)).toBe(false);
    expect(new ApprovalBroker().granted(N)).toBeNull();
    const ok = new ApprovalBroker({ surface: async () => "allow-session" });
    expect(await ok.ask(req())).toBe(true);
    expect(await ok.ask(req())).toBe(true);
    expect(brokerFromConfig(N, N).mode).toBe("ask");
    expect(brokerFromConfig({ permission: { mode: "bogus" } } as never).mode).toBe("ask");
    expect(brokerFromConfig({ permission: { mode: "auto" } } as never).mode).toBe("auto");
  });

  test("checkAsk/render/editDiffPreview hostile-safe", () => {
    const b = new ApprovalBroker();
    expect(b.checkAsk(N, N)).toBe(false);
    expect(b.lastDenial).toContain("stopped by name");
    const lines = renderApprovalPrompt(N, NaN);
    expect(lines.join("\n")).toContain("[n] deny");
    expect(renderApprovalPrompt(req("bash", { summary: THROWER, detail: THROWER }), 1e9).join("\n")).toContain("tool: bash");
    expect(renderApprovalPrompt(req(), 72)[1]).toContain("tool: bash — run it");
    expect(editDiffPreview(N, N, NaN)).toBe(editDiffPreview("", "", 40));
    expect(editDiffPreview("a\n", "b\n")).toContain("b");
  });
});

describe("escalation core bounds", () => {
  test("sanitize/pathExcluded/loadIgnore hostile = empty/exclude-all", () => {
    expect(sanitizeText(N)).toEqual({ text: "", secretsRedacted: 0, quarantinedLines: 0 });
    expect(sanitizeText("hi", N).text).toBe("hi");
    expect(sanitizeText("hi", { API_KEY: 12345678 } as never).text).toBe("hi");
    expect(sanitizeText("token=abcdefgh123", {}).text).not.toContain("abcdefgh123");
    expect(pathExcluded(N, [])).toBe(true);
    expect(pathExcluded("src/a.ts", "src" as never)).toBe(true);
    expect(pathExcluded("src/a.ts", [N] as never)).toBe(true);
    expect(pathExcluded("src/a.ts", ["*.ts"])).toBe(true);
    expect(pathExcluded("src/a.ts", ["*.md"])).toBe(false);
    expect(loadIgnorePatterns(N)).toContain("*");
    expect(loadIgnorePatterns("/nonexistent-ra-dir")).toContain(".env");
  });

  test("buildEscalationPackage/parseMentorResponse hostile-safe", () => {
    const empty = buildEscalationPackage(N);
    expect(empty.objective).toBe("");
    expect(empty.codeExcerpts).toEqual([]);
    const pkg = buildEscalationPackage({
      objective: THROWER, problem: 42, cwd: N, files: "src/a.ts",
      attemptedSolutions: [THROWER, "tried x", 7], errors: "oops",
      acceptanceCriteria: ["pass"], maxPackageChars: NaN, confidentialPaths: "secret",
    } as never);
    expect(pkg.objective).toBe("");
    expect(pkg.attemptedSolutions).toEqual(["tried x"]);
    expect(pkg.errors).toEqual([]);
    expect(pkg.acceptanceCriteria).toEqual(["pass"]);
    expect(parseMentorResponse(N).ok).toBe(false);
    expect(parseMentorResponse(SYM).ok).toBe(false);
    const parsed = parseMentorResponse(JSON.stringify({ rootCause: "r", strategy: "s", steps: ["a", 7, null] }));
    expect(parsed.ok && parsed.response.steps).toEqual(["a"]);
  });

  test("selectEscalation/controller hostile = denied, NaN cap never unlimited", () => {
    expect(selectEscalation(N).action).toBe("denied");
    expect(selectEscalation({ currentLevel: "bogus", currentModel: "m", resolved: {}, config: {} } as never).action).toBe("denied");
    const nan = new EscalationController({ maxEscalations: NaN, cooldownSteps: NaN });
    expect(nan.canEscalate(0).ok).toBe(false);
    expect(new EscalationController(N).canEscalate(0).ok).toBe(false);
    const c = new EscalationController({ maxEscalations: 1, cooldownSteps: 5 });
    expect(c.canEscalate(NaN).ok).toBe(false);
    expect(c.canEscalate(0).ok).toBe(true);
    c.beginEscalation(0);
    expect(c.canEscalate(100).ok).toBe(false);
    const neg = new EscalationController({ maxEscalations: -1, cooldownSteps: -1 });
    expect(neg.canEscalate(0).ok).toBe(false);
  });

  test("completion/verification hostile evidence never passes", () => {
    expect(evaluateCompletion(N).accepted).toBe(false);
    expect(evaluateCompletion({ claimedDone: true, verification: N } as never).accepted).toBe(false);
    expect(evaluateCompletion({ claimedDone: "yes", verification: { passed: true, method: "none", detail: "d" } } as never).accepted).toBe(false);
    expect(evaluateCompletion({ claimedDone: true, verification: { passed: true, method: "none", detail: "d" } }).accepted).toBe(true);
    const resolved = { verification: {} } as never;
    expect(runIndependentVerification(N).passed).toBe(false);
    expect(runIndependentVerification({ cwd: ".", resolved, lastFailingTests: NaN }).passed).toBe(false);
    expect(runIndependentVerification({ cwd: ".", resolved, lastFailingTests: "0" as never }).passed).toBe(false);
    expect(runIndependentVerification({ cwd: ".", resolved, lastFailingTests: -1 }).passed).toBe(false);
    expect(runIndependentVerification({ cwd: ".", resolved, lastFailingTests: 0 }).passed).toBe(true);
    expect(runIndependentVerification({ cwd: ".", resolved, lastFailingTests: 2 }).passed).toBe(false);
    expect(runIndependentVerification({ cwd: ".", resolved }).passed).toBe(true);
  });

  test("runEscalation/recordOutcome hostile input denies without transport (mocked)", async () => {
    expect((await runEscalation(N)).escalated).toBe(false);
    expect(() => recordEscalationOutcome(N, N)).not.toThrow();
  });
});
