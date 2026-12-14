// tests/board-workflow-plain-structured-default.test.ts — P9 queue
// (2026-12-14): JSON workflow-input defaults displayed raw "[]" /
// raw JSON in Starter fields. Starter now reads structured defaults
// in plain words; an untouched field submits the raw default exactly
// as before, Advanced keeps raw JSON, and an edited structured
// value is checked before preview so plain-words text can never be
// silently submitted as the value. Adjacent audit: the raw default
// was capped at 500 chars, truncating matrix-refresh's 833-char
// candidates default into invalid JSON on untouched submit.

import { describe, expect, test } from "bun:test";
import {
  INPUT_VALUE_MAX,
  shapeWorkflowPreview,
  summarizeWorkflow,
} from "../src/server/board-workflow.ts";
import {
  PLAIN_STRUCTURED_DEFAULT_CAP,
  plainStructuredDefault,
} from "../src/server/plain-words.ts";
import { AgentTreeStore, buildBoardState, renderBoard } from "../src/server/web.ts";
import { resolveInputs } from "../src/workflows/load.ts";
import type { WorkflowDef } from "../src/workflows/types.ts";
import matrixRefresh from "../../workflows/matrix-refresh.ts";
import metaWatch from "../../workflows/meta-watch.ts";
import reviewChange from "../../workflows/review-change.ts";

function defWith(inputs: WorkflowDef["inputs"]): WorkflowDef {
  return {
    name: "probe",
    description: "Probe workflow for structured defaults",
    inputs,
    budgetTokens: 1_000,
    steps: [{ kind: "gate", id: "g", title: "Check", check: { kind: "command", argv: ["true"] }, budgetTokens: 0 }],
  } as WorkflowDef;
}
const inputOf = (def: WorkflowDef, name: string) =>
  summarizeWorkflow({ def, file: "/w/x.ts" }).inputs.find((i) => i.name === name)!;

describe("bundled structured defaults: starter plain, advanced raw", () => {
  test("meta-watch empty lists read as plain words, raw [] kept", () => {
    for (const name of ["snapshot", "sources", "previous"]) {
      const input = inputOf(metaWatch, name);
      expect(input.plainDefaultValue).toBe("Empty list — nothing in it yet");
      expect(input.defaultValue).toBe("[]");
      expect(input.defaultTooLarge).toBeUndefined();
    }
  });

  test("review-change test files list is counted and named plainly", () => {
    const input = inputOf(reviewChange, "testFiles");
    expect(input.plainDefaultValue).toBe("List with 1 item: hooks.test.ts in tests");
    expect(input.defaultValue).toBe('["tests/hooks.test.ts"]');
  });

  test("matrix-refresh candidates: plain count, raw JSON whole (not truncated)", () => {
    const input = inputOf(matrixRefresh, "candidates");
    expect(input.plainDefaultValue).toContain("List with 3 items: a set of details");
    expect(input.plainDefaultValue).not.toContain("{");
    expect(input.plainDefaultValue).not.toContain("claude-opus");
    // The 833-char default used to be capped at 500 into invalid
    // JSON; untouched submit must parse back to the exact default.
    expect(input.defaultValue!.length).toBeGreaterThan(500);
    expect(JSON.parse(input.defaultValue!)).toEqual(
      matrixRefresh.inputs!.candidates!.default as unknown,
    );
  });

  test("adjacent kinds unchanged: number plain, string path-plain", () => {
    expect(inputOf(metaWatch, "fetchTimeoutMs").plainDefaultValue).toBe("15000");
    expect(inputOf(metaWatch, "fetchTimeoutMs").defaultValue).toBe("15000");
    const file = inputOf(metaWatch, "snapshotFile");
    expect(file.defaultValue).toBe(".ra/meta-watch/snapshot.json");
    expect(file.plainDefaultValue).not.toContain(".ra/");
  });
});

