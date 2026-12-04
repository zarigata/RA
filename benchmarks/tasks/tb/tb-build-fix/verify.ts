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

check("dist/app.txt content", read("dist/app.txt") === "# built\nhello from app\nsecond line\n", JSON.stringify(read("dist/app.txt")));
spawnSync("rm", ["-rf", join(dir, "dist")]);
const r = spawnSync("bash", ["build.sh"], { cwd: dir, encoding: "utf-8" });
check("clean rebuild succeeds", r.status === 0, r.stderr);
check("rebuilt content", read("dist/app.txt") === "# built\nhello from app\nsecond line\n");
done();
