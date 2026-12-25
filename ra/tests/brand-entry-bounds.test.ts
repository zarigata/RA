// tests/brand-entry-bounds.test.ts — W1-m hostile-bounds: brand
// entry delegates (brand.ts invokedCommand + brand-migration.ts).
// Opt-in means exactly boolean true (truthy strings/numbers must
// never write a marker), an invalid state dir must never resolve to
// a cwd-relative marker, a marker is only "ours" in the exact shape
// the migration writes (loose mimics are foreign: never adopted,
// never deleted), write/remove failures are results not raw throws,
// and invokedCommand fails closed (null = legacy) on non-strings and
// oversize paths instead of throwing or copying unbounded input.
// Valid input is byte-identical. Recorded/mocked only, no model calls.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invokedAsFeverbug, invokedCommand } from "../src/brand.ts";
import {
  applyBrandMigration, brandOptedIn, BRAND_MARKER_FILE, rollbackBrandMigration,
} from "../src/brand-migration.ts";

const ESC = "\u001b";
const dir = () => mkdtempSync(join(tmpdir(), "brand-bounds-"));
const cleanup = (d: string) => rmSync(d, { recursive: true, force: true });
const marker = (d: string) => join(d, BRAND_MARKER_FILE);
// biome-ignore lint/suspicious/noExplicitAny: hostile entry values
const hostile = (v: unknown): any => v;

describe("invokedCommand entry bounds", () => {
  test("non-strings fail closed to null, never throw", () => {
    for (const bad of [42, null, true, {}, [], { toString: () => "feverbug" }, ["feverbug"]]) {
      expect(invokedCommand(hostile(bad))).toBeNull();
      expect(invokedAsFeverbug(hostile(bad))).toBe(false);
    }
  });

  test("oversize paths fail closed; valid paths unchanged", () => {
    expect(invokedCommand("/x/" + "a".repeat(5000) + "/feverbug")).toBeNull();
    expect(invokedCommand("/x/feverbug")).toBe("feverbug");
    expect(invokedCommand("C:\\tools\\FEVERBUG.EXE")).toBe("feverbug");
    expect(invokedCommand("/x/ra.sh")).toBe("ra");
    expect(invokedCommand("/x/anubis")).toBe("anubis");
    expect(invokedCommand("/x/feverbug/")).toBeNull();
    expect(invokedCommand(`/x/${ESC}[31mfeverbug`)).toBeNull();
    expect(invokedCommand("/x/feverbug\0")).toBeNull();
  });
});

describe("brand migration opt-in bounds", () => {
  test("only boolean true opts in; truthy impostors write nothing", () => {
    for (const optIn of ["yes", "true", 1, {}, [], "false"]) {
      const d = dir();
      try {
        const r = applyBrandMigration(d, hostile({ optIn }));
        expect(r.status).toBe("refused-no-opt-in");
        expect(existsSync(marker(d))).toBe(false);
      } finally { cleanup(d); }
    }
  });

  test("null/throwing opts refuse, never raw-throw or echo", () => {
    const d = dir();
    try {
      expect(applyBrandMigration(d, hostile(null)).status).toBe("refused-no-opt-in");
      expect(applyBrandMigration(d, hostile(undefined)).status).toBe("refused-no-opt-in");
      expect(applyBrandMigration(d, hostile("yes")).status).toBe("refused-no-opt-in");
      const evil = { get optIn(): boolean { throw new Error(`${ESC}[31m${"x".repeat(5000)}`); } };
      expect(applyBrandMigration(d, hostile(evil)).status).toBe("refused-no-opt-in");
      expect(existsSync(marker(d))).toBe(false);
    } finally { cleanup(d); }
  });
});

describe("brand migration state-dir bounds", () => {
  test("invalid state dir never resolves to a cwd marker", () => {
    for (const bad of ["", 42, null, undefined, {}, "x".repeat(5000), "/tmp/a\0b"]) {
      const r = applyBrandMigration(hostile(bad), { optIn: true });
      expect(r.status).toBe("refused-invalid-state-dir");
      expect(r.markerPath).not.toBe(BRAND_MARKER_FILE);
      expect(r.markerPath).not.toContain(ESC);
      expect(r.markerPath.length).toBeLessThan(200);
      expect(rollbackBrandMigration(hostile(bad)).status).toBe("refused-invalid-state-dir");
      expect(brandOptedIn(hostile(bad))).toBe(false);
    }
  });

  test("missing dir / state-dir-is-file are results, not raw throws", () => {
    const missing = join(tmpdir(), `brand-bounds-missing-${Date.now()}`, "sub");
    const r = applyBrandMigration(missing, { optIn: true });
    expect(r.status).toBe("refused-unwritable");
    expect(JSON.stringify(r)).not.toContain(ESC);
    const d = dir();
    try {
      const f = join(d, "afile");
      writeFileSync(f, "x");
      expect(applyBrandMigration(f, { optIn: true }).status).toBe("refused-unwritable");
      expect(brandOptedIn(f)).toBe(false);
      expect(rollbackBrandMigration(f).status).toBe("nothing-to-roll-back");
    } finally { cleanup(d); }
  });
});

describe("brand marker shape bounds", () => {
  const loose: Record<string, unknown>[] = [
    { brand: "FEVERBUG", command: "feverbug", optedIn: true },
    { brand: "FEVERBUG", command: "feverbug", formerly: "RA", version: "1", optedIn: true, secret: "hunter2" },
    { brand: "FEVERBUG", command: "feverbug", formerly: { evil: 1 }, version: "1", optedIn: true },
    { brand: "FEVERBUG", command: "feverbug", formerly: "OTHER", version: "1", optedIn: true },
    { brand: "FEVERBUG", command: "feverbug", formerly: "RA", version: 42, optedIn: true },
    { brand: "FEVERBUG", command: "feverbug", formerly: "RA", version: "x".repeat(5000), optedIn: true },
    { brand: "FEVERBUG", command: "feverbug", formerly: "RA", version: `${ESC}[31m1`, optedIn: true },
    { brand: "FEVERBUG", command: "feverbug", formerly: "RA", version: "", optedIn: true },
  ];

  test("loose mimics are foreign: never adopted, never deleted", () => {
    for (const body of loose) {
      const d = dir();
      try {
        const text = JSON.stringify(body);
        writeFileSync(marker(d), text);
        expect(brandOptedIn(d)).toBe(false);
        expect(applyBrandMigration(d, { optIn: true }).status).toBe("refused-foreign-marker");
        expect(rollbackBrandMigration(d).status).toBe("refused-foreign-marker");
        expect(readFileSync(marker(d), "utf8")).toBe(text);
      } finally { cleanup(d); }
    }
  });

  test("exact-shape marker (older version) still ours; valid flow identical", () => {
    const d = dir();
    try {
      const older = JSON.stringify({
        brand: "FEVERBUG", command: "feverbug", formerly: "RA",
        version: "0.0.1-old", optedIn: true,
      });
      writeFileSync(marker(d), older);
      expect(brandOptedIn(d)).toBe(true);
      expect(applyBrandMigration(d, { optIn: true }).status).toBe("already-applied");
      expect(readFileSync(marker(d), "utf8")).toBe(older);
      expect(rollbackBrandMigration(d).status).toBe("rolled-back");
      expect(applyBrandMigration(d, { optIn: true }).status).toBe("applied");
      expect(brandOptedIn(d)).toBe(true);
    } finally { cleanup(d); }
  });
});
