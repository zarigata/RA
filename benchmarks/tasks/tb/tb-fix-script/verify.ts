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

let execBit = false;
try { execBit = (statSync(join(dir, "run.sh")).mode & 0o111) !== 0; } catch {}
check("run.sh is executable", execBit);
check("output.txt content", read("output.txt") === "done: 4\n", JSON.stringify(read("output.txt")));
const r = spawnSync("bash", ["run.sh"], { cwd: dir, encoding: "utf-8" });
check("script re-runs cleanly", r.status === 0, r.stderr);
check("output stable after re-run", read("output.txt") === "done: 4\n");
done();
