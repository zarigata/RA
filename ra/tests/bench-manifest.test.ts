// tests/bench-manifest.test.ts — P11.2 community-manifest readiness
// (director order 2026-12-16; HF harness-hub brief).
//
// Pins: manifest generation honesty (placeholders only, key_env is a
// name, sha256 computed over real artifact bytes or null+unpinned —
// never fabricated), validator naming hostile manifests (real keys,
// real URLs, fake pins, missing placeholders), headless task-file
// parsing (empty/huge/malformed refuse by name), ATIF export from a
// recorded session (redacted, cwd/raw-id withheld, unknown metrics
// null), and dry-run refusing live. No submission, no model calls.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  buildCommunityManifest, validateCommunityManifest, parseHeadlessTaskFile,
  sessionToAtif, validateAtif, dryRunHeadless, ManifestError,
  ENV_PLACEHOLDERS, MAX_TASK_FILE_BYTES,
} from "../src/bench/manifest.ts";
import type { Session } from "../src/server/session.ts";

const V = "2699.9";
const SECRET = "sk-" + "A".repeat(32);

function session(patch: Partial<Session> = {}): Session {
  return {
    id: "/home/someone/secret-project", cwd: "/home/someone/secret-project",
    simpleMode: false, created: 1_700_000_000_000,
    messages: [
      { role: "system", content: "You are RA.", ts: 1_700_000_000_000 },
      { role: "user", content: `fix it, key is ${SECRET} at https://internal.example.com:8443/v1`, ts: 1_700_000_001_000 },
      { role: "assistant", content: "done. api_key=supersecretvalue bearer abcdefgh12345678", ts: 1_700_000_002_000 },
    ],
    ...patch,
  };
}

