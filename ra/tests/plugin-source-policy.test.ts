// plugin-source-policy.test.ts — install-source plugin policy (ROADMAP
// 2026-12-11): wildcard allows match registry sources only; git/URL/
// tarball/local sources need an exact-source rule; refusals name the
// source (credentials redacted) and the exact rule to add. Enforcement
// at the real seam: importEntry / `ra plugins import`.
import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePluginSource, parseAllowRule, evaluateInstallPolicy, resolvedSourceForEntry, readInstallPolicy } from "../src/plugins/source-policy.ts";
import { importEntry, loadManifest } from "../src/plugins/import.ts";
import { pluginsCommand } from "../src/commands/plugins.ts";
import { validateConfigData } from "../src/config-cli.ts";
import type { StoreEntry } from "../src/plugins/stores.ts";

let ROOT = "";
beforeAll(() => { ROOT = mkdtempSync(join(tmpdir(), "ra-plugin-source-")); });
afterAll(() => { rmSync(ROOT, { recursive: true, force: true }); });
let seq = 0;
const freshHome = () => { const h = join(ROOT, `home${seq++}`); mkdirSync(h, { recursive: true }); return h; };
const src = (spec: string) => { const p = parsePluginSource(spec); if (!p.ok) throw new Error(p.error); return p.source; };

describe("parsePluginSource classification + normalization", () => {
  test("registry name+version, scoped, unversioned; name lowercased", () => {
    expect(src("Foo-Bar@1.2.3")).toMatchObject({ kind: "registry", identity: "foo-bar@1.2.3", name: "foo-bar", version: "1.2.3" });
    expect(src("@Scope/Pkg@2.0.0-beta.1").identity).toBe("@scope/pkg@2.0.0-beta.1");
    expect(src("plain").identity).toBe("plain");
  });
  test("git forms normalize to one identity (.git, trailing slash, host case, scp, github:)", () => {
    const want = "git+https://github.com/Owner/Repo#v1";
    expect(src("git+https://GitHub.com/Owner/Repo.git#v1").identity).toBe(want);
    expect(src("git+https://github.com/Owner/Repo/#v1").identity).toBe(want);
    expect(src("github:Owner/Repo#v1").identity).toBe(want);
    expect(src("git@github.com:Owner/Repo.git#v1").identity).toBe("git+ssh://github.com/Owner/Repo#v1");
    expect(src("git+ssh://git@github.com/Owner/Repo#v1").identity).toBe("git+ssh://github.com/Owner/Repo#v1");
  });
  test("tarball + digest, plain url, local paths", () => {
    const d = `sha256:${"a".repeat(64)}`;
    expect(src(`https://cdn.example.com/pkg-1.tgz#${d}`)).toMatchObject({ kind: "tarball", digest: d });
    expect(src("https://example.com/plugin.js").kind).toBe("url");
    expect(src("./vendor/plug/").identity).toBe("local:./vendor/plug");
    expect(src("/opt/plug").identity).toBe("local:/opt/plug");
    expect(src("file:///opt/plug").identity).toBe("local:/opt/plug");
  });
  test("credentials + query never enter identity/display", () => {
    const s = src("git+https://user:s3cr3t-token@github.com/o/r#v1");
    expect(s.identity).toBe("git+https://github.com/o/r#v1");
    expect(s.display).not.toContain("s3cr3t");
    const t = src(`https://cdn.example.com/p.tgz?sig=TOPSECRET#sha256:${"b".repeat(64)}`);
    expect(t.identity).not.toContain("TOPSECRET");
    expect(t.identity).not.toContain("?");
  });
  test("hostile specs refused by name, never guessed", () => {
    for (const badSpec of ["", "   ", "name@*", "name@", "@scope/", "git+ftp://h/r", "https://", "ftp://h/x", "has space@1", "a".repeat(3000), "https://h/p.tgz#notadigest", "git+https://github.com/#v1", "-leading@1", "UPPER CASE"]) {
      const p = parsePluginSource(badSpec);
      expect(p.ok, JSON.stringify(badSpec.slice(0, 40))).toBe(false);
    }
    expect(parsePluginSource(42 as never).ok).toBe(false);
    expect(parsePluginSource(null as never).ok).toBe(false);
  });
});

