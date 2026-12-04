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

function linkOk(rel, target, content) {
  try {
    if (!lstatSync(join(dir, rel)).isSymbolicLink()) return false;
    return readlinkSync(join(dir, rel)) === target && read(rel) === content;
  } catch { return false; }
}
check("readme.link repaired", linkOk("readme.link", "assets/readme.txt", "the readme\n"));
check("logo.link repaired", linkOk("logo.link", "assets/logo.txt", "the logo\n"));
done();
