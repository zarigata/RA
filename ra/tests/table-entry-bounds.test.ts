// tests/table-entry-bounds.test.ts — W1-m table.ts direct entry
// bounds. Pre-fix probe at 003b310: junk headers/rows/row entries
// raw-threw, a foreign cell/header ran its toString, throwing
// getters and proxy traps escaped formatTable.
import { describe, expect, test } from "bun:test";
import { formatTable } from "../src/table.ts";

const asHeaders = (v: unknown) => v as string[];
const asRows = (v: unknown) => v as string[][];

describe("table entry bounds", () => {
  test("normal table byte-identical (pin), primitive coercion kept", () => {
    expect(formatTable(["ID", "MSGS"], [["a", "1"], ["longer-id", "22"]]))
      .toBe("ID         MSGS\na          1\nlonger-id  22");
    expect(formatTable(["A", "B"], asRows([[42, true]]))).toBe("A   B\n42  true");
    expect(formatTable([], [])).toBe("");
  });

  test("junk containers and row entries render empty, never throw", () => {
    expect(formatTable(asHeaders(null), [])).toBe("");
    expect(formatTable(asHeaders("AB"), asRows("junk"))).toBe("");
    expect(formatTable(["A"], asRows(null))).toBe("A");
    expect(formatTable(["A"], asRows([null, "junk", 7]))).toBe("A\n\n\n");
    expect(formatTable(["A"], asRows([[null, undefined]]))).toBe("A\n");
  });

  test("foreign cells/headers never run toString/valueOf", () => {
    let ran = 0;
    const evil = { toString() { ran++; return "EVIL"; }, valueOf() { ran++; return "EVIL"; } };
    const out = formatTable(asHeaders([evil, "B"]), asRows([[evil, Symbol("s")], [() => "x", "ok"]]));
    expect(ran).toBe(0);
    expect(out).not.toContain("EVIL");
    expect(out).toContain("ok");
  });

  test("throwing getters, proxy traps and revoked proxies are isolated per element", () => {
    const headers = ["A", "B"];
    Object.defineProperty(headers, "1", { get() { throw new Error("boom"); } });
    const row = ["x", "y"];
    Object.defineProperty(row, "0", { get() { throw new Error("boom"); } });
    expect(formatTable(headers, [row])).toBe("A\n   y");
    const trap = () => new Proxy([], { get() { throw new Error("trap"); } });
    expect(formatTable(asHeaders(trap()), [])).toBe("");
    expect(formatTable(["A"], asRows(trap()))).toBe("A");
    expect(formatTable(["A"], asRows([trap()]))).toBe("A\n");
    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    expect(formatTable(asHeaders(revoked.proxy), asRows([revoked.proxy]))).toBe("\n");
    // One hostile row does not eat its neighbours.
    expect(formatTable(["A"], asRows([["one"], trap(), ["two"]]))).toBe("A\none\n\ntwo");
  });
});
