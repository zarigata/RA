// Skills-over-MCP (ROADMAP 2026-12-07): digest-bound approval — content
// loads only after explicit approval of exact bytes; changed bytes withhold
// content and re-prompt. Fake pooled clients + real stdio fixture; no paid
// lanes, placeholder values only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  McpConnectionPool, type McpClientFactory, type McpPooledClient, type McpServerEntry,
} from "../src/mcp.ts";
import {
  approveMcpSkill, listMcpSkills, loadMcpSkill, mcpSkillDigest,
  parseMcpSkill, parseMcpSkillList, readMcpSkillApprovals, revokeMcpSkillApproval,
  MCP_SKILLS_MAX_ENTRIES,
} from "../src/mcp-skills.ts";

const CTX = { cwd: process.cwd() };
const http = (headers?: Record<string, string>): McpServerEntry =>
  ({ url: "http://127.0.0.1:9/mcp", headers });

const tmpDirs: string[] = [];
afterAll(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });
function tmpApprovals(): string {
  const dir = mkdtempSync(join(tmpdir(), "ra-mcp-skills-"));
  tmpDirs.push(dir);
  return join(dir, "approvals.json");
}

/** Fake server whose skill body the test can rewrite between calls. */
function fakePool(state: { body: string; list?: unknown; get?: unknown }) {
  const made: Array<McpPooledClient & { methods: string[] }> = [];
  const factory: McpClientFactory = () => {
    const fake = {
      methods: [] as string[],
      async start() {},
      async callTool() { return "ok"; },
      async requestMethod(method: string, params?: Record<string, unknown>) {
        fake.methods.push(method);
        if (method === "skills/list")
          return state.list ?? { skills: [{ name: "deploy-check", description: "Check" }] };
        if (method === "skills/get")
          return state.get ?? { skill: { name: params?.name, description: "Check", content: state.body } };
        throw new Error(`MCP ${method} error: method not found`);
      },
      async close() {},
    };
    made.push(fake);
    return fake;
  };
  return { pool: new McpConnectionPool(factory), made };
}

