// W1-m (2026-12-23): workflows/pack-inventory.ts entry bounds.
// Pre-fix proven live: null def/pack raw TypeError, junk items/null
// item raw TypeError, junk kind silently became a read step, missing
// pattern expanded, regex-hostile id crashed recorded handler with
// SyntaxError, 5 MB label expanded, junk budget/handlers silently
// accepted, throwing pack getter leaked its value. Fix (PROVISIONAL
// caps): named WorkflowConfigError refusals, sanitized item copies,
// bounded handler prompts. Normal packs identical (pinned below +
// pack-inventory-workflow.test.ts).

import { describe, expect, test } from "bun:test";
import { expandPackInventory, PACK_INVENTORY_ITEMS_MAX } from "../src/workflows/pack-inventory.ts";
import { findPack } from "../src/packs/pack.ts";

const def: any = { name: "inv", description: "d", budgetTokens: 1_000_000, packInventory: true, steps: [] };
const item = (over: any = {}) => ({ id: "a", label: "A", group: "g", kind: "glob", pattern: "*.ts", countLabel: "files", ...over });
const pack = (items: any, over: any = {}): any => ({ name: "p", inventory: { items }, ...over });

describe("pack-inventory entry bounds", () => {
  test("junk def/pack refuse by name, getter value never leaks", () => {
    for (const d of [null, undefined, [], "x", 42])
      expect(() => expandPackInventory(d, pack([item()]))).toThrow("definition must be an object");
    for (const p of [null, undefined, [], "x"])
      expect(() => expandPackInventory(def, p)).toThrow("pack must be a loaded project pack");
    const getter = Object.defineProperty({ name: "p" }, "inventory", {
      get() { throw new Error("boom-secret"); },
    });
    expect(() => expandPackInventory(def, getter as any)).toThrow("could not be read");
    expect(() => expandPackInventory(def, getter as any)).not.toThrow("boom-secret");
    expect(() => expandPackInventory({ ...def, budgetTokens: "lots" }, pack([item()])))
      .toThrow("budgetTokens must be a positive integer");
    expect(() => expandPackInventory({ ...def, recordedHandlers: "x" }, pack([item()])))
      .toThrow("recordedHandlers must be an object");
    expect(() => expandPackInventory({ ...def, recordedHandlers: { report: "x" } }, pack([item()])))
      .toThrow("values must be functions");
  });

  test("junk inventory/items refuse by name", () => {
    expect(() => expandPackInventory(def, pack("abc"))).toThrow("items must be an array");
    expect(() => expandPackInventory(def, pack([null]))).toThrow("items[0] must be an object");
    expect(() => expandPackInventory(def, pack([item({ kind: "banana" })]))).toThrow("kind must be");
    expect(() => expandPackInventory(def, pack([item({ pattern: undefined })]))).toThrow("pattern must be");
    expect(() => expandPackInventory(def, pack([item({ pattern: "../*.ts" })]))).toThrow("'..' segment");
    expect(() => expandPackInventory(def, pack([item({ id: "a(b" })]))).toThrow("id must match");
    expect(() => expandPackInventory(def, pack([item({ group: "__proto__" })]))).toThrow("group must match");
    expect(() => expandPackInventory(def, pack([item(), item()]))).toThrow("duplicate id");
    expect(() => expandPackInventory(def, pack([item({ label: "x".repeat(5000) })]))).toThrow("label must be");
    const many = Array.from({ length: PACK_INVENTORY_ITEMS_MAX + 1 }, (_, i) => item({ id: `i${i}` }));
    expect(() => expandPackInventory(def, pack(many))).toThrow("item cap");
    expect(() => expandPackInventory(def, pack([item({ kind: "tool", tool: "c", args: "abc" })])))
      .toThrow("args must be");
    expect(() => expandPackInventory(def, pack([item({ kind: "read", file: "f", maxLines: -5 })])))
      .toThrow("maxLines must be");
    // preserved refusals
    expect(() => expandPackInventory(def, pack([item()], { template: true }))).toThrow("template");
    expect(() => expandPackInventory(def, { name: "p" } as any)).toThrow("no inventory spec");
  });

  test("normal expansion identical; handlers bound junk prompts", () => {
    const expanded = expandPackInventory(def, pack([
      item(),
      item({ id: "b", label: "B", kind: "read", file: "README.md", maxLines: 10 }),
    ]));
    expect(expanded.requiresPack).toBe("p");
    expect(expanded.packInventory).toBeUndefined();
    expect(expanded.steps.map((s) => s.id)).toEqual(
      ["inv-a", "inv-b", "scouts", "cross-check", "cross-check-gate", "report"]);
    const scout = expanded.recordedHandlers!["scout-g"]!;
    expect(scout("ARTIFACTS a:\nx.ts\ny.ts\n")).toContain("ITEM a: A: 2 files");
    expect(scout(null as any)).toContain("ITEM a: A: 0 files");
    expect(expanded.recordedHandlers!["cross-check"]!(undefined as any)).toContain("FAIL");
    expect(expanded.recordedHandlers!.report!(42 as any)).toContain("Test surface for pack p:");
    // real pack still expands to the known zaryville shape
    const real = expandPackInventory(
      { ...def, name: "pack-inventory", budgetTokens: 200_000 }, findPack("zaryville"));
    expect(real.steps.map((s) => s.id)).toContain("inv-gd-suites");
  });
});
