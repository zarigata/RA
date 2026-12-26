// W1-m fullscreen session/config enum hostile re-read bounds
// (loop 0916Z): probe pre-fix showed startFullscreen consumed
// session/config effort/permissionMode/editReview/model raw —
// a junk config (100k effort/mode/model, object edit_review with
// throwing toString) flowed into the status line, /mode echo
// (raw-throw), broker, run opts, and persistSessionPrefs wrote
// the junk back into the session store forever; a hostile config
// getter raw-threw. The legacy path already bounded the same
// fields (loop 0446Z). Now both paths resolve through one
// guarded one-read snapshot (resolveTuiPrefs): enum-validated,
// model capped/control-free, hostile values never stringified,
// sane precedence opts > session > config > default unchanged.
// Synthetic fixtures only, recorded lane.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveTuiPrefs } from "../src/tui/legacy.ts";

const huge = "x".repeat(100_000);

describe("resolveTuiPrefs hostile bounds", () => {
  test("sane precedence opts > session > config > default unchanged", () => {
    expect(resolveTuiPrefs(
      { effort: "high", permissionMode: "plan", editReview: "review", model: "a/b" },
      { effort: "low", permissionMode: "auto", editReview: "auto", modelOverride: "c/d" },
      { effort: "standard", permission: { mode: "read-only" }, edit_review: "auto", model: "e/f" },
    )).toEqual({ effort: "high", permissionMode: "plan", editReview: "review", model: "a/b" });
    expect(resolveTuiPrefs({}, { effort: "low", modelOverride: "c/d" },
      { effort: "high", permission: { mode: "auto" }, edit_review: "review", model: "e/f" }))
      .toEqual({ effort: "low", permissionMode: "auto", editReview: "review", model: "c/d" });
    expect(resolveTuiPrefs({}, {}, {})).toEqual(
      { effort: "standard", permissionMode: "ask", editReview: "auto", model: undefined });
  });

  test("junk/huge config enums and model drop to defaults, never echo", () => {
    const r = resolveTuiPrefs({}, {}, {
      effort: huge, permission: { mode: `yolo${huge}` },
      edit_review: { toString() { throw new Error("boom"); } }, model: huge,
    });
    expect(r).toEqual({ effort: "standard", permissionMode: "ask", editReview: "auto", model: undefined });
  });

  test("junk session enums/modelOverride fall through to config", () => {
    const r = resolveTuiPrefs({}, {
      effort: "turbo", permissionMode: huge, editReview: "never",
      modelOverride: `${"m".repeat(100_000)}evil`,
    }, { effort: "high", permission: { mode: "auto" }, edit_review: "review", model: "ok/model" });
    expect(r).toEqual({ effort: "high", permissionMode: "auto", editReview: "review", model: "ok/model" });
  });

  test("hostile getters/Proxy and junk shapes never raw-throw", () => {
    const evil: Record<string, unknown> = {};
    for (const k of ["effort", "permissionMode", "editReview", "modelOverride"]) {
      Object.defineProperty(evil, k, { get() { throw new Error("boom"); } });
    }
    const evilCfg: Record<string, unknown> = {};
    for (const k of ["effort", "permission", "edit_review", "model"]) {
      Object.defineProperty(evilCfg, k, { get() { throw new Error("boom"); } });
    }
    expect(resolveTuiPrefs({}, evil, evilCfg)).toEqual(
      { effort: "standard", permissionMode: "ask", editReview: "auto", model: undefined });
    expect(resolveTuiPrefs(null, null, null).effort).toBe("standard");
    expect(resolveTuiPrefs("junk", 42, []).permissionMode).toBe("ask");
    // permission as junk non-object / hostile mode getter
    expect(resolveTuiPrefs({}, {}, { permission: "auto" }).permissionMode).toBe("ask");
    const perm: Record<string, unknown> = {};
    Object.defineProperty(perm, "mode", { get() { throw new Error("boom"); } });
    expect(resolveTuiPrefs({}, {}, { permission: perm }).permissionMode).toBe("ask");
  });

  test("each field read exactly once (caller mutation cannot re-read)", () => {
    let reads = 0;
    const cfg: Record<string, unknown> = {};
    Object.defineProperty(cfg, "effort", { get() { reads++; return reads === 1 ? "high" : huge; } });
    expect(resolveTuiPrefs({}, {}, cfg).effort).toBe("high");
    expect(reads).toBe(1);
  });

  test("model cap/control/whitespace rules mirror launch model", () => {
    expect(resolveTuiPrefs({}, {}, { model: "a".repeat(256) }).model).toBe("a".repeat(256));
    expect(resolveTuiPrefs({}, {}, { model: "a".repeat(257) }).model).toBeUndefined();
    expect(resolveTuiPrefs({}, {}, { model: "has space" }).model).toBeUndefined();
    expect(resolveTuiPrefs({}, { modelOverride: "" }, { model: "ok" }).model).toBe("ok");
  });

  test("fullscreen path resolves through the bounded snapshot", () => {
    const app = readFileSync(join(import.meta.dir, "..", "src", "tui", "app.ts"), "utf8");
    expect(app).toContain("resolveTuiPrefs(opts, session, config)");
    expect(app).not.toContain("config.permission?.mode ??");
    expect(app).not.toContain("session.modelOverride = config.model");
  });
});
