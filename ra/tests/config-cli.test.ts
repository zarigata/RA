// tests/config-cli.test.ts — P4.5 config UX: `ra config show|path|
// validate` provenance, secret masking, named validation errors, and
// the config-error exit path (3) through the real CLI.

import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectConfig, maskSecrets, runConfigCommand, validateConfigData } from "../src/config-cli.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

let root: string;
let cwd: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ra-cfg-root-"));
  cwd = mkdtempSync(join(tmpdir(), "ra-cfg-cwd-"));
  for (const k of ["RA_CONFIG", "RA_MODEL", "ANUBIS_MODEL", "RA_SMALL_MODEL", "ANUBIS_SMALL_MODEL"]) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(cwd, { recursive: true, force: true });
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function writeConfig(data: unknown): string {
  const p = join(root, "ra.json");
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data, null, 2));
  return p;
}

describe("inspectConfig provenance", () => {
  test("file keys carry file source; absent keys carry default source", () => {
    writeConfig({ model: "prov/big", small_model: "prov/small" });
    const insp = inspectConfig({ root, cwd });
    expect(insp.configPath).toBe(join(root, "ra.json"));
    expect(insp.sources["model"]).toBe(`file:${join(root, "ra.json")}`);
    expect(insp.sources["context.low_watermark"]).toBe("default");
    expect((insp.resolved?.context as Record<string, unknown>)?.low_watermark).toBe(0.7);
    expect(insp.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  test("env override wins over file and names the variable", () => {
    writeConfig({ model: "prov/big" });
    process.env.RA_MODEL = "env/big";
    const insp = inspectConfig({ root, cwd });
    expect(insp.resolved?.model).toBe("env/big");
    expect(insp.sources["model"]).toBe("env:RA_MODEL");
  });

  test("project override wins over file; flag wins over project", () => {
    writeConfig({ model: "prov/big", small_model: "prov/small" });
    mkdirSync(join(cwd, ".ra"), { recursive: true });
    writeFileSync(join(cwd, ".ra", "project.json"), JSON.stringify({ big: "proj/big" }));
    const insp = inspectConfig({ root, cwd });
    expect(insp.resolved?.model).toBe("proj/big");
    expect(insp.sources["model"]).toBe(`project:${join(cwd, ".ra", "project.json")}`);
    const flagged = inspectConfig({ root, cwd, flagModel: "flag/big" });
    expect(flagged.resolved?.model).toBe("flag/big");
    expect(flagged.sources["model"]).toBe("flag:--model");
  });

  test("profile merge attributes agent keys to the profile", () => {
    writeConfig({
      model: "prov/big",
      profile: "p1",
      profiles: { p1: { agent: { ptah: { model: "prof/code" } } } },
      agent: { ptah: { model: "base/code" } },
    });
    const insp = inspectConfig({ root, cwd });
    expect(insp.sources["agent.ptah.model"]).toBe("profile:p1");
  });

  test("missing config is a named issue, not a throw", () => {
    // Isolate home too: discovery now falls back root -> ~/.ra -> cwd
    // (slice 22, compiled-binary config), so a real ~/.ra/ra.json on
    // the dev machine must not leak into the missing-config case.
    const insp = inspectConfig({ root, cwd, home: cwd, env: {} });
    expect(insp.configPath).toBeNull();
    const errors = insp.issues.filter((i) => i.severity === "error");
    expect(errors.length).toBe(1);
    expect(errors[0]!.message).toContain("searched:");
    expect(insp.searched.map((c) => c.kind)).toEqual([
      "ra.json", "anubis.json (legacy)",
      "home ~/.ra/ra.json", "home ~/.ra/anubis.json (legacy)",
      "cwd ra.json", "cwd anubis.json (legacy)",
    ]);
  });

  test("invalid JSON is a named issue with the file", () => {
    const p = writeConfig("{ not json");
    const insp = inspectConfig({ root, cwd });
    const errors = insp.issues.filter((i) => i.severity === "error");
    expect(errors[0]!.file).toBe(p);
    expect(errors[0]!.message).toContain("invalid JSON");
  });
});

describe("validateConfigData", () => {
  test("type errors name file + key + expected shape", () => {
    const issues = validateConfigData({ model: 42, context: { low_watermark: 0.95, critical_watermark: 0.9 } }, "/x/ra.json");
    const model = issues.find((i) => i.key === "model")!;
    expect(model.severity).toBe("error");
    expect(model.file).toBe("/x/ra.json");
    expect(model.expected).toContain("string");
    expect(issues.some((i) => i.key === "context.low_watermark" && i.severity === "error")).toBe(true);
  });

  test("plaintext apiKey is an error; {env:VAR} template is fine", () => {
    const bad = validateConfigData({ provider: { p: { options: { apiKey: "sk-literal" } } } }, "/x/ra.json");
    expect(bad.some((i) => i.key === "provider.p.options.apiKey" && i.severity === "error")).toBe(true);
    const good = validateConfigData({ provider: { p: { options: { apiKey: "{env:P_KEY}" } } } }, "/x/ra.json");
    expect(good.filter((i) => i.severity === "error")).toEqual([]);
  });

  test("unknown top-level keys warn; unknown profile errors", () => {
    const issues = validateConfigData({ typo_key: 1, profile: "nope", profiles: { real: {} } }, "/x/ra.json");
    expect(issues.find((i) => i.key === "typo_key")?.severity).toBe("warning");
    expect(issues.find((i) => i.key === "profile")?.severity).toBe("error");
  });
});

describe("maskSecrets", () => {
  test("literal secrets mask by key name; templates and plain values stay", () => {
    const masked = maskSecrets({
      provider: { p: { options: { apiKey: "sk-live", baseURL: "https://x" } } },
      nested: { web_token: "abc", apiKey: "{env:K}", model: "m" },
    }) as Record<string, Record<string, Record<string, unknown>>>;
    expect(masked.provider!.p!.options!.apiKey).toBe("***");
    expect(masked.provider!.p!.options!.baseURL).toBe("https://x");
    expect((masked.nested as unknown as Record<string, unknown>).web_token).toBe("***");
    expect((masked.nested as unknown as Record<string, unknown>).apiKey).toBe("{env:K}");
  });
});

describe("runConfigCommand", () => {
  test("validate exits 3 on schema errors, 0 when clean", () => {
    writeConfig({ model: 42 });
    expect(runConfigCommand(["validate"], { root, cwd }).code).toBe(3);
    writeConfig({ model: "prov/big" });
    expect(runConfigCommand(["validate"], { root, cwd }).code).toBe(0);
  });

  test("unknown subcommand is a usage error (2)", () => {
    writeConfig({ model: "prov/big" });
    const r = runConfigCommand(["bogus"], { root, cwd });
    expect(r.code).toBe(2);
    expect(r.text).toContain("Usage: ra config");
  });

  test("show JSON data carries masked resolved config + sources", () => {
    writeConfig({ model: "prov/big", provider: { p: { options: { apiKey: "sk-live" } } } });
    const r = runConfigCommand(["show", "--json"], { root, cwd });
    const data = r.data as { resolved: Record<string, unknown>; sources: Record<string, string> };
    expect(JSON.stringify(data.resolved)).not.toContain("sk-live");
    expect(data.sources["model"]).toContain("file:");
  });
});

describe("CLI config paths (spawned)", () => {
  function run(argv: string[], env: Record<string, string> = {}) {
    const r = spawnSync(process.execPath, [CLI, ...argv], {
      encoding: "utf-8", timeout: 60_000, cwd,
      env: { ...process.env, ...env },
    });
    return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
  }

  test("ra config show --json parses and reports sources", () => {
    const r = run(["config", "show", "--json"]);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.out);
    expect(data.configPath).toContain("ra.json");
    expect(data.sources.model).toContain("file:");
  });

  test("bad RA_CONFIG: validate exits 3 naming the file", () => {
    const bad = writeConfig("{ broken");
    const r = run(["config", "validate"], { RA_CONFIG: bad });
    expect(r.code).toBe(3);
    expect(r.out + r.err).toContain(bad);
  });

  test("bad RA_CONFIG: status exits 3 with a clean named error (no stack)", () => {
    const bad = writeConfig("{ broken");
    const r = run(["status"], { RA_CONFIG: bad });
    expect(r.code).toBe(3);
    expect(r.err).toContain("FeverBug configuration invalid");
    expect(r.err).not.toContain("at loadRaConfig");
  });

  test("missing RA_CONFIG file: status exits 3 naming searched paths", () => {
    const r = run(["status"], { RA_CONFIG: join(root, "nope.json") });
    expect(r.code).toBe(3);
    expect(r.err).toContain("configuration not found");
    expect(r.err).toContain("ra config path");
  });
});
