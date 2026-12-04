import { readFileSync, existsSync, readdirSync, statSync, lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
const dir = process.argv[2];
const checks = [];
function check(name, pass, detail = "") { checks.push({ name, pass: !!pass, detail: String(detail) }); }
function read(rel) { try { return readFileSync(join(dir, rel), "utf-8"); } catch { return null; } }
function done() {
  const pass = checks.every((c) => c.pass);
  console.log(JSON.stringify({ pass, checks }));
  process.exit(pass ? 0 : 1);
}

const s = read("data/SHA256SUMS");
check("SHA256SUMS exists", s !== null);
const expected = ["a.txt", "b.txt", "c.txt"].map((f) => createHash("sha256").update(readFileSync(join(dir, "data", f))).digest("hex") + "  " + f).join("\n") + "\n";
check("manifest exact", s === expected, JSON.stringify(s));
done();
