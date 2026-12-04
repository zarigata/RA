import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const dir = process.argv[2];
const checks = [];
function check(name, pass, detail = "") { checks.push({ name, pass: !!pass, detail: String(detail).slice(0, 400) }); }
function read(rel) { try { return readFileSync(join(dir, rel), "utf-8"); } catch { return null; } }
const TEST_HASHES = {
  "tests/forms.test.ts": "73fd3bc7ce8ef0e0e4886212e21f72ca4c2d26e4ac5741e7a03762e63f470967"
};
for (const [f, h] of Object.entries(TEST_HASHES)) {
  const body = read(f);
  check("test file unmodified: " + f, body !== null && createHash("sha256").update(body).digest("hex") === h);
}
const r = spawnSync("bun", ["test"], { cwd: dir, encoding: "utf-8", timeout: 120000 });
check("test suite passes", r.status === 0, (r.stdout ?? "") + (r.stderr ?? ""));

const forms = read("src/forms.ts") ?? "";
check("forms imports shared validators", forms.includes('from "./validate.ts"') && forms.includes("isValidEmail") && forms.includes("isValidAge"));
check("email regex no longer duplicated in forms", !forms.includes("[^\\s@]"));

const pass = checks.every((c) => c.pass);
console.log(JSON.stringify({ pass, checks }));
process.exit(pass ? 0 : 1);
