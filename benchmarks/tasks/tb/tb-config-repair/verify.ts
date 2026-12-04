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

let cfg = null;
try { cfg = JSON.parse(read("config.json") ?? ""); } catch {}
check("parses as JSON", cfg !== null);
check("name", cfg?.name === "ra-dev", cfg?.name);
check("port is number 8080", cfg?.port === 8080, cfg?.port);
check("debug is boolean true", cfg?.debug === true, cfg?.debug);
check("host", cfg?.host === "127.0.0.1", cfg?.host);
done();
