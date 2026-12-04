// tests/config-edit.test.ts — P5.4 `ra config edit`: scalar set/unset,
// schema validation BEFORE write (invalid → exit 3, file byte-identical),
// atomic write, secret refusal naming the {env:VAR} rule.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editConfigValue, runConfigCommand } from "../src/config-cli.ts";
import { EXIT } from "../src/exit-codes.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

function withConfig(initial: unknown, fn: (dir: string, file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "ra-config-edit-"));
  const file = join(dir, "ra.json");
  writeFileSync(file, typeof initial === "string" ? initial : JSON.stringify(initial, null, 2));
  try {
    fn(dir, file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BASE = { model: "fakelan/tiny", small_model: "fakelan/tiny", budget: { session_usd: 2 } };

describe("ra config edit (unit)", () => {
  test("sets a scalar key, parses JSON scalars, writes atomically", () => {
    withConfig(BASE, (dir, file) => {
      const r = editConfigValue({ root: dir, cwd: dir, key: "budget.session_usd", value: "5.5", env: { RA_CONFIG: file } });
      expect(r.code).toBe(EXIT.OK);
      expect(r.value).toBe(5.5);
      const after = JSON.parse(readFileSync(file, "utf-8")) as { budget: { session_usd: number } };
      expect(after.budget.session_usd).toBe(5.5);
      // atomic write leaves no tmp file behind
      expect(readdirSync(dir).filter((f) => f.includes(".tmp."))).toEqual([]);
    });
  });

  test("sets nested string + boolean keys, creating intermediate objects", () => {
    withConfig(BASE, (dir, file) => {
      expect(editConfigValue({ root: dir, cwd: dir, key: "theme", value: "stone", env: { RA_CONFIG: file } }).code).toBe(EXIT.OK);
      expect(editConfigValue({ root: dir, cwd: dir, key: "airgap", value: "true", env: { RA_CONFIG: file } }).code).toBe(EXIT.OK);
      expect(editConfigValue({ root: dir, cwd: dir, key: "agent.ptah.temperature", value: "0.7", env: { RA_CONFIG: file } }).code).toBe(EXIT.OK);
      const after = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
      expect(after.theme).toBe("stone");
      expect(after.airgap).toBe(true);
      expect((after.agent as { ptah: { temperature: number } }).ptah.temperature).toBe(0.7);
    });
  });

  test("schema-invalid edit exits 3 and leaves the file byte-identical", () => {
    withConfig(BASE, (dir, file) => {
      const before = readFileSync(file, "utf-8");
      // budget.session_usd must be >= 0; agent temperature must be 0..2; sandbox.mode is an enum
      for (const [key, value] of [["budget.session_usd", "-1"], ["agent.ptah.temperature", "9"], ["sandbox.mode", "bogus"], ["model", "42"]]) {
        const r = editConfigValue({ root: dir, cwd: dir, key, value, env: { RA_CONFIG: file } });
        expect(r.code).toBe(EXIT.CONFIG);
        expect(r.error).toContain("file untouched");
        expect(readFileSync(file, "utf-8")).toBe(before);
      }
    });
  });

  test("secret-pattern keys refuse literal values, naming the {env:VAR} rule; templates pass", () => {
    withConfig(BASE, (dir, file) => {
      const before = readFileSync(file, "utf-8");
      const refused = editConfigValue({ root: dir, cwd: dir, key: "provider.fever.options.apiKey", value: "sk-literal-secret", env: { RA_CONFIG: file } });
      expect(refused.code).toBe(EXIT.CONFIG);
      expect(refused.error).toContain("{env:VAR}");
      expect(refused.error).not.toContain("sk-literal-secret");
      expect(readFileSync(file, "utf-8")).toBe(before);

      const ok = editConfigValue({ root: dir, cwd: dir, key: "provider.fever.options.apiKey", value: "{env:FEVERDREAM_TOKEN}", env: { RA_CONFIG: file } });
      expect(ok.code).toBe(EXIT.OK);
      expect(ok.value).toBe("{env:FEVERDREAM_TOKEN}");
      const after = JSON.parse(readFileSync(file, "utf-8")) as { provider: { fever: { options: { apiKey: string } } } };
      expect(after.provider.fever.options.apiKey).toBe("{env:FEVERDREAM_TOKEN}");
    });
  });

  test("--unset removes the key; unsetting an absent key is a usage error", () => {
    withConfig({ ...BASE, theme: "stone" }, (dir, file) => {
      const r = editConfigValue({ root: dir, cwd: dir, key: "theme", unset: true, env: { RA_CONFIG: file } });
      expect(r.code).toBe(EXIT.OK);
      expect(r.unset).toBe(true);
      expect(JSON.parse(readFileSync(file, "utf-8")) as object).not.toHaveProperty("theme");
      const absent = editConfigValue({ root: dir, cwd: dir, key: "theme", unset: true, env: { RA_CONFIG: file } });
      expect(absent.code).toBe(EXIT.USAGE);
      expect(absent.error).toContain("not present");
    });
  });

  test("non-scalar values and bad key syntax are usage errors; missing/invalid file is config", () => {
    withConfig(BASE, (dir, file) => {
      expect(editConfigValue({ root: dir, cwd: dir, key: "budget", value: "{\"session_usd\":1}", env: { RA_CONFIG: file } }).code).toBe(EXIT.USAGE);
      expect(editConfigValue({ root: dir, cwd: dir, key: "bad key!", value: "x", env: { RA_CONFIG: file } }).code).toBe(EXIT.USAGE);
      expect(editConfigValue({ root: dir, cwd: dir, key: "theme", env: { RA_CONFIG: file } }).code).toBe(EXIT.USAGE);
    });
    withConfig("{ not json", (dir, file) => {
      const before = readFileSync(file, "utf-8");
      const r = editConfigValue({ root: dir, cwd: dir, key: "theme", value: "stone", env: { RA_CONFIG: file } });
      expect(r.code).toBe(EXIT.CONFIG);
      expect(readFileSync(file, "utf-8")).toBe(before);
    });
    const dir = mkdtempSync(join(tmpdir(), "ra-config-edit-"));
    try {
      const r = editConfigValue({ root: dir, cwd: dir, key: "theme", value: "stone", env: { RA_CONFIG: join(dir, "missing.json") } });
      expect(r.code).toBe(EXIT.CONFIG);
      expect(r.error).toContain("no config file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("unknown top-level key edits succeed with a warning (forward-compat)", () => {
    withConfig(BASE, (dir, file) => {
      const r = editConfigValue({ root: dir, cwd: dir, key: "future_key", value: "x", env: { RA_CONFIG: file } });
      expect(r.code).toBe(EXIT.OK);
      expect(r.warnings.some((w) => w.key === "future_key")).toBe(true);
    });
  });
});

describe("ra config edit (command surface)", () => {
  test("runConfigCommand edit + --json shape", () => {
    withConfig(BASE, (dir, file) => {
      process.env.RA_CONFIG = file;
      try {
        const r = runConfigCommand(["edit", "budget.session_usd", "7", "--json"], { root: dir, cwd: dir });
        expect(r.code).toBe(EXIT.OK);
        const data = r.data as { ok: boolean; key: string; value: number };
        expect(data.ok).toBe(true);
        expect(data.value).toBe(7);
        const unset = runConfigCommand(["edit", "budget.session_usd", "--unset"], { root: dir, cwd: dir });
        expect(unset.code).toBe(EXIT.OK);
        expect(unset.text).toContain("unset");
      } finally {
        delete process.env.RA_CONFIG;
      }
    });
  });

  test("spawned CLI: edit round-trips, secret refusal exits 3 without echoing the secret", () => {
    withConfig(BASE, (dir, file) => {
      const env = { ...process.env, RA_CONFIG: file };
      const ok = spawnSync(process.execPath, [CLI, "config", "edit", "theme", "brass", "--json"], { encoding: "utf-8", env });
      expect(ok.status).toBe(0);
      expect(JSON.parse(ok.stdout ?? "{}").value).toBe("brass");
      const refused = spawnSync(process.execPath, [CLI, "config", "edit", "provider.x.options.apiKey", "sk-never-echo"], { encoding: "utf-8", env });
      expect(refused.status).toBe(3);
      expect(`${refused.stdout ?? ""}${refused.stderr ?? ""}`).not.toContain("sk-never-echo");
      expect(readFileSync(file, "utf-8")).not.toContain("sk-never-echo");
    });
  });
});