describe("plainStructuredDefault hostile matrix", () => {
  test("empty vs non-empty, primitives inside", () => {
    expect(plainStructuredDefault([]).text).toBe("Empty list — nothing in it yet");
    expect(plainStructuredDefault({}).text).toBe("Empty set of details — nothing in it yet");
    expect(plainStructuredDefault(null).text).toBe("Nothing set");
    expect(plainStructuredDefault(true).text).toBe("Yes");
    expect(plainStructuredDefault(false).text).toBe("No");
    expect(plainStructuredDefault(42).text).toBe("42");
    expect(plainStructuredDefault([1, true, null, "x"]).text)
      .toBe("List with 4 items: 1, yes, nothing set, and 1 more");
    expect(plainStructuredDefault({ retries: 3, verbose: true }).text)
      .toBe("Set of details with 2 entries: Retries: 3, Verbose: yes");
  });

  test("huge and deeply nested structures are counted, capped, never dumped", () => {
    const huge = Array.from({ length: 10_000 }, (_, i) => ({ id: i, secret: "x".repeat(50) }));
    const plain = plainStructuredDefault(huge);
    expect(plain.text).toContain("List with 10000 items");
    expect(plain.text).toContain("and 9997 more");
    expect(plain.text.length).toBeLessThanOrEqual(PLAIN_STRUCTURED_DEFAULT_CAP);
    let deep: unknown = ["leaf"];
    for (let i = 0; i < 50; i++) deep = [deep];
    const deepPlain = plainStructuredDefault(deep);
    expect(deepPlain.text.length).toBeLessThanOrEqual(PLAIN_STRUCTURED_DEFAULT_CAP);
    expect(deepPlain.text).not.toContain("[");
  });

  test("secret/path/URL strings inside never leak; private flag set", () => {
    const plain = plainStructuredDefault([
      "/home/someone/bakery/.env",
      "sk-abcdefghijklmnopqrstuvwx",
      "https://files.example.com/x?sig=SECRETTOKEN",
      "C:\\Users\\someone\\id_rsa",
    ]);
    for (const leak of ["someone", ".env", "sk-", "sig=", "SECRETTOKEN", "id_rsa", "C:"]) {
      expect(plain.text).not.toContain(leak);
    }
    expect(plain.privateFile).toBe(true);
    const keyed = plainStructuredDefault({ apiKey: "hunter2hunter2", retries: 2 });
    expect(keyed.text).not.toContain("hunter2");
    expect(keyed.text).not.toContain("apiKey");
    expect(keyed.privateFile).toBe(true);
  });

  test("control chars and emoji stripped; long strings capped", () => {
    const plain = plainStructuredDefault(["a\u0000b\u001fc 🚀", "y".repeat(500)]);
    expect(plain.text).not.toContain("\u0000");
    expect(plain.text).not.toContain("🚀");
    expect(plain.text.length).toBeLessThanOrEqual(PLAIN_STRUCTURED_DEFAULT_CAP);
  });

  test("no raw JSON syntax in any plain display", () => {
    for (const v of [[], [1, 2], { a: 1 }, [{ id: "x" }], ["a", "b"]]) {
      expect(plainStructuredDefault(v).text).not.toMatch(/[\[\]{}"]/);
    }
  });
});

describe("submit payload honesty", () => {
  test("untouched structured field submits raw exactly; resolves to the default", () => {
    const def = defWith({ rows: { type: "json", default: [{ id: "a", n: 1 }] } });
    const input = inputOf(def, "rows");
    expect(input.defaultValue).toBe('[{"id":"a","n":1}]');
    // Client submits dataset.rawValue untouched; server resolves it.
    expect(resolveInputs(def, { rows: input.defaultValue! })).toEqual({
      rows: [{ id: "a", n: 1 }],
    });
    // The plain display itself is NOT a valid structured value —
    // which is why the client must never submit it (wiring pin below).
    expect(() => resolveInputs(def, { rows: input.plainDefaultValue! })).toThrow();
  });

  test("oversized default: no raw sent, plain shown, omission applies saved default", () => {
    const big = Array.from({ length: 500 }, (_, i) => `item-${i}-${"x".repeat(20)}`);
    expect(JSON.stringify(big).length).toBeGreaterThan(INPUT_VALUE_MAX);
    const def = defWith({ rows: { type: "json", default: big } });
    const input = inputOf(def, "rows");
    expect(input.defaultValue).toBeUndefined();
    expect(input.defaultTooLarge).toBe(true);
    expect(input.plainDefaultValue).toContain("List with 500 items");
    // Untouched field submits nothing; the saved default applies exact.
    expect(resolveInputs(def, {})).toEqual({ rows: big });
  });

  test("preview plain inputs: plain name + structured value, raw kept", () => {
    const def = defWith({
      fetchTimeoutMs: { type: "number", default: 15_000 },
      rows: { type: "json", default: [] },
      verbose: { type: "boolean", default: true },
    });
    const p = shapeWorkflowPreview(def, "/w/x.ts",
      { fetchTimeoutMs: 15_000, rows: [], verbose: true }, "recorded");
    expect(p.plainInputs).toEqual([
      { name: "Fetch timeout (milliseconds)", value: "15000" },
      { name: "Rows", value: "Empty list — nothing in it yet" },
      { name: "Verbose", value: "Yes" },
    ]);
    expect(p.inputs.map((i) => i.name)).toEqual(["fetchTimeoutMs", "rows", "verbose"]);
    expect(p.inputs[1]!.value).toBe("[]");
  });
});

describe("client wiring pins", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
  const slice = html.slice(html.indexOf("function wfRenderList"), html.indexOf("function wfRenderRun"));

  test("starter structured field: plain display, raw dataset, honest hint", () => {
    expect(slice).toContain("input.type === 'json' && input.plainDefaultValue != null");
    expect(slice).toContain("field.dataset.structured = '1'");
    expect(slice).toContain("Shown in plain words. Leave it as it is to use the saved value exactly; switch to Advanced mode to change it precisely.");
    expect(slice).toContain("input.defaultPrivateFile");
    expect(slice).toContain("input.defaultTooLarge");
  });

  test("untouched submits raw or omits; edited structured is validated, never corrupted", () => {
    expect(slice).toContain("field.value === field.dataset.plainValue");
    expect(slice).toContain("if (field.dataset.rawValue) inputs[name] = field.dataset.rawValue;");
    expect(slice).toContain("JSON.parse(field.value)");
    expect(slice).toContain("nothing was previewed");
    // Advanced keeps the raw JSON field (detail branch untouched).
    expect(slice).toContain("else field.value = input.defaultValue;");
  });
});
