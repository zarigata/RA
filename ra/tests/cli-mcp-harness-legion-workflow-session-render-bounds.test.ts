// W1-m residual: cli.ts mcp/harness/legion/workflow/session inline
// joins + listing renders. Hostile shape: 5,000 disk/config/server
// rows x 100K fields rendered whole uncapped pre-fix. Delegated
// formatMcpRows / formatSessionSummaries already bounded prior slices.
import { describe, expect, test } from "bun:test";
import {
  formatHarnessAblatePlanCli, formatHarnessApplyProposalCli,
  formatHarnessArmProblemsCli, formatHarnessDefaultsDiffCli,
  formatHarnessResolveCli, formatLegionRunResultsCli,
  formatLegionToolsCli, formatMcpSkillFilesCliList,
  formatMcpSkillsCliList, formatMcpTaskTicketCli,
  formatMcpTaskTicketsCliList, formatSessionImportCli,
  formatSessionShowCli, formatWorkflowListCli, formatWorkflowRunsCli,
  formatWorkflowValidateCli,
} from "../src/cli-output.ts";
import { formatMcpRows } from "../src/mcp-cli.ts";
import { formatSessionSummaries } from "../src/server/session.ts";
import { readFileSync } from "node:fs";

const H = "x".repeat(100_000);
const many = <T,>(v: T) => Array.from({ length: 5_000 }, () => v);

