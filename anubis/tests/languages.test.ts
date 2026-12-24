import { describe, expect, test } from "bun:test";
import { getLanguagePack, listLanguagePacks, translate } from "../src/languages.ts";

describe("languages", () => {
  test("lists all language packs", () => {
    const packs = listLanguagePacks();
    expect(packs.length).toBeGreaterThan(20);
  });
  test("default english pack", () => {
    const pack = getLanguagePack("en");
    expect(pack.code).toBe("en");
    expect(pack.messages.welcome).toBe("Anubis — Mixture-of-Agents terminal agent");
  });
  test("translates keys", () => {
    expect(translate("pt", "welcome")).toBe("Anubis — Agente terminal de Mistura de Agentes");
    expect(translate("nonexistent", "welcome")).toBe("Anubis — Mixture-of-Agents terminal agent");
  });
});

describe("languages entry bounds (W1-m)", () => {
  test("junk codes degrade to English, never throw", () => {
    for (const junk of [null, undefined, 42, {}, [], "constructor", "__proto__", "toString", "x".repeat(5000)]) {
      expect(getLanguagePack(junk as never).code).toBe("en");
    }
    expect(translate(null as never, "welcome")).toContain("Mixture-of-Agents");
  });
  test("region/whitespace/case normalise to primary subtag", () => {
    expect(getLanguagePack("pt-BR").code).toBe("pt");
    expect(getLanguagePack(" PT ").code).toBe("pt");
    expect(getLanguagePack("en_US").code).toBe("en");
  });
  test("packs frozen; junk translate keys yield empty string, not inherited junk", () => {
    const pack = getLanguagePack("en");
    expect(Object.isFrozen(pack)).toBe(true);
    expect(Object.isFrozen(pack.messages)).toBe(true);
    expect(listLanguagePacks().every((p) => Object.isFrozen(p))).toBe(true);
    expect(translate("en", "constructor" as never)).toBe("");
    expect(translate("pt", "welcome")).toContain("Mistura de Agentes");
  });
});