describe("evaluateInstallPolicy — wildcard is registry-only", () => {
  test("wildcard forms match registry sources", () => {
    expect(evaluateInstallPolicy(src("anything@9.9.9"), ["*"]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src("foo@1.0.0"), ["foo@*"]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src("foo"), ["foo@*"]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src("@acme/tool@1.0.0"), ["@acme/*"]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src("foo@1.4.2"), ["foo@1.*"]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src("bar@1.0.0"), ["foo@*"]).allowed).toBe(false);
    expect(evaluateInstallPolicy(src("@evil/tool@1.0.0"), ["@acme/*"]).allowed).toBe(false);
  });
  test("PROOF: git/URL/tarball/local under wildcard-only policy refused by name", () => {
    for (const spec of ["git+https://github.com/o/r#v1", "https://example.com/p.js", `https://h/p.tgz#sha256:${"c".repeat(64)}`, "./local/plug"]) {
      const v = evaluateInstallPolicy(src(spec), ["*"]);
      expect(v.allowed, spec).toBe(false);
      expect(v.reason).toContain("wildcard allows never match");
      expect(v.reason).toContain(src(spec).identity); // exact rule to add is named
    }
    // Even a wildcard shaped like the git source cannot match it.
    expect(evaluateInstallPolicy(src("git+https://github.com/o/r#v1"), ["git+https://github.com/*"]).allowed).toBe(false);
  });
  test("exact-source allow installs; ref/digest/version mismatch refuses", () => {
    expect(evaluateInstallPolicy(src("git+https://github.com/o/r#v1"), ["git+https://github.com/o/r.git#v1"]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src("git+https://github.com/o/r#v2"), ["git+https://github.com/o/r#v1"]).allowed).toBe(false);
    expect(evaluateInstallPolicy(src("git+https://github.com/o/r"), ["git+https://github.com/o/r#v1"]).allowed).toBe(false);
    const d1 = `sha256:${"d".repeat(64)}`, d2 = `sha256:${"e".repeat(64)}`;
    expect(evaluateInstallPolicy(src(`https://h/p.tgz#${d1}`), [`https://h/p.tgz#${d1}`]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src(`https://h/p.tgz#${d1}`), [`https://h/p.tgz#${d2}`]).allowed).toBe(false);
    expect(evaluateInstallPolicy(src(`https://h/p.tgz#${d1}`), ["https://h/p.tgz"]).allowed).toBe(false);
    expect(evaluateInstallPolicy(src("foo@1.0.0"), ["foo@1.0.0"]).allowed).toBe(true);
    expect(evaluateInstallPolicy(src("foo@1.0.1"), ["foo@1.0.0"]).allowed).toBe(false);
    expect(evaluateInstallPolicy(src("/opt/plug"), ["local:/opt/plug"]).allowed).toBe(true);
  });
  test("invalid rules never match and are reported; empty policy allows nothing", () => {
    const v = evaluateInstallPolicy(src("foo@1.0.0"), ["", "git+ftp://x", 7 as never]);
    expect(v.allowed).toBe(false);
    expect(v.invalidRules.length).toBe(3);
    expect(evaluateInstallPolicy(src("foo@1.0.0"), []).allowed).toBe(false);
    expect(parseAllowRule("*").wildcard).toBe(true);
  });
});

describe("resolvedSourceForEntry", () => {
  test("opencode spec, manifest repository/source, manifest registry, local fallback", () => {
    const oc: StoreEntry = { source: "opencode", kind: "plugin", name: "git+https://github.com/o/r#v3", path: "/x/opencode.json" };
    expect(resolvedSourceForEntry(oc)).toMatchObject({ ok: true, source: { kind: "git", ref: "v3" } });
    const cc: StoreEntry = { source: "claude-code", kind: "plugin", name: "p", path: "/cache/o/p/1.0", data: { name: "p", version: "1.0", repository: { url: "https://github.com/o/p" } } };
    expect(resolvedSourceForEntry(cc)).toMatchObject({ ok: true, source: { kind: "git", identity: "git+https://github.com/o/p" } });
    const reg: StoreEntry = { source: "cursor", kind: "plugin", name: "p", path: "/cache/o/p/1.0", data: { name: "p", version: "1.0" } };
    expect(resolvedSourceForEntry(reg)).toMatchObject({ ok: true, source: { kind: "registry", identity: "p@1.0" } });
    const skill: StoreEntry = { source: "claude-code", kind: "skill", name: "s", path: "/home/u/.claude/skills/s" };
    expect(resolvedSourceForEntry(skill)).toMatchObject({ ok: true, source: { kind: "local", identity: "local:/home/u/.claude/skills/s" } });
    const broken: StoreEntry = { source: "claude-code", kind: "plugin", name: "p", path: "/x", data: { name: "p", repository: "ftp://nope" } };
    expect(resolvedSourceForEntry(broken).ok).toBe(false);
  });
});