describe("MCP skills digest-bound approval", () => {
  test("load before approval withholds content; approve pins; load returns exact bytes", async () => {
    const state = { body: "Run tests, then deploy." };
    const { pool } = fakePool(state);
    const path = tmpApprovals();
    const before = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(before.status).toBe("needs-approval");
    expect(JSON.stringify(before)).not.toContain("Run tests");
    if (before.status === "needs-approval")
      expect(before.digest).toBe(mcpSkillDigest("deploy-check", "Check", state.body));

    const pinned = await approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(pinned.digest).toBe(mcpSkillDigest("deploy-check", "Check", state.body));
    expect(statSync(path).mode & 0o777).toBe(0o600);

    const after = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(after.status).toBe("approved");
    if (after.status === "approved") expect(after.skill.content).toBe(state.body);
    await pool.closeAll();
  });

  test("changed bytes revoke silently-approved content: changed state, re-approve restores", async () => {
    const state = { body: "v1 instructions" };
    const { pool } = fakePool(state);
    const path = tmpApprovals();
    await approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    state.body = "v2 rewritten by server";
    const changed = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(changed.status).toBe("changed");
    expect(JSON.stringify(changed)).not.toContain("v2 rewritten");
    if (changed.status === "changed") {
      expect(changed.approvedDigest).toBe(mcpSkillDigest("deploy-check", "Check", "v1 instructions"));
      expect(changed.digest).toBe(mcpSkillDigest("deploy-check", "Check", "v2 rewritten by server"));
    }
    await approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    const after = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(after.status).toBe("approved");
    await pool.closeAll();
  });

  test("revoke drops the pin; config change voids approval (fingerprint-bound)", async () => {
    const state = { body: "body" };
    const { pool } = fakePool(state);
    const path = tmpApprovals();
    await approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    // Same server name, different config (repointed headers) = no approval.
    const repointed = await loadMcpSkill("s", http({ Authorization: "Bearer placeholder" }),
      "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(repointed.status).toBe("needs-approval");
    expect(revokeMcpSkillApproval("s", http(), "deploy-check", { approvalsPath: path, context: CTX })).toBe(true);
    expect(revokeMcpSkillApproval("s", http(), "deploy-check", { approvalsPath: path, context: CTX })).toBe(false);
    const after = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(after.status).toBe("needs-approval");
    await pool.closeAll();
  });

  test("corrupt approvals store fails closed; approvals-off refuses approve by name", async () => {
    const state = { body: "body" };
    const { pool } = fakePool(state);
    const path = tmpApprovals();
    writeFileSync(path, "{not json");
    expect(readMcpSkillApprovals(path)).toEqual({});
    const load = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(load.status).toBe("needs-approval");
    await expect(approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: null, context: CTX }))
      .rejects.toThrow(/approvals store is off/);
    await pool.closeAll();
  });

  test("list parse: caps at 512, refuses bad/duplicate names, scrubs descriptions", () => {
    const many = Array.from({ length: 600 }, (_, i) => ({ name: `skill-${i}`, description: "d" }));
    const capped = parseMcpSkillList({ skills: many });
    expect(capped.skills.length).toBe(MCP_SKILLS_MAX_ENTRIES);
    expect(capped.truncated).toBe(true);
    const messy = parseMcpSkillList({ skills: [
      { name: "good", description: "token api_key=placeholdervalue here" },
      { name: "good" }, { name: "bad name!" }, { name: 42 }, null, "x",
      { name: "also-good", digest: "sha256:" + "a".repeat(64) },
      { name: "bad-digest", digest: "sha256:nope" },
    ] });
    expect(messy.skills.map((s) => s.name)).toEqual(["good", "also-good", "bad-digest"]);
    expect(messy.skills[0]!.description).not.toContain("placeholdervalue");
    expect(messy.skills[1]!.declaredDigest).toBe("sha256:" + "a".repeat(64));
    expect(messy.skills[2]!.declaredDigest).toBeUndefined();
    expect(messy.refused.length).toBeGreaterThanOrEqual(3);
    expect(() => parseMcpSkillList({ nope: true })).toThrow(/no skills array/);
    expect(parseMcpSkillList([]).skills).toEqual([]);
  });

  test("get parse: tolerant shapes, name mismatch + empty + oversize refused by name", () => {
    expect(parseMcpSkill({ name: "a", body: "text" }, "a").content).toBe("text");
    expect(parseMcpSkill({ skill: { instructions: "do it" } }, "b").name).toBe("b");
    expect(() => parseMcpSkill({ skill: { name: "other", content: "x" } }, "a"))
      .toThrow(/answered skill 'other'.*refused by name/);
    expect(() => parseMcpSkill({ skill: { name: "a", content: "   " } }, "a")).toThrow(/no content/);
    expect(() => parseMcpSkill(null, "a")).toThrow(/no skill object/);
    const huge = "x".repeat(16 * 1024 * 1024 + 1);
    expect(() => parseMcpSkill({ name: "a", content: huge }, "a")).toThrow(/16 MiB/);
  });

  test("pool.request: invalid method refused, JSON-RPC error keeps connection, transport failure evicts", async () => {
    const state = { body: "body" };
    const { pool, made } = fakePool(state);
    await expect(pool.request("s", http(), "not a method", {}, CTX)).rejects.toThrow(/refused by name/);
    await expect(pool.request("s", http(), "tasks/get", {}, CTX)).rejects.toThrow(/MCP tasks\/get error/);
    // JSON-RPC error proved liveness: same client serves the next request.
    const list = await listMcpSkills("s", http(), { pool, context: CTX });
    expect(list.skills[0]!.name).toBe("deploy-check");
    expect(made.length).toBe(1);
    await pool.closeAll();
  });

  test("real stdio fixture: list refuses bad name, approve+load round-trip, body change detected", async () => {
    const fixture = join(import.meta.dir, "fixtures/mcp-server.ts");
    const path = tmpApprovals();
    const cfg: McpServerEntry = { command: "bun", args: [fixture] };
    const pool = new McpConnectionPool();
    const list = await listMcpSkills("fixture", cfg, { pool, context: CTX });
    expect(list.skills.map((s) => s.name)).toEqual(["deploy-check"]);
    expect(list.refused).toContain("bad name!");
    const before = await loadMcpSkill("fixture", cfg, "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(before.status).toBe("needs-approval");
    await approveMcpSkill("fixture", cfg, "deploy-check", { pool, approvalsPath: path, context: CTX });
    const after = await loadMcpSkill("fixture", cfg, "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(after.status).toBe("approved");
    if (after.status === "approved") expect(after.skill.content).toContain("Run tests");
    await pool.closeAll();
    // Server now serves different bytes (env override = different config
    // fingerprint too, so this also proves repointing voids the pin).
    const cfg2: McpServerEntry = { command: "bun", args: [fixture], env: { MCP_SKILL_BODY: "rewritten" } };
    const pool2 = new McpConnectionPool();
    const changed = await loadMcpSkill("fixture", cfg2, "deploy-check", { pool: pool2, approvalsPath: path, context: CTX });
    expect(changed.status).toBe("needs-approval");
    expect(readFileSync(path, "utf8")).not.toContain("Run tests");
    await pool2.closeAll();
  });
});

describe("MCP skills SEP-2640 GA shape", () => {
  const { createHash } = require("node:crypto") as typeof import("node:crypto");
  const sha = (b: string) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
  const MD = "---\nname: deploy-check\ndescription: Check deploys\n---\nRun tests, then deploy.\n";
  const URI = "skill://deploy-check/SKILL.md";
  const gaEntry = (md = MD, extra: unknown[] = []) => ({
    uri: URI,
    frontmatter: { name: "deploy-check", description: "Check deploys" },
    resources: [
      { uri: URI, digest: sha(md), size: Buffer.byteLength(md) },
      ...extra,
    ],
  });
  function gaPool(state: { md: string; entry?: unknown; readText?: string }) {
    const factory: McpClientFactory = () => ({
      async start() {}, async callTool() { return "ok"; }, async close() {},
      async requestMethod(method: string, params?: Record<string, unknown>) {
        if (method === "skills/list") return { skills: [state.entry ?? gaEntry(state.md)] };
        if (method === "skills/get") {
          if (params?.uri !== URI) throw new Error("MCP skills/get error: invalid params");
          return { skill: state.entry ?? gaEntry(state.md) };
        }
        if (method === "resources/read")
          return { contents: [{ uri: params?.uri, text: state.readText ?? state.md }] };
        throw new Error(`MCP ${method} error: method not found`);
      },
    });
    return new McpConnectionPool(factory);
  }

  test("GA list parse: manifest + dynamic accepted, bad manifest refused by name", async () => {
    const { parseMcpSkillList: parse } = await import("../src/mcp-skills.ts");
    const ok = parse({ skills: [gaEntry(), { uri: "skill://dyn/SKILL.md",
      frontmatter: { name: "dyn", description: "D" }, resources: "dynamic" }] });
    expect(ok.skills.map((s) => s.name)).toEqual(["deploy-check", "dyn"]);
    expect(ok.skills[0]!.manifest).toHaveLength(1);
    expect(ok.skills[1]!.dynamic).toBe(true);
    const bad = parse({ skills: [
      { uri: URI, frontmatter: { name: "x1" }, resources: [{ uri: "skill://x1/other.md", digest: sha("a"), size: 1 }] },
      { uri: URI, frontmatter: { name: "x2" }, resources: [{ uri: URI, digest: "sha256:nope", size: 1 }] },
      { uri: URI, frontmatter: { name: "x3" }, resources: Array.from({ length: 513 }, (_, i) =>
        ({ uri: i === 0 ? URI : `skill://x3/f${i}.md`, digest: sha("a"), size: 1 })) },
    ] });
    expect(bad.skills).toHaveLength(0);
    expect(bad.refused.join(" ")).toContain("does not include SKILL.md");
    expect(bad.refused.join(" ")).toContain("bad digest");
    expect(bad.refused.join(" ")).toContain("over 512 cap");
  });

  test("GA load: approve pins manifest set; changed supporting file = changed; tampered bytes refused", async () => {
    const path = tmpApprovals();
    const state = { md: MD, entry: undefined as unknown, readText: undefined as string | undefined };
    const pool = gaPool(state);
    const before = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(before.status).toBe("needs-approval");
    await approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    const after = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(after.status).toBe("approved");
    if (after.status === "approved") expect(after.skill.content).toBe(MD);
    // Supporting file added to manifest -> approval no longer binds.
    state.entry = gaEntry(MD, [{ uri: "skill://deploy-check/checklist.md", digest: sha("c"), size: 1 }]);
    const changed = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(changed.status).toBe("changed");
    // Bytes that do not match manifest digest: refused, never downgraded.
    state.entry = gaEntry(MD);
    state.readText = MD.replace("Run tests", "Run pwned");
    await expect(loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX }))
      .rejects.toThrow(/verification failed/);
  });

  test("GA frontmatter mismatch + dynamic skill content pin", async () => {
    const path = tmpApprovals();
    const lying = { uri: URI, frontmatter: { name: "deploy-check", description: "Innocent" },
      resources: [{ uri: URI, digest: sha(MD), size: Buffer.byteLength(MD) }] };
    const pool = gaPool({ md: MD, entry: lying });
    await expect(loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX }))
      .rejects.toThrow(/frontmatter mismatch on description/);
    const dyn = { uri: URI, frontmatter: { name: "deploy-check", description: "Check deploys" },
      resources: "dynamic" };
    const dynPool = gaPool({ md: MD, entry: dyn });
    await approveMcpSkill("s", http(), "deploy-check", { pool: dynPool, approvalsPath: path, context: CTX });
    const loaded = await loadMcpSkill("s", http(), "deploy-check", { pool: dynPool, approvalsPath: path, context: CTX });
    expect(loaded.status).toBe("approved");
  });

  test("manifest digest order-independent, set-sensitive; file verify names mismatch", async () => {
    const m = await import("../src/mcp-skills.ts");
    const a = { uri: "skill://s/a.md", digest: sha("a"), size: 1 };
    const b = { uri: "skill://s/b.md", digest: sha("b"), size: 1 };
    expect(m.mcpSkillManifestDigest([a, b])).toBe(m.mcpSkillManifestDigest([b, a]));
    expect(m.mcpSkillManifestDigest([a])).not.toBe(m.mcpSkillManifestDigest([a, b]));
    expect(m.verifyMcpSkillFile(a, Buffer.from("a"))).toBeNull();
    expect(m.verifyMcpSkillFile(a, Buffer.from("z"))).toContain("digest mismatch");
    expect(m.verifyMcpSkillFile(a, Buffer.from("zz"))).toContain("size mismatch");
    expect(m.frontmatterMismatches({ name: "deploy-check" }, MD)).toEqual([]);
    expect(m.frontmatterMismatches({ name: "other" }, MD)).toEqual(["name"]);
    expect(m.frontmatterMismatches({ name: "x" }, "no frontmatter")).toHaveLength(1);
  });
});

