// W1-m config theme/statusline/keybinds hostile re-read bounds
// (loop 0946Z): probe pre-fix showed startFullscreen re-read
// config.theme/statusline/keybinds + prefs.theme/scrollSpeed raw
// per render/key — 100k theme in labels, ESC bytes in the
// statusline template, non-string keybind action raw-throwing on
// startsWith (both paths), 100k keybind action submitted whole,
// scrollSpeed Infinity/NaN. Now both paths resolve through one
// guarded one-read snapshot (resolveTuiDisplay). Synthetic
// fixtures only, recorded lane.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveTuiDisplay } from "../src/tui/legacy.ts";

const huge = "x".repeat(100_000);

describe("resolveTuiDisplay hostile bounds", () => {
  test("sane shapes unchanged", () => {
    expect(resolveTuiDisplay(
      { theme: "neon", statusline: "{cwd} {model}", keybinds: { "ctrl+k": "/help", "ctrl+j": "palette" } },
      { theme: "stone", scrollSpeed: 5, mouse: false, notify: false },
    )).toEqual({
      savedTheme: "stone", configTheme: "neon", statusline: "{cwd} {model}",
      keybinds: { "ctrl+k": "/help", "ctrl+j": "palette" },
      scrollSpeed: 5, mouse: false, notify: false,
    });
    expect(resolveTuiDisplay({}, {})).toEqual({
      savedTheme: undefined, configTheme: undefined, statusline: undefined,
      keybinds: {}, scrollSpeed: 3, mouse: true, notify: true,
    });
  });

  test("junk/huge/control themes drop, junk prefs theme does not block config", () => {
    const r = resolveTuiDisplay({ theme: "neon" }, { theme: huge });
    expect(r.savedTheme).toBeUndefined();
    expect(r.configTheme).toBe("neon");
    expect(resolveTuiDisplay({ theme: "evil\u001b[31m" }, { theme: { toString() { throw new Error("boom"); } } }).configTheme).toBeUndefined();
    expect(resolveTuiDisplay({ theme: "a".repeat(64) }, {}).configTheme).toBe("a".repeat(64));
    expect(resolveTuiDisplay({ theme: "a".repeat(65) }, {}).configTheme).toBeUndefined();
    expect(resolveTuiDisplay({}, { theme: " padded " }).savedTheme).toBeUndefined();
  });

  test("statusline capped/control-free; oversize drops to default line", () => {
    expect(resolveTuiDisplay({ statusline: "a".repeat(4096) }, {}).statusline).toBe("a".repeat(4096));
    expect(resolveTuiDisplay({ statusline: huge }, {}).statusline).toBeUndefined();
    expect(resolveTuiDisplay({ statusline: "{cwd}\u001b[31m" }, {}).statusline).toBeUndefined();
    expect(resolveTuiDisplay({ statusline: 42 }, {}).statusline).toBeUndefined();
    expect(resolveTuiDisplay({ statusline: "" }, {}).statusline).toBeUndefined();
  });

  test("keybinds: junk actions/keys refused, sane kept, caps held", () => {
    const r = resolveTuiDisplay({ keybinds: {
      "ctrl+k": "/help", "ctrl+a": 42, "ctrl+b": huge, "ctrl+c": "/x\n/evil",
      "ctrl+d": { toString() { throw new Error("boom"); } }, "__proto__": "/pollute",
      constructor: "/pollute", "ctrl+": "/x", "CTRL+K": "/x", "ctrl+space": "/palette",
    } }, {});
    expect(r.keybinds).toEqual({ "ctrl+k": "/help", "ctrl+space": "/palette" });
    expect(({} as Record<string, unknown>).pollute).toBeUndefined();
    const many: Record<string, string> = {};
    for (let i = 0; i < 200; i++) many[`ctrl+k${i}`] = "/help";
    expect(Object.keys(resolveTuiDisplay({ keybinds: many }, {}).keybinds).length).toBe(64);
    expect(resolveTuiDisplay({ keybinds: ["/help"] }, {}).keybinds).toEqual({});
    expect(resolveTuiDisplay({ keybinds: "junk" }, {}).keybinds).toEqual({});
  });

  test("scrollSpeed finite-clamped; mouse/notify only explicit false disables", () => {
    expect(resolveTuiDisplay({}, { scrollSpeed: Infinity }).scrollSpeed).toBe(3);
    expect(resolveTuiDisplay({}, { scrollSpeed: NaN }).scrollSpeed).toBe(3);
    expect(resolveTuiDisplay({}, { scrollSpeed: "fast" }).scrollSpeed).toBe(3);
    expect(resolveTuiDisplay({}, { scrollSpeed: 1e9 }).scrollSpeed).toBe(20);
    expect(resolveTuiDisplay({}, { scrollSpeed: 0 }).scrollSpeed).toBe(1);
    expect(resolveTuiDisplay({}, { scrollSpeed: 2.5 }).scrollSpeed).toBe(2.5);
    expect(resolveTuiDisplay({}, { mouse: "no", notify: 0 }).mouse).toBe(true);
    expect(resolveTuiDisplay({}, { mouse: "no", notify: 0 }).notify).toBe(true);
  });

  test("hostile getters/Proxy and junk shapes never raw-throw", () => {
    const evil: Record<string, unknown> = {};
    for (const k of ["theme", "statusline", "keybinds"]) {
      Object.defineProperty(evil, k, { get() { throw new Error("boom"); } });
    }
    const evilPrefs: Record<string, unknown> = {};
    for (const k of ["theme", "scrollSpeed", "mouse", "notify"]) {
      Object.defineProperty(evilPrefs, k, { get() { throw new Error("boom"); } });
    }
    expect(resolveTuiDisplay(evil, evilPrefs)).toEqual({
      savedTheme: undefined, configTheme: undefined, statusline: undefined,
      keybinds: {}, scrollSpeed: 3, mouse: true, notify: true,
    });
    expect(resolveTuiDisplay(null, null).scrollSpeed).toBe(3);
    expect(resolveTuiDisplay("junk", 42).keybinds).toEqual({});
    const binds: Record<string, unknown> = {};
    Object.defineProperty(binds, "ctrl+k", { get() { throw new Error("boom"); } });
    binds["ctrl+j"] = "/help";
    expect(resolveTuiDisplay({ keybinds: binds }, {}).keybinds).toEqual({ "ctrl+j": "/help" });
    const proxy = new Proxy({}, { ownKeys() { throw new Error("boom"); }, get() { throw new Error("boom"); } });
    expect(resolveTuiDisplay({ keybinds: proxy }, {}).keybinds).toEqual({});
  });

  test("each field read exactly once; snapshot immune to caller mutation", () => {
    let reads = 0;
    const cfg: Record<string, unknown> = {};
    Object.defineProperty(cfg, "theme", { enumerable: true, get() { reads++; return reads === 1 ? "neon" : huge; } });
    const binds: Record<string, string> = { "ctrl+k": "/help" };
    cfg.keybinds = binds;
    const r = resolveTuiDisplay(cfg, {});
    expect(r.configTheme).toBe("neon");
    expect(reads).toBe(1);
    binds["ctrl+k"] = huge;
    expect(r.keybinds["ctrl+k"]).toBe("/help");
    let prefReads = 0;
    const prefs: Record<string, unknown> = {};
    Object.defineProperty(prefs, "scrollSpeed", { get() { prefReads++; return prefReads === 1 ? 7 : Infinity; } });
    expect(resolveTuiDisplay({}, prefs).scrollSpeed).toBe(7);
    expect(prefReads).toBe(1);
  });

  test("both TUI paths consume the bounded snapshot, no raw re-reads", () => {
    const app = readFileSync(join(import.meta.dir, "..", "src", "tui", "app.ts"), "utf8");
    const legacy = readFileSync(join(import.meta.dir, "..", "src", "tui", "legacy.ts"), "utf8");
    expect(app).toContain("resolveTuiDisplay(config, prefs)");
    expect(app).not.toContain("template: config.statusline");
    expect(app).not.toContain("config.keybinds[");
    expect(app).not.toContain("prefs.scrollSpeed");
    expect(legacy).toContain("resolveTuiDisplay(config, {}).keybinds");
    expect(legacy).not.toContain("renderSplash(config.theme)");
  });
});