describe("manifest generation", () => {
  test("unpinned by default: sha256 null, note says so, placeholders exact", () => {
    const m = buildCommunityManifest({ version: V });
    expect(m.version).toBe(V);
    expect(m.install).toMatchObject({ artifact: null, sha256: null, pinned: false });
    expect(m.install.note).toMatch(/UNPINNED/);
    expect(m.env).toEqual({ ...ENV_PLACEHOLDERS });
    expect(m.key_env).toBe("RA_API_KEY");
    expect(m.run_command).toContain("{{task_file}}");
    expect(m.run_command).toContain("{{trajectory_file}}");
    expect(m.version_command).toBe("ra version");
    expect(m.readiness.submission).toBe("gated-director-word");
    expect(m.headless.live).toBe(false);
    expect(validateCommunityManifest(m)).toEqual([]);
    expect(JSON.stringify(m)).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
  });

  test("pinned: sha256 is the real hash of the named artifact bytes", () => {
    const bytes = new TextEncoder().encode("fake release bytes");
    const m = buildCommunityManifest({ version: V, artifact: { name: "ra-linux-x64", bytes } });
    expect(m.install.pinned).toBe(true);
    expect(m.install.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(validateCommunityManifest(m)).toEqual([]);
  });

  test("refuses invented/empty inputs by name", () => {
    expect(() => buildCommunityManifest({ version: "" })).toThrow(ManifestError);
    expect(() => buildCommunityManifest({ version: "1 2" })).toThrow(/bare version/);
    expect(() => buildCommunityManifest({ version: V, artifact: { name: "../ra", bytes: new Uint8Array([1]) } })).toThrow(/bare file name/);
    expect(() => buildCommunityManifest({ version: V, artifact: { name: "ra", bytes: new Uint8Array(0) } })).toThrow(/empty/);
  });
});

describe("manifest validation (hostile)", () => {
  const good = () => JSON.parse(JSON.stringify(buildCommunityManifest({ version: V })));

  test("missing fields are named", () => {
    const m = good(); delete m.key_env; delete m.env; delete m.run_command;
    const errors = validateCommunityManifest(m);
    expect(errors.join(" ")).toContain("key_env");
    expect(errors.join(" ")).toContain("env");
    expect(errors.join(" ")).toContain("run_command");
  });

  test("real key / real URL / fake pin are named, never repaired", () => {
    const m = good();
    m.key_env = SECRET;
    m.env.RA_BASE_URL = "https://api.example.com/v1";
    m.install = { kind: "release-artifact", artifact: "ra", sha256: "not-a-hash", pinned: true, note: "x" };
    const errors = validateCommunityManifest(m).join(" ");
    expect(errors).toContain("key_env");
    expect(errors).toContain("RA_BASE_URL");
    expect(errors).toContain("sha256");
  });

  test("unpinned with a hash, and bad effort mapping, are named", () => {
    const m = good();
    m.install.sha256 = "a".repeat(64);
    m.effort_map = { medium: "turbo" };
    const errors = validateCommunityManifest(m).join(" ");
    expect(errors).toContain("unpinned");
    expect(errors).toContain("effort_map.medium");
  });

  test("non-objects refused", () => {
    expect(validateCommunityManifest(null)).toHaveLength(1);
    expect(validateCommunityManifest([1])).toHaveLength(1);
    expect(validateCommunityManifest("x")).toHaveLength(1);
  });
});

describe("headless task file", () => {
  test("JSON and plain-text forms parse", () => {
    expect(parseHeadlessTaskFile('{"task_id":"t1","instruction":"do x","timeout_ms":5000}'))
      .toMatchObject({ taskId: "t1", instruction: "do x", timeoutMs: 5000, format: "json" });
    expect(parseHeadlessTaskFile("  do y  ")).toMatchObject({ taskId: null, instruction: "do y", format: "text" });
  });

  test("empty / huge / malformed refuse by name", () => {
    expect(() => parseHeadlessTaskFile("")).toThrow(/empty/);
    expect(() => parseHeadlessTaskFile("x".repeat(MAX_TASK_FILE_BYTES + 1))).toThrow(/exceeds/);
    expect(() => parseHeadlessTaskFile("{not json")).toThrow(/malformed JSON/);
    expect(() => parseHeadlessTaskFile('{"task_id":"t"}')).toThrow(/instruction/);
    expect(() => parseHeadlessTaskFile('{"instruction":"x","timeout_ms":-1}')).toThrow(/timeout_ms/);
    expect(() => parseHeadlessTaskFile('{"instruction":"x","timeout_ms":"soon"}')).toThrow(/timeout_ms/);
  });

  test("secret-bearing instruction is scrubbed before echo", () => {
    const t = parseHeadlessTaskFile(`use ${SECRET} please`);
    expect(t.instruction).not.toContain(SECRET);
    expect(t.instruction).toContain("[redacted]");
  });
});

describe("ATIF export", () => {
  test("shape, source mapping, redaction, cwd/id withheld, null metrics", () => {
    const a = sessionToAtif(session({ modelOverride: "model-x" }), { version: V });
    expect(validateAtif(a)).toEqual([]);
    expect(a.steps.map((s) => s.source)).toEqual(["system", "user", "agent"]);
    expect(a.steps.map((s) => s.step_id)).toEqual([1, 2, 3]);
    expect(a.agent).toEqual({ name: "ra", version: V, model_name: "model-x" });
    expect(a.final_metrics).toMatchObject({ total_steps: 3, total_input_tokens: null, total_cost_usd: null });
    const blob = JSON.stringify(a);
    expect(blob).not.toContain(SECRET);
    expect(blob).not.toContain("internal.example.com");
    expect(blob).not.toContain("supersecretvalue");
    expect(blob).not.toContain("secret-project");
    expect(blob).not.toContain("/home/someone");
    expect(a.session_id).toMatch(/^ra-[0-9a-f]{16}$/);
    expect(a.steps[0]!.timestamp).toBe(new Date(1_700_000_000_000).toISOString());
    expect(a.steps[0]!.tool_calls).toBeNull();
  });

  test("empty session exports zero steps honestly; bad shapes refuse", () => {
    const a = sessionToAtif(session({ messages: [] }), { version: V });
    expect(a.steps).toEqual([]);
    expect(a.final_metrics.total_steps).toBe(0);
    expect(a.agent.model_name).toBeNull();
    expect(() => sessionToAtif(null as unknown as Session, { version: V })).toThrow(ManifestError);
    expect(() => sessionToAtif(session(), { version: "" })).toThrow(/version/);
  });

  test("validator names secret-bearing / path-id trajectories", () => {
    const a = JSON.parse(JSON.stringify(sessionToAtif(session(), { version: V })));
    a.session_id = "/home/someone/x";
    a.steps[1].message = `key ${SECRET}`;
    a.final_metrics.total_steps = 99;
    const errors = validateAtif(a).join(" ");
    expect(errors).toContain("session_id");
    expect(errors).toContain("secret-shaped");
    expect(errors).toContain("total_steps");
  });
});

describe("dry-run", () => {
  test("parses task, validates manifest, refuses live, calls nothing", () => {
    const r = dryRunHeadless('{"task_id":"t9","instruction":"do z"}', { version: V });
    expect(r.lane).toBe("dry-run");
    expect(r.live).toBe(false);
    expect(r.manifestErrors).toEqual([]);
    expect(r.wouldRun).toContain("{{task_file}}");
    expect(r.refusal).toMatch(/not authorized/);
    expect(() => dryRunHeadless("", { version: V })).toThrow(/empty/);
  });
});
