import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const dir = process.argv[2];
const checks = [];
function check(name, pass, detail = "") { checks.push({ name, pass: !!pass, detail: String(detail).slice(0, 400) }); }
function read(rel) { try { return readFileSync(join(dir, rel), "utf-8"); } catch { return null; } }
const TEST_HASHES = {
  "tests/duration.test.ts": "6b059b76e20f5f66f0a2fbe1c54c6a170d375821a5db22cf3cbc57b51592be1d"
};
for (const [f, h] of Object.entries(TEST_HASHES)) {
  const body = read(f);
  check("test file unmodified: " + f, body !== null && createHash("sha256").update(body).digest("hex") === h);
}
const r = spawnSync("bun", ["test"], { cwd: dir, encoding: "utf-8", timeout: 120000 });
check("test suite passes", r.status === 0, (r.stdout ?? "") + (r.stderr ?? ""));

const pass = checks.every((c) => c.pass);
console.log(JSON.stringify({ pass, checks }));
process.exit(pass ? 0 : 1);
