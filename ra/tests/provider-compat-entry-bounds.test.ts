// W1-m provider-compat.ts entry bounds (loop 1746Z): the exported
// mutable PROVIDER_COMPAT / COMPAT_FEATURES made the formatters entry
// delegates over uncontrolled shapes. Negative control (pre-fix
// probe): a null row and a throwing getter raw-threw (masking every
// valid adapter), an unknown support rendered "undefined", and ESC
// escapes + 50k-char evidence smuggled into terminal/docs output
// (252k chars). Valid matrix pinned byte-identical (sha256 prefixes
// from the pre-fix probe). Synthetic mutations only, always restored.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  formatCompatMatrix, compatMatrixMarkdown, PROVIDER_COMPAT, COMPAT_FEATURES,
  COMPAT_ROWS_MAX, COMPAT_EVIDENCE_MAX_CHARS, COMPAT_LABEL_MAX_CHARS,
} from "../src/provider-compat.ts";

const sha16 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

function withCompat(rows: unknown[], features: unknown[], fn: () => void) {
  const origRows = [...PROVIDER_COMPAT];
  const origFeatures = [...COMPAT_FEATURES];
  try {
    PROVIDER_COMPAT.length = 0;
    PROVIDER_COMPAT.push(...(rows as typeof PROVIDER_COMPAT));
    COMPAT_FEATURES.length = 0;
    COMPAT_FEATURES.push(...(features as typeof COMPAT_FEATURES));
    fn();
  } finally {
    PROVIDER_COMPAT.length = 0;
    PROVIDER_COMPAT.push(...origRows);
    COMPAT_FEATURES.length = 0;
    COMPAT_FEATURES.push(...origFeatures);
  }
}

const goodRow = () => structuredClone(PROVIDER_COMPAT[0]);

describe("provider-compat entry bounds", () => {
  test("valid matrix byte-unchanged", () => {
    expect(formatCompatMatrix().length).toBe(2357);
    expect(sha16(formatCompatMatrix())).toBe("76a159bde8baf657");
    expect(compatMatrixMarkdown().length).toBe(2406);
    expect(sha16(compatMatrixMarkdown())).toBe("6efb416898012b44");
  });

  test("junk rows skipped, valid adapters never masked", () => {
    const junk: unknown[] = [null, undefined, 42, "x", [], { adapter: 7 }, { adapter: "" },
      { get adapter() { throw new Error("boom"); } }];
    withCompat([...junk, goodRow()], [...COMPAT_FEATURES], () => {
      const out = formatCompatMatrix();
      expect(out).toContain("ollama-native");
      expect(compatMatrixMarkdown()).toContain("ollama-native");
    });
  });

  test("unknown/missing support reads UNSUPPORTED, never undefined or claimed", () => {
    const row = goodRow() as unknown as Record<string, unknown>;
    row.features = {
      streaming: { support: "yes-please", evidence: "trust me" },
      "tool-calls": null,
      cancellation: { get support() { throw new Error("boom"); }, evidence: "x" },
      // structured-output / usage-reporting missing entirely
    };
    withCompat([row], [...COMPAT_FEATURES], () => {
      const out = formatCompatMatrix();
      expect(out).not.toContain("undefined");
      expect(out).not.toContain(": supported");
      expect(out).not.toContain(": partial");
      expect(out.match(/UNSUPPORTED/g)?.length).toBe(5);
      expect(compatMatrixMarkdown()).not.toContain("undefined");
    });
  });

  test("escapes/newlines stripped, evidence and labels capped", () => {
    const row = goodRow() as unknown as Record<string, unknown>;
    row.adapter = "evil\u001b[31m\ninjected" + "a".repeat(500);
    row.providers = [42, { toString: () => "ESC\u001b[2J" }, "ok\u001b[31m provider"];
    const features = row.features as Record<string, { support: string; evidence: string }>;
    features.streaming = { support: "supported", evidence: "x".repeat(50_000) + "\u001b[31m" };
    withCompat([row], [...COMPAT_FEATURES], () => {
      for (const out of [formatCompatMatrix(), compatMatrixMarkdown()]) {
        expect(out).not.toContain("\u001b");
        expect(out).not.toContain("injected\n");
        expect(out.length).toBeLessThan(COMPAT_EVIDENCE_MAX_CHARS + 2000);
      }
      // ESC stripped; printable residue "[31m" stays, inert.
      expect(formatCompatMatrix()).toContain("ok[31m provider");
    });
    expect(COMPAT_LABEL_MAX_CHARS).toBe(128);
  });

  test("markdown pipes escaped, no table breakout", () => {
    const row = goodRow() as unknown as Record<string, unknown>;
    row.adapter = "a|b";
    row.providers = ["p|q"];
    withCompat([row], [...COMPAT_FEATURES], () => {
      const md = compatMatrixMarkdown();
      expect(md).toContain("a\\|b");
      expect(md).toContain("p\\|q");
    });
  });

  test("feature junk deduped/filtered; empty list falls back canonical", () => {
    withCompat([goodRow()], ["streaming", "streaming", "\u001b[31mfake", 42, null], () => {
      const out = formatCompatMatrix();
      expect(out.match(/streaming:/g)?.length).toBe(1);
      expect(out).not.toContain("\u001b");
      expect(out).not.toContain("tool-calls:");
    });
    withCompat([goodRow()], [], () => {
      expect(formatCompatMatrix()).toContain("usage-reporting:");
    });
  });

  test("row flood capped", () => {
    const rows = Array.from({ length: 500 }, (_, i) => {
      const r = goodRow() as unknown as Record<string, unknown>;
      r.adapter = `adapter-${i}`;
      return r;
    });
    withCompat(rows, [...COMPAT_FEATURES], () => {
      const out = formatCompatMatrix();
      expect(out.match(/^ {2}adapter-/gm)?.length).toBe(COMPAT_ROWS_MAX);
    });
  });

  test("non-array providers/features tolerated", () => {
    const row = goodRow() as unknown as Record<string, unknown>;
    row.providers = "Ollama";
    row.features = null;
    withCompat([row], [...COMPAT_FEATURES], () => {
      const out = formatCompatMatrix();
      expect(out).toContain("ollama-native — ");
      expect(out.match(/UNSUPPORTED/g)?.length).toBe(5);
    });
  });
});
