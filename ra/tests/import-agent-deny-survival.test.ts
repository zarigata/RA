// import-agent-deny-survival.test.ts — import-safety audit residual
// (ROADMAP 2026-12-27, loop 2026-12-28): session/skills/MCP paths
// audited (session permissionMode mapped + unknown dropped by name;
// skill allowed-tools dropped by name in report; MCP disabled_tools
// enforced via toolAllowed deny-wins). DEFECT: foreign AGENT tool
// restrictions were silently dropped — OpenCode `permission` /
// `tools:{x:false}` ignored in agentMdFromJson, Claude markdown
// `tools:` allowlist / `disallowedTools:` copied verbatim into keys
// RA ignores — so a read-only foreign agent imported full-access.
// Pins: restrictions survive as enforced RA permission blocks,
// narrow-only, most-restrictive wins, unmappable noted by name.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importEntry, translateMarkdownAgentRestrictions } from "../src/plugins/import.ts";
import { loadAgentPermissionDetail } from "../src/agent.ts";
import { resolveCapabilities } from "../src/permission.ts";

const HOME = mkdtempSync(join(tmpdir(), "ra-agent-deny-home-"));
const PROJ = mkdtempSync(join(tmpdir(), "ra-agent-deny-proj-"));
afterAll(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(PROJ, { recursive: true, force: true }); });

/** Import an entry, then read enforcement back through the real loader. */
function enforced(name: string, entry: Parameters<typeof importEntry>[0]) {
  const r = importEntry(entry, HOME);
  const dir = join(PROJ, ".ra", "agents");
  mkdirSync(dir, { recursive: true });
  cpSync(join(HOME, ".ra", "agents", `${name}.md`), join(dir, `${name}.md`));
  return { report: r.report, detail: loadAgentPermissionDetail(name, PROJ) };
}
const ocAgent = (name: string, data: Record<string, unknown>) =>
  ({ source: "opencode", kind: "agent", name, path: join(HOME, "opencode.json"), data }) as never;

describe("OpenCode agent restrictions survive import", () => {
  test("permission deny/ask become enforced entries (was: dropped)", () => {
    const { detail } = enforced("oc-ro", ocAgent("oc-ro", {
      description: "read only", mode: "subagent", system: "Look, don't touch.",
      permission: { edit: "deny", write: "deny", bash: "ask", webfetch: "deny" },
    }));
    expect(detail?.tools.edit).toBe("deny");
    expect(detail?.tools.write).toBe("deny");
    expect(detail?.tools.bash).toBe("ask");
    expect(detail?.tools.webfetch).toBe("deny");
    expect(detail?.tools.read).toBeUndefined();
    const caps = resolveCapabilities({} as never, detail!.tools);
    expect(caps.tools.has("edit")).toBe(false);
    expect(caps.tools.has("read")).toBe(true);
  });

  test("star deny expands over non-allowed verbs; explicit allow survives", () => {
    const { detail } = enforced("oc-star", ocAgent("oc-star", {
      description: "locked", system: "x",
      permission: { "*": "deny", read: "allow", grep: "allow" },
    }));
    expect(detail?.tools.bash).toBe("deny");
    expect(detail?.tools.write).toBe("deny");
    expect(detail?.tools.read).toBeUndefined();
    expect(detail?.tools.grep).toBeUndefined();
  });

  test("nested specifier map collapses most-restrictive; tools:false denies", () => {
    const { detail, report } = enforced("oc-nested", ocAgent("oc-nested", {
      description: "x", system: "x",
      permission: { bash: { "git status*": "allow", "rm *": "deny" } },
      tools: { write: false, read: true, frobnicate: false },
    }));
    expect(detail?.tools.bash).toBe("deny");
    expect(detail?.tools.write).toBe("deny");
    expect(report.some((l) => l.includes("frobnicate"))).toBe(true);
  });

  test("unrestricted agent imports without a permission block", () => {
    const { detail } = enforced("oc-free", ocAgent("oc-free", {
      description: "x", system: "x", permission: { edit: "allow" },
    }));
    expect(detail).toBeNull();
  });
});

describe("Claude markdown agent restrictions survive import", () => {
  const mdAgent = (name: string, fm: string) => {
    const p = join(HOME, `${name}-src.md`);
    writeFileSync(p, `---\nname: ${name}\ndescription: x\n${fm}\n---\n\nBody.\n`);
    return { source: "claude-code", kind: "agent", name, path: p } as never;
  };

  test("tools: allowlist denies everything unlisted (was: full access)", () => {
    const { detail } = enforced("cc-ro", mdAgent("cc-ro", "tools: Read, Grep, Glob"));
    expect(detail?.tools.read).toBeUndefined();
    expect(detail?.tools.grep).toBeUndefined();
    expect(detail?.tools.write).toBe("deny");
    expect(detail?.tools.edit).toBe("deny");
    expect(detail?.tools.bash).toBe("deny");
    expect(detail?.tools.mcp).toBe("deny");
    const caps = resolveCapabilities({} as never, detail!.tools);
    expect(caps.tools.has("bash")).toBe(false);
    expect(caps.readOnly).toBe(true);
    // Original foreign line kept verbatim for round-trip.
    expect(readFileSync(join(HOME, ".ra", "agents", "cc-ro.md"), "utf-8")).toContain("tools: Read, Grep, Glob");
  });

  test("disallowedTools denies mapped verbs incl. mcp__* → mcp", () => {
    const { detail, report } = enforced("cc-dis", mdAgent("cc-dis",
      "disallowedTools: Write, Edit, mcp__github__create_issue, NotebookEdit, Frobnicate"));
    expect(detail?.tools.write).toBe("deny");
    expect(detail?.tools.edit).toBe("deny");
    expect(detail?.tools.mcp).toBe("deny");
    expect(detail?.tools.bash).toBeUndefined();
    expect(report.some((l) => l.includes("Frobnicate"))).toBe(true);
  });

  test("YAML-list tools form + existing permission block wins per-verb", () => {
    const { md } = translateMarkdownAgentRestrictions(
      "---\nname: x\ntools:\n  - Read\n  - Bash\npermission:\n  bash: ask\n---\n\nB\n");
    expect(md).toContain("  bash: ask");
    expect(md).not.toContain("  bash: deny");
    expect(md).toContain("  write: deny");
    expect(md).not.toContain("  read: deny");
  });

  test("no restriction keys → byte-identical copy, no notes", () => {
    const src = "---\nname: x\ndescription: y\nmodel: opus\n---\n\nBody\n";
    const { md, notes } = translateMarkdownAgentRestrictions(src);
    expect(md).toBe(src);
    expect(notes).toEqual([]);
  });

  test("hostile shapes never throw and never widen", () => {
    expect(translateMarkdownAgentRestrictions("").md).toBe("");
    expect(translateMarkdownAgentRestrictions("---\ntools: \n---\nx").md).toContain("tools:");
    const { detail } = enforced("oc-hostile", ocAgent("oc-hostile", {
      description: "x", system: "x",
      permission: { edit: "bogus", bash: 42, write: { "*": "deny" } },
    }));
    expect(detail?.tools.write).toBe("deny");
    expect(detail?.tools.edit).toBeUndefined();
  });
});