describe("cli mcp/harness/legion/workflow/session bounds", () => {
  test("session show/import capped, normal byte-identical", () => {
    const s = { id: "s1", cwd: "/r", created: 0, parentId: "p0", modelOverride: "m", effort: "high",
      permissionMode: "ask", editReview: "auto", checkpoints: [{ messageIndex: 2 }], redoStack: [1],
      messages: [{ role: "user", content: "hi\nthere" }] };
    expect(formatSessionShowCli("RA", s)).toBe([
      "RA session s1", "  cwd: /r",
      "  messages: 1 · created: 1970-01-01T00:00:00.000Z · forked from: p0",
      "  model: m · effort: high · mode: ask · edit-review: auto",
      "  checkpoints: @2 · redo entries: 1", "  [user] hi there",
    ].join("\n"));
    const hostile = formatSessionShowCli("RA", { ...s, id: H, cwd: H, checkpoints: many({ messageIndex: H }),
      messages: many({ role: H, content: H }) });
    expect(hostile).toContain("more checkpoints omitted in session show render");
    expect(hostile.length).toBeLessThan(120_000);
    expect(formatSessionImportCli("RA", { id: "s2", messages: [1, 2] }, null))
      .toBe("RA session imported: s2 (2 messages)\nNext: ra --session s2");
    expect(formatSessionImportCli("RA", { id: "s2", messages: [1] },
      { source: "codex", droppedFields: ["a", "b"], droppedLines: 3, truncatedMessages: 1 }))
      .toBe("RA session imported from codex: s2 (1 messages, original untouched)\n  dropped by name: a, b\n  unparseable lines dropped: 3\n  oldest messages truncated by cap: 1\nNext: ra --session s2");
    expect(formatSessionImportCli("RA", { id: H, messages: [] },
      { source: H, droppedFields: many(H) })).toContain("more dropped fields omitted in session import render");
    // Delegated session list already bounded (prior slice proof).
    const summaries = formatSessionSummaries(many({ id: H, cwd: H, created: 0, messageCount: 1 } as any));
    expect(summaries.length).toBeLessThan(2_900_000);
    expect(summaries).toContain("truncated in session render");
  });

  test("mcp skills/files/tasks capped, normal byte-identical", () => {
    expect(formatMcpSkillsCliList("RA", "srv", { skills: [{ name: "a", description: "d" }], refused: ["r"], truncated: false }))
      .toBe("RA MCP skills on srv (1):\n  a — d\n  refused by name: r\nNext: ra mcp skills srv show <skill> (content only after digest approval).");
    const skills = formatMcpSkillsCliList("RA", "srv", { skills: many({ name: H, description: H }), refused: many(H), truncated: true });
    expect(skills).toContain("more omitted in mcp skills list render");
    expect(skills).toContain("more refused names omitted in mcp skills list render");
    expect(skills.length).toBeLessThan(400_000);
    expect(formatMcpSkillFilesCliList("RA", "srv", "sk", { entries: [{ uri: "u", size: 3, digest: "d" }], refused: [], uri: "dir", truncated: false }))
      .toBe("RA MCP skill files on srv/sk (1, directory dir):\n  u (3 bytes) d\nNext: bytes load only via approved manifest fetch; listing alone loads nothing into context.");
    expect(formatMcpSkillFilesCliList("RA", "srv", "sk", { entries: many({ uri: H, size: 1, digest: H }), refused: many(H), uri: H }))
      .toContain("more omitted in mcp skills files render");
    const ticket = { name: "t1", status: "working", statusMessage: "go", operation: "op", taskId: "id1", expiresAt: 0 };
    expect(formatMcpTaskTicketCli("srv", ticket))
      .toBe("srv/t1 working — go (operation op, task id1, expires 1970-01-01T00:00:00.000Z)");
    expect(formatMcpTaskTicketsCliList("RA", "srv", [{ ...ticket, expired: true }]))
      .toBe(`RA MCP task tickets on srv (1):\n  ${formatMcpTaskTicketCli("srv", ticket)} [expired]\nNext: ra mcp tasks srv status <ticket> (one poll), then collect <ticket> when completed.`);
    const tickets = formatMcpTaskTicketsCliList("RA", "srv", many({ ...ticket, name: H, statusMessage: H }));
    expect(tickets).toContain("more omitted in mcp tasks list render");
    expect(tickets.length).toBeLessThan(500_000);
    // Delegated mcp rows already bounded (prior slice proof).
    const rows = formatMcpRows(many({ name: H, kind: "stdio", target: H, status: "down", tools: null, error: H } as any));
    expect(rows).toContain("more omitted in MCP render");
    expect(rows.length).toBeLessThan(4_100_000);
  });

  test("harness resolve/arms/ablate/defaults/apply capped, normal byte-identical", () => {
    expect(formatHarnessResolveCli("m1", { id: "qwen", tier: "tuned" }, "exact",
      { candidateId: "qwen", fingerprint: "fp", experimental: false, reason: "earned" }))
      .toBe("m1 → qwen (tuned, exact match)\nselection: candidate qwen fp fp — earned");
    expect(formatHarnessResolveCli(H, { id: H, tier: H }, H,
      { candidateId: H, fingerprint: H, experimental: true, reason: H }, H, { label: H }))
      .toContain("truncated in harness resolve render");
    expect(formatHarnessArmProblemsCli([]))
      .toBe("arm invariants: ok (bare = generic tools+budget; minimal = one instruction, five tools, no recursion)");
    expect(formatHarnessArmProblemsCli(["a: bad", "b: worse"])).toBe("arm invariants: FAIL — a: bad; b: worse");
    expect(formatHarnessArmProblemsCli(many(H))).toContain("more problems omitted in harness arms render");
    expect(formatHarnessAblatePlanCli({ label: "L", variable: "v", changedFields: ["a", "b"], lane: "recorded" }, "does x"))
      .toBe("L\n  variable: v — does x\n  behaviour fields moved: a, b (everything else pinned)\n  lane: recorded");
    expect(formatHarnessAblatePlanCli({ label: H, variable: H, changedFields: many(H), lane: H }, H))
      .toContain("more changed fields omitted in harness ablate render");
    expect(formatHarnessDefaultsDiffCli({ takenAt: "2026-12-22", rationale: "why" }, [], [], []))
      .toBe("defaults vs snapshot 2026-12-22 (why):\n  no uncovered default changes");
    expect(formatHarnessDefaultsDiffCli({ takenAt: "t", rationale: "r" },
      [{ profileId: "qwen", field: "temp", from: 0, to: 1 }], ["new"], ["old"]))
      .toBe('defaults vs snapshot t (r):\n  CHANGED qwen temp: 0 → 1\n  REMOVED old\n  added new (coverage, not drift)\nCover each change with a bench delta or `ra harness defaults-snapshot --rationale "..."`.');
    const diff = formatHarnessDefaultsDiffCli({ takenAt: H, rationale: H },
      many({ profileId: H, field: H, from: H, to: H }), many(H), many(H));
    expect(diff).toContain("more omitted in harness defaults-diff render");
    expect(diff.length).toBeLessThan(900_000);
    expect(formatHarnessApplyProposalCli({ id: "p1", profileId: "qwen",
      edits: [{ field: "temp", from: 0, to: 1 }], benchCommand: "ra bench", gateCommand: "ra gate" }))
      .toBe("applied p1 (qwen): temp 0→1\nvalidate: ra bench\nthen:     ra gate");
    expect(formatHarnessApplyProposalCli({ id: "p1", profileId: "qwen", edits: [], benchCommand: "b", gateCommand: "g" }))
      .toContain(": no field edits");
    expect(formatHarnessApplyProposalCli({ id: H, profileId: H, edits: many({ field: H, from: H, to: H }), benchCommand: H, gateCommand: H }))
      .toContain("more edits omitted in harness apply-proposal render");
  });

  test("legion/workflow listings capped, normal byte-identical", () => {
    expect(formatLegionToolsCli({ global: ["a", "b"], local: [{ name: "c" }], maxSubagents: 4, llmConcurrency: 2, toolConcurrency: 3 }, []))
      .toBe("Legion tools — global: a, b · local: c · cap 4 · llm lanes 2 · tool lanes 3");
    expect(formatLegionToolsCli({ global: many(H), local: many({ name: H }), maxSubagents: 1, llmConcurrency: 1, toolConcurrency: 1 }, many(H)))
      .toContain("more config errors omitted in legion tools render");
    expect(formatLegionRunResultsCli([{ taskId: "t1", status: "ok", tokensIn: 3, tokensOut: 4, summary: "done" }]))
      .toBe(`  ${"t1".padEnd(12)} ${"ok".padEnd(7)} 7 tok · done`);
    expect(formatLegionRunResultsCli(many({ taskId: H, status: H, tokensIn: 1, tokensOut: 1, summary: H })))
      .toContain("more omitted in legion run render");
    expect(formatWorkflowListCli([{ name: "w", description: "d", steps: 2, budgetTokens: 100, inputs: ["x"] }], []))
      .toBe("w  d  (2 steps · budget 100 tok · inputs x)");
    expect(formatWorkflowListCli([], [{ file: "f.ts", errors: ["bad"] }])).toBe("\ninvalid: f.ts: bad");
    const wf = formatWorkflowListCli(many({ name: H, description: H, steps: 1, budgetTokens: 1, inputs: many(H) }),
      many({ file: H, errors: many(H) }));
    expect(wf).toContain("more omitted in workflow list render");
    expect(wf.length).toBeLessThan(3_200_000);
    expect(formatWorkflowValidateCli(true, undefined, ["a", "b"], [], false)).toBe("workflow validate: a, b valid");
    expect(formatWorkflowValidateCli(false, "nope", [], [], true))
      .toBe("workflow validate FAILED:\n\nunknown workflow 'nope' (fix: ra workflow list shows known workflows)");
    expect(formatWorkflowValidateCli(true, undefined, many(H), [], false))
      .toContain("more workflows omitted in workflow validate render");
    expect(formatWorkflowRunsCli([])).toBe("no workflow runs recorded yet");
    expect(formatWorkflowRunsCli([{ id: "r1", workflow: "w", status: "ok",
      totals: { tokensIn: 3, tokensOut: 4, costUsd: 0.123456, wallMs: 9 }, startedAt: "2026-12-22", model: "m" }]))
      .toBe("r1  w  ok  7 tok · $0.1235 · 9ms · 2026-12-22 · models: m");
    expect(formatWorkflowRunsCli(many({ id: H, workflow: H, status: H,
      totals: { tokensIn: 1, tokensOut: 1, costUsd: 1, wallMs: 1 }, startedAt: H, model: H })))
      .toContain("more omitted in workflow runs render");
  });

  test("cli.ts wires bounded formatters (source pin)", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf-8");
    for (const fn of ["formatSessionShowCli(APP_NAME, s)",
      "formatSessionImportCli(APP_NAME, imported, foreign)",
      "formatMcpSkillsCliList(APP_NAME, name, list)",
      "formatMcpSkillFilesCliList(APP_NAME, name, skillName!, dir)",
      "formatMcpTaskTicketsCliList(APP_NAME, name, tickets)",
      "formatHarnessResolveCli(target, profile, source, selection, assumeModel, suspicion)",
      "formatHarnessDefaultsDiffCli(snap, changes, added, removed)",
      "formatHarnessApplyProposalCli(proposal)",
      "formatLegionToolsCli(out, errors)",
      "formatWorkflowListCli(rows, failures)",
      "formatWorkflowRunsCli(runs.map((r) => ({ ...r, model: runModel(r) })))"]) {
      expect(cli).toContain(fn);
    }
    expect(cli).not.toContain("foreign.droppedFields.join");
    expect(cli).not.toContain("list.refused.join");
    expect(cli).not.toContain("plan.changedFields.join");
    expect(cli).not.toContain("out.global.join");
    expect(cli).not.toContain("r.inputs.join");
  });
});
