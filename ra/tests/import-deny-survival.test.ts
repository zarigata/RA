// import-deny-survival.test.ts — import-safety audit (ROADMAP
// 2026-12-27): denied-path/secret rules must survive every RA import
// path, never silently drop. Claude settings import stored rules
// namespaced (claude:<verb>, claude:<verb>:Read(./.env)) but
// enforcement never read those keys, so an imported deny was
// recorded, reported, and inert; and a same-key allow overwrote a
// deny at import time. Pins: imported rules narrow only (bare deny
// → deny, specifier deny/ask → ask floor, imported allow grants
// nothing), most-restrictive wins on collision, hostile shapes
// never widen. Secret-file fixture: Read(./.env) deny.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolPermission, canRunTool, restrictedTools } from "../src/permission.ts";
import { claudeSettingsToImport, applyPermissionRules } from "../src/plugins/import.ts";

const cfg = (tool: Record<string, unknown>) => ({ permission: { tool } }) as never;

describe("imported deny rules are enforced, not just recorded", () => {
  test("bare imported deny denies the verb (was: allow)", () => {
    expect(toolPermission(cfg({ "claude:webfetch": "deny" }), "webfetch")).toBe("deny");
    expect(canRunTool(cfg({ "claude:webfetch": "deny" }), "webfetch", { autoApprove: true })).toBe(false);
  });

  test("secret-path specifier deny floors read at ask, never silent allow", () => {
    const c = cfg({ "claude:read:Read(./.env)": "deny" });
    expect(toolPermission(c, "read")).toBe("ask");
    // Headless: ask without approver denies by name.
    expect(canRunTool(c, "read")).toBe(false);
    // Other verbs untouched.
    expect(toolPermission(c, "glob")).toBe("allow");
  });

  test("specifier ask floors at ask; bare ask floors at ask", () => {
    expect(toolPermission(cfg({ "claude:bash:Bash(git push *)": "ask" }), "bash")).toBe("ask");
    expect(toolPermission(cfg({ "claude:bash": "ask" }), "bash")).toBe("ask");
  });

  test("imported allow never widens (own deny/ask/default stand)", () => {
    expect(toolPermission(cfg({ read: "deny", "claude:read": "allow" }), "read")).toBe("deny");
    expect(toolPermission(cfg({ read: "ask", "claude:read:Read(~/.zshrc)": "allow" }), "read")).toBe("ask");
    expect(toolPermission(cfg({ "claude:read": "allow" }), "read")).toBe("allow");
  });

  test("imported deny beats own allow (most restrictive; delete key to lift)", () => {
    expect(toolPermission(cfg({ read: "allow", "claude:read": "deny" }), "read")).toBe("deny");
    expect(toolPermission(cfg({ "*": "allow", "claude:read:Read(./.env)": "deny" }), "read")).toBe("ask");
  });

  test("alias verbs narrow too: claude:edit deny covers write, claude:bash covers code", () => {
    expect(toolPermission(cfg({ "claude:edit": "deny" }), "write")).toBe("deny");
    expect(toolPermission(cfg({ "claude:bash:Bash(rm *)": "deny" }), "code")).toBe("ask");
  });

  test("hostile imported values floor at ask, never allow, never throw", () => {
    expect(toolPermission(cfg({ "claude:read": "bogus" }), "read")).toBe("ask");
    expect(toolPermission(cfg({ "claude:read:Read(./.env)": 42 }), "read")).toBe("ask");
    const evil: Record<string, unknown> = {};
    Object.defineProperty(evil, "claude:read", { enumerable: true, get() { throw new Error("boom"); } });
    expect(toolPermission(cfg(evil), "read")).toBe("ask");
  });

  test("prefix lookalikes do not narrow other verbs", () => {
    expect(toolPermission(cfg({ "claude:readonly:Read(./.env)": "deny" }), "read")).toBe("allow");
    expect(toolPermission(cfg({ "claude:readx": "deny" }), "read")).toBe("allow");
  });

  test("restrictedTools still surfaces imported deny keys", () => {
    expect(restrictedTools(cfg({ "claude:read:Read(./.env)": "deny" }))).toContain("claude:read:Read(./.env)");
  });
});

describe("import-time collision: most restrictive wins", () => {
  test("deny Read + allow Read keeps deny, noted (was: allow overwrote)", () => {
    const s = claudeSettingsToImport({ permissions: { deny: ["Read"], allow: ["Read"] } });
    expect(s.permissionRules["claude:read"]).toBe("deny");
    expect(s.notes.join("\n")).toContain("most restrictive");
  });

  test("ask vs allow keeps ask; deny vs ask keeps deny; specifier collision too", () => {
    const s = claudeSettingsToImport({
      permissions: { allow: ["Bash", "Read(./.env)"], ask: ["Bash"], deny: ["Read(./.env)"] },
    });
    expect(s.permissionRules["claude:bash"]).toBe("ask");
    expect(s.permissionRules["claude:read:Read(./.env)"]).toBe("deny");
  });

  test("secret-file fixture end to end: settings → ra.json → enforcement", () => {
    const home = mkdtempSync(join(tmpdir(), "ra-import-deny-"));
    try {
      const { permissionRules } = claudeSettingsToImport({
        permissions: { deny: ["Read(./.env)", "WebFetch"], allow: ["Read", "Bash(npm run *)"] },
      });
      const applied = applyPermissionRules(permissionRules, home);
      expect(applied.skipped).toEqual([]);
      const written = JSON.parse(readFileSync(join(home, ".ra", "ra.json"), "utf-8"));
      expect(written.permission.tool["claude:read:Read(./.env)"]).toBe("deny");
      // The written config actually restricts: webfetch denied,
      // read ask-floored by the secret-path deny despite allow Read.
      expect(toolPermission(written, "webfetch")).toBe("deny");
      expect(toolPermission(written, "read")).toBe("ask");
      expect(toolPermission(written, "bash")).toBe("allow");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