describe("enforcement at importEntry (the install seam)", () => {
  const gitPlugin = (): StoreEntry => ({ source: "opencode", kind: "plugin", name: "git+https://user:tok123@github.com/o/r#v1", path: "/x/opencode.json", description: "imperative TS plugin (listed, not imported)" });

  test("PROOF: git-sourced plugin under wildcard-only policy refused by name, nothing written, credential redacted", () => {
    const home = freshHome();
    const r = importEntry(gitPlugin(), home, { installAllow: ["*"] });
    expect(r.status).toBe("refused");
    expect(r.report.join("\n")).toContain("git source git+https://github.com/o/r#v1");
    expect(r.report.join("\n")).toContain('"git+https://github.com/o/r#v1"');
    expect(r.report.join("\n")).not.toContain("tok123");
    expect(loadManifest(home).imports).toEqual([]);
    expect(existsSync(join(home, ".ra", "imports.json"))).toBe(false);
  });
  test("PROOF: exact-source allow installs and records source+rule", () => {
    const home = freshHome();
    const r = importEntry(gitPlugin(), home, { installAllow: ["*", "git+https://github.com/o/r#v1"] });
    expect(r.status).not.toBe("refused");
    expect(r.record.installSource).toBe("git+https://github.com/o/r#v1");
    expect(r.record.installRule).toBe("git+https://github.com/o/r#v1");
    expect(loadManifest(home).imports[0].installSource).toBe("git+https://github.com/o/r#v1");
  });
  test("registry plugin installs under wildcard; local skill needs exact local rule under policy", () => {
    const home = freshHome();
    const reg: StoreEntry = { source: "opencode", kind: "plugin", name: "cool-plugin@1.0.0", path: "/x/opencode.json" };
    expect(importEntry(reg, home, { installAllow: ["*"] }).status).not.toBe("refused");
    const skillDir = join(ROOT, "skill-src"); mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: s\ndescription: d\n---\nbody\n");
    const skill: StoreEntry = { source: "claude-code", kind: "skill", name: "s", path: skillDir };
    const home2 = freshHome();
    expect(importEntry(skill, home2, { installAllow: ["*"] }).status).toBe("refused");
    expect(existsSync(join(home2, ".ra", "skills", "s"))).toBe(false);
    const ok = importEntry(skill, home2, { installAllow: [`local:${skillDir}`] });
    expect(ok.status).toBe("imported");
    expect(existsSync(join(home2, ".ra", "skills", "s", "SKILL.md"))).toBe(true);
  });
  test("compat: no policy configured = pre-policy behaviour, source still recorded", () => {
    const home = freshHome(); const cwd = freshHome(); // no ra.json anywhere
    const r = importEntry(gitPlugin(), home, { cwd });
    expect(r.status).not.toBe("refused");
    expect(r.record.installSource).toBe("git+https://github.com/o/r#v1");
    expect(r.record.installRule).toBeUndefined();
  });
  test("policy from ~/.ra/ra.json; malformed policy fails closed by name", () => {
    const home = freshHome(); const cwd = freshHome();
    mkdirSync(join(home, ".ra"), { recursive: true });
    writeFileSync(join(home, ".ra", "ra.json"), JSON.stringify({ plugin_runtime: { install_allow: ["*"] } }));
    expect(readInstallPolicy(home, cwd).rules).toEqual(["*"]);
    expect(importEntry(gitPlugin(), home, { cwd }).status).toBe("refused");
    const home2 = freshHome();
    mkdirSync(join(home2, ".ra"), { recursive: true });
    writeFileSync(join(home2, ".ra", "ra.json"), JSON.stringify({ plugin_runtime: { install_allow: "everything" } }));
    const r = importEntry(gitPlugin(), home2, { cwd });
    expect(r.status).toBe("refused");
    expect(r.report.join("\n")).toContain("fail-closed");
  });
  test("CLI: refused import exits 1 with named reason; help documents policy", () => {
    const home = freshHome();
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ plugins: ["git+https://github.com/o/r#v1"] }));
    mkdirSync(join(home, ".ra"), { recursive: true });
    writeFileSync(join(home, ".ra", "ra.json"), JSON.stringify({ plugin_runtime: { install_allow: ["*"] } }));
    const cwd = process.cwd();
    try {
      process.chdir(freshHome()); // no project ra.json shadowing
      const res = pluginsCommand(["import", "git+https://github.com/o/r#v1"], { home });
      expect(res.code).toBe(1);
      expect(res.text).toContain("refused");
      expect(res.text).toContain("wildcard allows never match git");
    } finally { process.chdir(cwd); }
    expect(pluginsCommand(["help"], { home }).text).toContain("install_allow");
  });
  test("config validate knows plugin_runtime + install_allow shape", () => {
    const good = validateConfigData({ plugin_runtime: { hooks: "on", install_allow: ["*"] } }, "ra.json");
    expect(good.filter((i) => i.severity === "error")).toEqual([]);
    expect(good.some((i) => i.message.includes("unknown top-level"))).toBe(false);
    const badCfg = validateConfigData({ plugin_runtime: { install_allow: [1] } }, "ra.json");
    expect(badCfg.some((i) => i.key === "plugin_runtime.install_allow" && i.severity === "error")).toBe(true);
  });
});