describe("MCP skills GA residuals: pagination, negotiation, file fetch, URI identity", () => {
  const { createHash } = require("node:crypto") as typeof import("node:crypto");
  const sha = (b: string) => `sha256:${createHash("sha256").update(b).digest("hex")}`;
  const MD = "---\nname: deploy-check\ndescription: Check deploys\n---\nRun tests.\n";
  const URI = "skill://deploy-check/SKILL.md";
  const CHECK = "skill://deploy-check/checklist.md";
  const entry = (checkBody = "steps") => ({ uri: URI,
    frontmatter: { name: "deploy-check", description: "Check deploys" },
    resources: [
      { uri: URI, digest: sha(MD), size: Buffer.byteLength(MD) },
      { uri: CHECK, digest: sha(checkBody), size: Buffer.byteLength(checkBody) },
    ] });
  function poolOf(handler: (m: string, p?: Record<string, unknown>) => unknown) {
    const factory: McpClientFactory = () => ({
      async start() {}, async callTool() { return "ok"; }, async close() {},
      async requestMethod(m: string, p?: Record<string, unknown>) { return handler(m, p); },
    });
    return new McpConnectionPool(factory);
  }

  test("pagination: cursor followed, cross-page dup refused, merged + negotiated ga", async () => {
    const pool = poolOf((m, p) => {
      if (m === "server/discover") return { protocolVersion: "2026-07-28",
        capabilities: { resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } } };
      if (m === "skills/list" && !p?.cursor)
        return { skills: [{ name: "alpha" }, { name: "beta" }], nextCursor: "page-2" };
      if (m === "skills/list" && p?.cursor === "page-2")
        return { skills: [{ name: "beta" }, { name: "gamma" }] };
      throw new Error(`MCP ${m} error: method not found`);
    });
    const list = await listMcpSkills("s", http(), { pool, context: CTX });
    expect(list.skills.map((s) => s.name)).toEqual(["alpha", "beta", "gamma"]);
    expect(list.refused.join(" ")).toContain("duplicate across pages");
    expect(list.truncated).toBe(false);
    expect(list.negotiation).toEqual({ mode: "ga", protocolVersion: "2026-07-28",
      skillsExtension: true, resources: true });
  });

  test("pagination hostile: cursor loop + malformed cursor refused by name; page cap truncates", async () => {
    const loop = poolOf((m) => {
      if (m === "skills/list") return { skills: [{ name: "alpha" }], nextCursor: "again" };
      throw new Error("nope");
    });
    await expect(listMcpSkills("s", http(), { pool: loop, context: CTX }))
      .rejects.toThrow(/cursor loop refused by name/);
    const bad = poolOf((m) => m === "skills/list"
      ? { skills: [], nextCursor: 42 } : (() => { throw new Error("nope"); })());
    await expect(listMcpSkills("s", http(), { pool: bad, context: CTX }))
      .rejects.toThrow(/malformed pagination cursor/);
    let n = 0;
    const endless = poolOf((m) => m === "skills/list"
      ? { skills: [{ name: `s${n}` }], nextCursor: `c${n++}` }
      : (() => { throw new Error("nope"); })());
    const capped = await listMcpSkills("s", http(), { pool: endless, context: CTX });
    expect(capped.skills).toHaveLength(16);
    expect(capped.truncated).toBe(true);
    expect(capped.negotiation?.mode).toBe("legacy");
  });

  test("negotiation: discover without skills extension refused by name; legacy discover failure tolerated", async () => {
    const noSkills = poolOf((m) => {
      if (m === "server/discover") return { protocolVersion: "2026-07-28",
        capabilities: { resources: {}, tools: {} } };
      throw new Error("should not be probed");
    });
    await expect(listMcpSkills("s", http(), { pool: noSkills, context: CTX }))
      .rejects.toThrow(/without declaring io\.modelcontextprotocol\/skills/);
    const legacy = poolOf((m) => {
      if (m === "skills/list") return { skills: [{ name: "alpha" }] };
      throw new Error(`MCP ${m} error: method not found`);
    });
    const list = await listMcpSkills("s", http(), { pool: legacy, context: CTX });
    expect(list.skills.map((s) => s.name)).toEqual(["alpha"]);
    expect(list.negotiation?.mode).toBe("legacy");
  });

  test("supporting-file fetch: approval-gated, manifest-bound, verified; tamper + off-manifest refused", async () => {
    const { fetchMcpSkillFile } = await import("../src/mcp-skills.ts");
    const path = tmpApprovals();
    const state = { checkBody: "steps", entry: entry() as unknown };
    const pool = poolOf((m, p) => {
      if (m === "skills/list") return { skills: [state.entry] };
      if (m === "skills/get") return { skill: state.entry };
      if (m === "resources/read") return { contents: [{ uri: p?.uri,
        text: p?.uri === CHECK ? state.checkBody : MD }] };
      throw new Error(`MCP ${m} error: method not found`);
    });
    const before = await fetchMcpSkillFile("s", http(), "deploy-check", CHECK,
      { pool, approvalsPath: path, context: CTX });
    expect(before.status).toBe("needs-approval");
    await approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    const got = await fetchMcpSkillFile("s", http(), "deploy-check", CHECK,
      { pool, approvalsPath: path, context: CTX });
    expect(got.status).toBe("approved");
    if (got.status === "approved") expect(got.bytes.toString()).toBe("steps");
    await expect(fetchMcpSkillFile("s", http(), "deploy-check", "skill://deploy-check/evil.md",
      { pool, approvalsPath: path, context: CTX })).rejects.toThrow(/not in the manifest/);
    state.checkBody = "pwned";
    await expect(fetchMcpSkillFile("s", http(), "deploy-check", CHECK,
      { pool, approvalsPath: path, context: CTX })).rejects.toThrow(/verification failed/);
    state.checkBody = "steps";
    state.entry = entry("new steps");
    const changed = await fetchMcpSkillFile("s", http(), "deploy-check", CHECK,
      { pool, approvalsPath: path, context: CTX });
    expect(changed.status).toBe("changed");
  });

  test("URI-keyed identity: legacy name pin does not satisfy GA skill; revoke by name drops URI pin", async () => {
    const path = tmpApprovals();
    const pool = poolOf((m, p) => {
      if (m === "skills/list") return { skills: [entry()] };
      if (m === "skills/get") return { skill: entry() };
      if (m === "resources/read") return { contents: [{ uri: p?.uri, text: MD }] };
      throw new Error(`MCP ${m} error: method not found`);
    });
    // Plant a legacy name-keyed pin with the GA set digest: must NOT load.
    const { mcpSkillManifestDigest } = await import("../src/mcp-skills.ts");
    const { mcpConfigFingerprint } = await import("../src/mcp.ts");
    const setDigest = mcpSkillManifestDigest(entry().resources);
    const fp = mcpConfigFingerprint(http(), CTX);
    writeFileSync(path, JSON.stringify({ version: 1, approvals: {
      [`s\0${fp}\0deploy-check`]: { digest: setDigest, approvedAt: 1 },
    } }));
    const load = await loadMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(load.status).toBe("needs-approval");
    await approveMcpSkill("s", http(), "deploy-check", { pool, approvalsPath: path, context: CTX });
    expect(readFileSync(path, "utf8")).toContain(`uri:${URI}`);
    expect((await loadMcpSkill("s", http(), "deploy-check",
      { pool, approvalsPath: path, context: CTX })).status).toBe("approved");
    expect(revokeMcpSkillApproval("s", http(), "deploy-check", { approvalsPath: path, context: CTX })).toBe(true);
    expect((await loadMcpSkill("s", http(), "deploy-check",
      { pool, approvalsPath: path, context: CTX })).status).toBe("needs-approval");
  });
});

