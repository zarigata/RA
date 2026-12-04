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

check("old names gone", !existsSync(join(dir, "img_001.jpg")) && !existsSync(join(dir, "img_002.jpg")) && !existsSync(join(dir, "img_003.jpg")));
check("new names present with content", read("photo-001.jpg") === "JPEGDATA1\n" && read("photo-002.jpg") === "JPEGDATA2\n" && read("photo-003.jpg") === "JPEGDATA3\n");
check("notes.txt untouched", read("notes.txt") === "keep me\n");
check("manifest exact", read("manifest.txt") === "photo-001.jpg\nphoto-002.jpg\nphoto-003.jpg\n", JSON.stringify(read("manifest.txt")));
done();
