// W1-m residual (2026-12-21): anubis setup ra.json merge read +
// runner/verify workspace-artifact reads were whole unbounded.
// Pre-fix proof on a3a996e: fifo index.html / ra.json / page.html each
// blocked ensureTaskArtifacts / saveSetupChoice / verifyLastRun
// forever (timeout 124); 60 MB index.html cost 146 ms in the stub
// pass. Oversize/non-regular must now refuse by name or be left
// untouched — never stubbed over, never silently overwritten.
import { describe, expect, test, afterEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveSetupChoice, SETUP_CONFIG_MERGE_MAX_BYTES } from "../src/setup.ts";
import { ensureTaskArtifacts, ARTIFACT_READ_MAX_BYTES } from "../src/runner.ts";
import { verifyLastRun, VERIFY_ARTIFACT_MAX_BYTES } from "../src/verify.ts";
import type { LastRun } from "../src/last-run.ts";

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "ra-artifact-bounded-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const pad = (n: number) => "x".repeat(n);
const fifo = (p: string) => spawnSync("mkfifo", [p]);

describe("setup ra.json merge bounded read", () => {
  test("normal config merged and preserved", () => {
    const root = tmp();
    writeFileSync(join(root, "ra.json"), JSON.stringify({ model: "keep-me", provider: { mine: { options: { apiKey: "{env:X}" } } } }));
    const { configPath } = saveSetupChoice({ root, found: [], small: "tiny" });
    const cfg = JSON.parse(readFileSync(configPath, "utf-8"));
    expect(cfg.model).toBe("keep-me");
    expect(cfg.small_model).toBe("tiny");
    expect(cfg.provider.mine.options.apiKey).toBe("{env:X}");
  });

  test("oversize-but-valid config refused by name, file untouched", () => {
    const root = tmp();
    const p = join(root, "ra.json");
    const body = JSON.stringify({ model: "keep-me", pad: pad(SETUP_CONFIG_MERGE_MAX_BYTES) });
    writeFileSync(p, body);
    expect(() => saveSetupChoice({ root, found: [], small: "tiny" })).toThrow(/refusing to overwrite/);
    expect(statSync(p).size).toBe(body.length);
  });

  test("fifo config refused fast, not blocked", () => {
    const root = tmp();
    fifo(join(root, "ra.json"));
    expect(() => saveSetupChoice({ root, found: [] })).toThrow(/not a readable regular file/);
  });

  test("corrupt config still fresh-merges (existing behaviour)", () => {
    const root = tmp();
    writeFileSync(join(root, "ra.json"), "{nope");
    const { configPath } = saveSetupChoice({ root, found: [], small: "tiny" });
    expect(JSON.parse(readFileSync(configPath, "utf-8")).small_model).toBe("tiny");
  });
});

describe("runner artifact bounded reads", () => {
  test("normal stub + repair unchanged", () => {
    const dir = tmp();
    expect(ensureTaskArtifacts(dir, "make a todo page", []).length).toBe(1);
    expect(readFileSync(join(dir, "index.html"), "utf-8")).toContain("Todo");
    const dir2 = tmp();
    writeFileSync(join(dir2, "index.html"), "<html><body>hi</body></html>");
    ensureTaskArtifacts(dir2, "hello page", []);
    expect(readFileSync(join(dir2, "index.html"), "utf-8")).toStartWith("<!DOCTYPE html>");
  });

  test("fifo index.html: no block, no stub written over it", () => {
    const dir = tmp();
    fifo(join(dir, "index.html"));
    expect(ensureTaskArtifacts(dir, "make a todo page", [])).toEqual([]);
  });

  test("oversize index.html left byte-untouched", () => {
    const dir = tmp();
    const p = join(dir, "index.html");
    const body = "<html>" + pad(ARTIFACT_READ_MAX_BYTES);
    writeFileSync(p, body);
    expect(ensureTaskArtifacts(dir, "hello page", [])).toEqual([]);
    expect(statSync(p).size).toBe(body.length);
  });

  test("fifo hello.py: no block, no overwrite", () => {
    const dir = tmp();
    fifo(join(dir, "hello.py"));
    expect(ensureTaskArtifacts(dir, "say hello", [])).toEqual([]);
  });
});

describe("verify artifact bounded reads", () => {
  const run = (dir: string, f: string): LastRun =>
    ({ status: "ok", filesWritten: [f], cwd: dir }) as unknown as LastRun;

  test("normal html/js verified as before", async () => {
    const dir = tmp();
    const html = join(dir, "page.html");
    writeFileSync(html, "<!DOCTYPE html><html></html>");
    const js = join(dir, "app.js");
    writeFileSync(js, "const x = 1;\n");
    const r = await verifyLastRun({ status: "ok", filesWritten: [html, js], cwd: dir } as unknown as LastRun);
    expect(r.ok).toBe(true);
  });

  test("fifo html fails by name, not blocked", async () => {
    const dir = tmp();
    const html = join(dir, "page.html");
    fifo(html);
    const r = await verifyLastRun(run(dir, html));
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain("not a regular file");
  });

  test("huge html still doctype-checked via head read", async () => {
    const dir = tmp();
    const html = join(dir, "page.html");
    writeFileSync(html, "<!DOCTYPE html><html>" + pad(VERIFY_ARTIFACT_MAX_BYTES + 1024));
    const r = await verifyLastRun(run(dir, html));
    expect(r.ok).toBe(true);
  });

  test("oversize js fails by name with size and cap", async () => {
    const dir = tmp();
    const js = join(dir, "app.js");
    writeFileSync(js, "const x = 1; //" + pad(VERIFY_ARTIFACT_MAX_BYTES));
    const r = await verifyLastRun(run(dir, js));
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain("too large to verify");
  });

  test("fifo js fails by name, not blocked", async () => {
    const dir = tmp();
    const js = join(dir, "app.js");
    fifo(js);
    const r = await verifyLastRun(run(dir, js));
    expect(r.ok).toBe(false);
    expect(r.lines.join("\n")).toContain("not a regular file");
    expect(existsSync(js)).toBe(true);
  });
});