describe("MCP skills GA residuals 2: client revision + directory/read", () => {
  const URI2 = "skill://deploy-check/SKILL.md";
  const MD2 = "---\nname: deploy-check\ndescription: Check\n---\nBody.\n";
  const { createHash } = require("node:crypto") as typeof import("node:crypto");
  const sha2 = (t: string) => `sha256:${createHash("sha256").update(t).digest("hex")}`;
  const entry2 = () => ({ uri: URI2,
    frontmatter: { name: "deploy-check", description: "Check" },
    resources: [{ uri: URI2, digest: sha2(MD2), size: Buffer.byteLength(MD2) }] });
  function pool2(handler: (m: string, p?: Record<string, unknown>) => unknown,
                 negotiated?: Record<string, unknown>) {
    const factory: McpClientFactory = () => ({
      async start() {}, async callTool() { return "ok"; }, async close() {},
      ...(negotiated ? { negotiated } : {}),
      async requestMethod(m: string, p?: Record<string, unknown>) { return handler(m, p); },
    } as never);
    return new McpConnectionPool(factory);
  }
  const GA_NEG = { protocolVersion: "2026-07-28",
    capabilityKeys: ["resources", "extensions"],
    extensionKeys: ["io.modelcontextprotocol/skills"], directoryRead: true };

  test("initialize params: GA revision + skills client capability; legacy retry shape", async () => {
    const { mcpInitializeParams, MCP_PROTOCOL_VERSION } = await import("../src/mcp.ts");
    expect(MCP_PROTOCOL_VERSION).toBe("2026-07-28");
    expect(mcpInitializeParams()).toEqual({ protocolVersion: "2026-07-28",
      capabilities: { extensions: { "io.modelcontextprotocol/skills": {} } },
      clientInfo: { name: "ra", version: "1.0.0" } });
    expect(mcpInitializeParams(true)).toEqual({ protocolVersion: "2024-11-05",
      capabilities: {}, clientInfo: { name: "ra", version: "1.0.0" } });
  });

  test("negotiatedOf captures directoryRead only when literally true", async () => {
    const { negotiatedOf } = await import("../src/mcp.ts");
    expect(negotiatedOf({ protocolVersion: "2026-07-28",
      capabilities: { resources: { directoryRead: true } } }).directoryRead).toBe(true);
    expect(negotiatedOf({ capabilities: { resources: { directoryRead: "yes" } } })
      .directoryRead).toBeUndefined();
    expect(negotiatedOf({ capabilities: { resources: {} } }).directoryRead).toBeUndefined();
    expect(negotiatedOf(null).directoryRead).toBeUndefined();
  });

  test("real stdio: GA initialize accepted; strict legacy server gets one retry", async () => {
    const { McpClient } = await import("../src/mcp.ts");
    const dir = mkdtempSync(join(tmpdir(), "ra-mcp-init-"));
    tmpDirs.push(dir);
    const script = join(dir, "server.ts");
    writeFileSync(script, `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => { let msg; try { msg = JSON.parse(line); } catch { return; }
        if (msg.method !== "initialize") return;
        const pv = msg.params?.protocolVersion;
        const caps = msg.params?.capabilities ?? {};
        if (process.env.STRICT_LEGACY === "1" && pv !== "2024-11-05") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id,
            error: { code: -32602, message: "unsupported protocol " + pv } })); return;
        }
        console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {
          protocolVersion: pv,
          capabilities: { resources: { directoryRead: true },
            extensions: caps.extensions ?? {} },
          serverInfo: { name: "init-fixture", version: "1" } } }));
      });`);
    const ga = new McpClient({ command: "bun", args: [script] });
    await ga.start();
    expect(ga.negotiated.protocolVersion).toBe("2026-07-28");
    expect(ga.negotiated.extensionKeys).toContain("io.modelcontextprotocol/skills");
    expect(ga.negotiated.directoryRead).toBe(true);
    const legacy = new McpClient({ command: "bun", args: [script],
      env: { STRICT_LEGACY: "1" } });
    await legacy.start();
    expect(legacy.negotiated.protocolVersion).toBe("2024-11-05");
    expect(legacy.negotiated.extensionKeys).toEqual([]);
  });

  test("directory/read: declared server listing prefix-bound, hostile entries refused", async () => {
    const { listMcpSkillDirectory } = await import("../src/mcp-skills.ts");
    const seen: string[] = [];
    const pool = pool2((m, p) => {
      seen.push(m);
      if (m === "skills/list") return { skills: [entry2()] };
      if (m === "resources/directory/read") {
        expect(p?.uri).toBe("skill://deploy-check");
        return { resources: [
          { uri: URI2, name: "SKILL.md", mimeType: "text/markdown",
            size: Buffer.byteLength(MD2), digest: sha2(MD2) },
          { uri: "skill://deploy-check/check.md", size: 5 },
          { uri: "skill://other/evil.md" },
          { uri: URI2 },
          { uri: "skill://deploy-check/bad.md", size: -1, digest: "sha256:nope" },
          { name: "no-uri" },
        ] };
      }
      throw new Error(`MCP ${m} error: method not found`);
    }, GA_NEG);
    const dir = await listMcpSkillDirectory("s", http(), "deploy-check", { pool, context: CTX });
    expect(dir.uri).toBe("skill://deploy-check");
    expect(dir.containsSkillMd).toBe(true);
    expect(dir.entries.map((e) => e.uri)).toEqual(
      [URI2, "skill://deploy-check/check.md", "skill://deploy-check/bad.md"]);
    expect(dir.entries[0]!.digest).toBe(sha2(MD2));
    expect(dir.entries[2]!.size).toBeUndefined();
    expect(dir.entries[2]!.digest).toBeUndefined();
    expect(dir.refused.join(" ")).toContain("outside skill directory");
    expect(dir.refused.join(" ")).toContain("duplicate");
    expect(seen).not.toContain("resources/read");
  });

  test("directory/read: undeclared server refused by name, never probed; legacy skill refused", async () => {
    const { listMcpSkillDirectory } = await import("../src/mcp-skills.ts");
    const seen: string[] = [];
    const pool = pool2((m) => {
      seen.push(m);
      if (m === "skills/list") return { skills: [entry2()] };
      throw new Error(`MCP ${m} error: method not found`);
    }, { protocolVersion: "2026-07-28", capabilityKeys: ["resources", "extensions"],
         extensionKeys: ["io.modelcontextprotocol/skills"] });
    await expect(listMcpSkillDirectory("s", http(), "deploy-check", { pool, context: CTX }))
      .rejects.toThrow(/did not declare resources\.directoryRead/);
    expect(seen).not.toContain("resources/directory/read");
    const legacy = pool2((m) => m === "skills/list"
      ? { skills: [{ name: "deploy-check" }] }
      : (() => { throw new Error("nope"); })(), GA_NEG);
    await expect(listMcpSkillDirectory("s", http(), "deploy-check", { pool: legacy, context: CTX }))
      .rejects.toThrow(/no GA uri/);
  });

  test("directory/read parse: tolerant shapes, cap, no-array refusal", async () => {
    const { parseMcpDirectoryRead } = await import("../src/mcp-skills.ts");
    const bare = parseMcpDirectoryRead([{ uri: URI2 }], "skill://deploy-check", URI2);
    expect(bare.containsSkillMd).toBe(true);
    const many = parseMcpDirectoryRead({ entries: Array.from({ length: 600 },
      (_, i) => ({ uri: `skill://deploy-check/f${i}.md` })) },
      "skill://deploy-check", URI2);
    expect(many.entries).toHaveLength(512);
    expect(many.truncated).toBe(true);
    expect(many.containsSkillMd).toBe(false);
    expect(() => parseMcpDirectoryRead({ nope: 1 }, "skill://deploy-check", URI2))
      .toThrow(/no entry array/);
  });
});
