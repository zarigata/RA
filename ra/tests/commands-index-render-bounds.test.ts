// W1-m residual: commands/index inline listing render bounds.
// Hostile proof on 08c8440: /diff checkpoint list 5,000x100K =
// 1,000,065,003 chars (measured); team presets/boards, replay list,
// files-written, fallbacks, verify, context candidates, stage chain
// and doctor capture shared the same uncapped shape.
import { describe, expect, test } from "bun:test";
import {
  boundCommandEcho, boundDoctorCapture, formatCheckpointFileList,
  formatContextCandidateLines, formatFallbackNote, formatFilesWritten,
  formatReplayList, formatStageChain, formatTeamBoardList,
  formatTeamPresetList, formatVerifyLines,
} from "../src/commands/index.ts";
import { BRAND } from "../src/brand.ts";

const H = "x".repeat(100_000);
const many = <T,>(v: T) => Array.from({ length: 5_000 }, () => v);

describe("commands/index listing bounds", () => {
  test("diff/team/board lists capped, normal byte-identical", () => {
    expect(formatCheckpointFileList(["a.ts", "b.ts"])).toBe(
      `${BRAND.proseName} diff — checkpointed files\n  a.ts  (/diff a.ts)\n  b.ts  (/diff b.ts)`);
    expect(formatCheckpointFileList([])).toContain("No checkpoints yet.");
    const diff = formatCheckpointFileList(many(H));
    expect(diff.split("\n")).toHaveLength(102);
    expect(diff.length).toBeLessThan(130_000);
    expect(diff).toContain("more omitted in diff list render");
    expect(diff).toContain("truncated in diff list render");
    expect(formatCheckpointFileList(null)).toContain("No checkpoints yet.");

    expect(formatTeamPresetList([["pack", { description: "research" }], ["bare", {}]])).toBe(
      `${BRAND.proseName} team presets\n  pack — research\n  bare — custom mixture`);
    expect(formatTeamPresetList([])).toContain("No team presets configured");
    const presets = formatTeamPresetList(many([H, { description: H }]));
    expect(presets.split("\n")).toHaveLength(102);
    expect(presets.length).toBeLessThan(300_000);
    expect(presets).toContain("more omitted in team presets render");
    expect(() => formatTeamPresetList([[5, null], null] as never)).not.toThrow();

    expect(formatTeamBoardList([{ name: "b1", status: "open", cards: 3, updatedAt: "t" }])).toBe(
      `${BRAND.proseName} team boards (~/.ra/teams)\n  b1 · open · 3 cards · t`);
    expect(formatTeamBoardList([])).toContain("No team boards yet.");
    const boards = formatTeamBoardList(many({ name: H, status: H, cards: NaN, updatedAt: H }));
    expect(boards.split("\n")).toHaveLength(102);
    expect(boards).toContain("0 cards");
    expect(boards).toContain("more omitted in team boards render");
    expect(() => formatTeamBoardList([null] as never)).not.toThrow();
  });

  test("replay/files/fallback/verify/context/stage/doctor capped", () => {
    expect(formatReplayList([{ index: 0, role: "user", content: "hi" }])).toBe(
      `${BRAND.proseName} replay\n\n  0. [user] hi`);
    const replay = formatReplayList(many({ index: 1, role: H, content: H }));
    expect(replay.split("\n")).toHaveLength(203);
    expect(replay).toContain("more omitted in replay list render");
    expect(() => formatReplayList([null] as never)).not.toThrow();

    expect(formatFilesWritten(["a.ts", "b.ts"])).toBe("a.ts, b.ts");
    expect(formatFilesWritten([])).toBe("(none)");
    const files = formatFilesWritten(many(H));
    expect(files.length).toBeLessThan(70_000);
    expect(files).toContain("more omitted in files written render");

    expect(formatFallbackNote([{ from: "a", to: "b" }])).toBe("↪ fallback: a unavailable → b");
    expect(formatFallbackNote([])).toBe("");
    expect(formatFallbackNote(many({ from: H, to: H })).split("\n")).toHaveLength(101);

    expect(formatVerifyLines(["ok", "fine"])).toBe("ok\nfine");
    const verify = formatVerifyLines(many(H));
    expect(verify.split("\n")).toHaveLength(101);
    expect(verify.length).toBeLessThan(230_000);

    expect(formatContextCandidateLines([{ model: "m", detail: "128k" }])).toEqual(["  m — 128k"]);
    const ctx = formatContextCandidateLines(many({ model: H, detail: H }));
    expect(ctx).toHaveLength(101);
    expect(ctx.join("\n")).toContain("more omitted in context render");

    expect(formatStageChain(["plan", "code"])).toBe("plan → code");
    const stages = formatStageChain(many(H));
    expect(stages).toContain("more omitted in stage chain render");
    expect(stages.length).toBeLessThan(25_000);

    expect(boundDoctorCapture(["a", "b"])).toBe("a\nb");
    const doctor = boundDoctorCapture(many(H));
    expect(doctor.split("\n")).toHaveLength(501);
    expect(doctor).toContain("more omitted in doctor capture render");
  });

  test("echo bound: normal identical, hostile named", () => {
    expect(boundCommandEcho("src/a.ts", "file")).toBe("src/a.ts");
    expect(boundCommandEcho(null, "file")).toBe("");
    const echo = boundCommandEcho(H, "file");
    expect(echo.length).toBeLessThan(700);
    expect(echo).toContain("file truncated in command render: 100000 chars exceeds the 512-char cap");
  });
});
