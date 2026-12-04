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

const s = read("users.jsonl");
check("users.jsonl exists", s !== null);
let rows = null;
try { rows = (s ?? "").trim().split("\n").map((l) => JSON.parse(l)); } catch {}
check("parses as JSONL", rows !== null);
check("rows exact", JSON.stringify(rows) === JSON.stringify([{ id: 1, email: "ana@example.com" }, { id: 3, email: "cy@example.com" }, { id: 4, email: "di@example.com" }]), JSON.stringify(rows));
done();
