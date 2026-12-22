import { describe, expect, test } from "bun:test";
import { renderMarkdown, renderTable, wrap, truncateVisible, visibleWidth } from "../src/tui/markdown.ts";
import {
  buildHeader, buildStatusLine, buildHookStrip, buildInputLabel,
  workspaceLabel, shortModel, spinnerFrame, contextPctFromLive, UNICODE_GLYPHS,
} from "../src/tui/chrome.ts";
import { renderSplashFrame } from "../src/tui/splash.ts";
import { renderImageBlock } from "../src/tui/images.ts";

// W1-m residual (2026-12-22): ra/src/tui renders echoed model/config/
// store fields unwrapped or uncapped. Proven pre-fix on 89bdea8
// (10K-char fields): md list 100 items 1,001,399 chars at width 100,
// quote 1,001,099, code block at width 1e6 = 2,000,029, negative width
// threw, table 1,000 cols 38,009 / 10,000 rows 80,039, narrow header
// 40,010, hook strip max 1e9 rendered all 1,000 firings, input label
// 20,005, workspace label 30,008, splash W x H tile loop uncapped,
// image path echoed twice (20,120) with Infinity size; hostile shapes
// threw, spinnerFrame(NaN) rendered "undefined". Offline only.

const big = "x".repeat(10_000);
const maxLine = (lines: string[]) => Math.max(0, ...lines.map((l) => visibleWidth(l)));

describe("tui markdown/chrome render bounds (W1-m)", () => {
  test("markdown lines wrap to width; width and table shapes are bounded", () => {
    for (const md of [`# ${big}`, `- ${big}`, `1. ${big}`, `> ${big}`, big]) {
      expect(maxLine(renderMarkdown(md, undefined, 100))).toBeLessThanOrEqual(100);
    }
    const list = renderMarkdown(Array(100).fill(`- ${big}`).join("\n"), undefined, 100);
    expect(maxLine(list)).toBeLessThanOrEqual(100);
    expect(renderMarkdown("```\ncode\n```", undefined, 1e6).join("\n").length).toBeLessThan(2_000);
    expect(() => renderMarkdown("```\ncode\n```", undefined, -5)).not.toThrow();
    const lang = renderMarkdown(`\`\`\`${big}\ncode\n\`\`\``).join("\n");
    expect(lang.length).toBeLessThan(500);
    expect(lang).toContain("[truncated in render: 10000 chars total]");

    const cols = renderTable(
      ["|" + Array(1000).fill("a").join("|") + "|",
       "|" + Array(1000).fill("--").join("|") + "|",
       "|" + Array(1000).fill(big).join("|") + "|"], undefined, 100)!;
    expect(cols.join("\n").length).toBeLessThan(3_000);
    expect(cols.join("\n")).toContain("[+968 more table columns omitted in render]");
    const rows = renderTable(["|a|", "|--|", ...Array(10_000).fill("|b|")], undefined, 100)!;
    expect(rows.length).toBeLessThan(210);
    expect(rows.join("\n")).toContain("more table rows omitted in render");
    expect(maxLine(wrap(big, 1e9))).toBeLessThanOrEqual(512);
    expect(truncateVisible(big, 1e9).length).toBeLessThanOrEqual(1024);
    expect(truncateVisible(big, NaN)).toBe("");
  });

  test("chrome/splash/image renders are bounded and name omission", () => {
    const header = buildHeader({
      width: 60, app: big, version: big, profile: big, status: big,
      busy: true, glyphs: UNICODE_GLYPHS,
    });
    expect(header.length).toBeLessThanOrEqual(60);
    expect(buildHeader({
      width: 1e9, app: big, version: big, profile: big, glyphs: UNICODE_GLYPHS,
    }).length).toBeLessThanOrEqual(512);
    expect(buildStatusLine({ width: 1e9, cwd: big, theme: big, glyphs: UNICODE_GLYPHS }).length)
      .toBeLessThanOrEqual(512);
    const hooks = buildHookStrip(
      Array(1000).fill({ hook: big, event: big, action: "block", reason: big }),
      { width: 80, max: 1e9 });
    expect(hooks.length).toBeLessThanOrEqual(101);
    expect(hooks[0]!.text).toContain("1000 firings");
    expect(buildInputLabel({ app: big, busy: true, status: big, spinner: big, glyphs: UNICODE_GLYPHS }).length)
      .toBeLessThan(700);
    expect(workspaceLabel({ cwd: big, branch: big, theme: big, glyphs: UNICODE_GLYPHS }).length)
      .toBeLessThan(1_700);
    expect(shortModel(big, 1e9).length).toBeLessThanOrEqual(512);
    const splash = renderSplashFrame({
      width: 1e6, height: 1e6, accent: "#ac91ff", accent2: "#caff16",
      muted: "#888888", version: big, lane: big, nextCommand: big,
    });
    expect(splash.length).toBeLessThanOrEqual(256);
    expect(maxLine(splash)).toBeLessThanOrEqual(512);
    const image = renderImageBlock(big, { width: 1e9, height: 1e9, sizeBytes: Infinity });
    expect(image.length).toBeLessThan(1_400);
    expect(image).toContain("[truncated in render: 10000 chars total]");
    expect(image).not.toContain("Infinity");
  });

  test("hostile shapes render instead of throwing; non-finite never renders", () => {
    expect(() => renderMarkdown(null as never)).not.toThrow();
    expect(renderTable(null as never, undefined, 100)).toBeNull();
    expect(renderTable([1, 2] as never, undefined, 100)).toBeNull();
    expect(() => wrap(null as never, NaN)).not.toThrow();
    expect(() => buildHeader(null as never)).not.toThrow();
    expect(() => buildStatusLine(null as never)).not.toThrow();
    expect(buildHookStrip(null as never, { width: 80 })).toEqual([]);
    expect(() => buildInputLabel(null as never)).not.toThrow();
    expect(() => workspaceLabel(null as never)).not.toThrow();
    expect(shortModel(5 as never)).toBe("?");
    expect(spinnerFrame(NaN)).not.toBe("undefined");
    expect(contextPctFromLive({ windowTokens: 1, usedTokens: Infinity })).toBeUndefined();
    expect(contextPctFromLive({ windowTokens: Infinity, usedTokens: 1 })).toBeUndefined();
    expect(() => renderSplashFrame(null as never)).not.toThrow();
    expect(() => renderImageBlock(null as never, null as never)).not.toThrow();
  });

  test("normal output unchanged", () => {
    expect(renderMarkdown("# Title\n- item one\n```python\nprint(1)\n```", undefined, 60)[0])
      .toContain("Title");
    expect(renderMarkdown("- one\n- two", undefined, 60)).toEqual([
      "  \x1b[36m·\x1b[0m one", "  \x1b[36m·\x1b[0m two",
    ]);
    expect(buildHeader({ width: 60, app: "FeverBug", version: "1.0", profile: "generic", glyphs: UNICODE_GLYPHS }))
      .toBe(" ◆ FeverBug 1.0 · generic");
    expect(buildHookStrip([{ hook: "h1", event: "pre", action: "block", reason: "nope" }], { width: 80 }))
      .toEqual([{ text: "✗ hook h1 · pre · BLOCK — nope", kind: "error" }]);
    expect(renderImageBlock("/tmp/pic.png")).toContain("│ /tmp/pic.png");
  });
});
