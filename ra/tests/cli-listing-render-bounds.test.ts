// W1-m residual: cli.ts inline listing render bounds (team boards/
// mail, trusted workspaces, auth providers). Hostile shape: 5,000
// disk/config rows x 100K fields rendered whole uncapped pre-fix.
import { describe, expect, test } from "bun:test";
import {
  formatAuthProviderCliList, formatTeamBoardCliList,
  formatTeamMailCliList, formatTrustedWorkspaceCliList,
} from "../src/cli-output.ts";
import { readFileSync } from "node:fs";

const H = "x".repeat(100_000);
const many = <T,>(v: T) => Array.from({ length: 5_000 }, () => v);

describe("cli listing bounds", () => {
  test("team boards/mail capped, normal byte-identical", () => {
    expect(formatTeamBoardCliList("FeverBug", [{ name: "a", status: "open", cards: 3, updatedAt: "2026-12-22" }]))
      .toBe("FeverBug team boards (~/.ra/teams)\na · open · 3 cards · 2026-12-22");
    expect(formatTeamBoardCliList("FeverBug", [])).toBe("No team boards yet.");
    const boards = formatTeamBoardCliList("FeverBug", many({ name: H, status: H, cards: 1, updatedAt: H }));
    expect(boards.split("\n")).toHaveLength(102);
    expect(boards.length).toBeLessThan(200_000);
    expect(boards).toContain("more omitted in team list render");
    expect(formatTeamBoardCliList("FeverBug", null)).toBe("No team boards yet.");
    expect(formatTeamBoardCliList("FeverBug", [{ name: "a", status: "s", cards: Number.NaN, updatedAt: "t" }]))
      .toContain("0 cards");

    expect(formatTeamMailCliList([{ ts: "t", from: "a", to: "b", text: "hi" }])).toBe("t a→b: hi");
    expect(formatTeamMailCliList([])).toBe("mailbox empty");
    const mail = formatTeamMailCliList(many({ ts: H, from: H, to: H, text: H }));
    expect(mail.split("\n")).toHaveLength(201);
    expect(mail.length).toBeLessThan(400_000);
    expect(mail).toContain("more omitted in team mail render");
    expect(formatTeamMailCliList([null])).toBe(" →: ");
  });

  test("trust/auth lists capped, normal byte-identical", () => {
    expect(formatTrustedWorkspaceCliList("FeverBug", ["/a", "/b"]))
      .toBe("FeverBug trusted workspaces\n  /a\n  /b");
    expect(formatTrustedWorkspaceCliList("FeverBug", []))
      .toBe("FeverBug trusted workspaces\n  (none — project hooks/MCP stay gated until trusted)");
    const trust = formatTrustedWorkspaceCliList("FeverBug", many(H));
    expect(trust.split("\n")).toHaveLength(102);
    expect(trust.length).toBeLessThan(70_000);
    expect(trust).toContain("more omitted in trust list render");

    expect(formatAuthProviderCliList("FeverBug", [["ollama", { options: { baseURL: "http://localhost:11434/v1" } }]]))
      .toBe("FeverBug providers\n  ollama  http://localhost:11434/v1  key: (none)");
    expect(formatAuthProviderCliList("FeverBug", [["p", { options: { baseURL: "https://x", apiKey: "{env:K}" } }]]))
      .toBe("FeverBug providers\n  p  https://x  key: {env:K}");
    const auth = formatAuthProviderCliList("FeverBug", many([H, { options: { baseURL: H, apiKey: H } }]));
    expect(auth.split("\n")).toHaveLength(102);
    expect(auth.length).toBeLessThan(200_000);
    expect(auth).toContain("more omitted in auth list render");
    expect(formatAuthProviderCliList("FeverBug", [null])).toContain("key: (none)");
  });

  test("cli.ts wires bounded formatters (source pin)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf-8");
    for (const fn of ["formatTeamBoardCliList(APP_NAME, boards)", "formatTeamMailCliList(mail)",
      "formatTrustedWorkspaceCliList(APP_NAME, list)", "formatAuthProviderCliList(APP_NAME, providers)"]) {
      expect(cli).toContain(fn);
    }
    expect(cli).not.toContain("boards.map((b) => `${b.name}");
    expect(cli).not.toContain("list.map((t) => `  ${t}`)");
  });
});
