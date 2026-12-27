// tests/tui-tree-events.test.ts — P4.6 residual: TUI/remote client
// posts live tree events to the daemon. The TUI turn paths (agent:
// and orchestrator) never posted, so Board tree showed bench/legion/
// hook/compaction nodes but not the interactive turn itself. Builder
// is pure; poster is the shared deadline-bounded postTreeEvent with
// fake fetch only (mocked lane, labelled). Prompt text is NEVER in
// the event (secret hygiene): the Board gets role/status/model only.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cliRunTreeEvent, cliTreePoster, earlyReturnWorkCommandName, frontDoorWorkCommandName, knownSlashCommandName, postTreeEvent, tuiTurnTreeEvent, type TreeEventFetch } from "../src/tree-event.ts";

describe("tuiTurnTreeEvent builder", () => {
  test("running/done/error share one node id under the session root", () => {
    const base = { sessionId: "sess-1", model: "qwen4", seq: 3 };
    const run = tuiTurnTreeEvent({ ...base, status: "running" });
    const done = tuiTurnTreeEvent({ ...base, status: "done" });
    const err = tuiTurnTreeEvent({ ...base, status: "error" });
    expect(run.id).toBe(done.id);
    expect(done.id).toBe(err.id);
    expect(run.parentId).toBe("sess-1");
    expect(run.sessionId).toBe("sess-1");
    expect(run.role).toBe("tui");
    expect(run.kind).toBe("llm");
    expect(run.model).toBe("qwen4");
    expect(run.status).toBe("running");
    expect(done.status).toBe("done");
    expect(err.status).toBe("error");
  });

  test("agent role rides the label, still no prompt text", () => {
    const ev = tuiTurnTreeEvent({ sessionId: "s", seq: 1, status: "running", agentRole: "planner" });
    expect(ev.task).toContain("planner");
    expect(JSON.stringify(ev)).not.toContain("secret prompt");
  });

  test("hostile inputs are bounded, never echoed unbounded", () => {
    const ev = tuiTurnTreeEvent({
      sessionId: "x".repeat(10_000),
      model: "m".repeat(10_000),
      seq: Number.NaN,
      status: "bogus" as never,
      agentRole: "r".repeat(10_000),
    });
    expect(ev.id.length).toBeLessThanOrEqual(200);
    expect((ev.parentId ?? "").length).toBeLessThanOrEqual(200);
    expect((ev.model ?? "").length).toBeLessThanOrEqual(200);
    expect(ev.task.length).toBeLessThanOrEqual(500);
    expect(ev.status).toBe("running");
  });

  test("missing session/model still yields a postable event", () => {
    const ev = tuiTurnTreeEvent({ seq: 0, status: "done" });
    expect(ev.role).toBe("tui");
    expect(ev.task.length).toBeGreaterThan(0);
    expect(ev.parentId).toBeUndefined();
    expect(ev.model).toBeUndefined();
  });

  test("posts through the shared poster (fake fetch, mocked lane)", async () => {
    const seen: string[] = [];
    const fake: TreeEventFetch = async (url, init) => {
      seen.push(`${url} ${String(init.body)}`);
      return new Response("{}", { status: 200 });
    };
    const ev = tuiTurnTreeEvent({ sessionId: "sess-9", model: "m1", seq: 2, status: "running" });
    expect(await postTreeEvent(8791, ev, { fetchImpl: fake })).toBe(true);
    expect(seen[0]).toContain("http://127.0.0.1:8791/api/tree/event");
    expect(seen[0]).toContain('"role":"tui"');
  });

  test("TUI app wires both turn paths to the poster", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf8");
    expect(app).toContain("tuiTurnTreeEvent");
    expect(app).toContain("postTreeEvent");
    // running + terminal emissions exist for orchestrator and agent paths
    expect(app.match(/emitTuiTurn\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  // Loop 0216Z residual: slash/!cmd paths post like normal turns.
  test("slash node carries known-shape name only, never args", () => {
    const ev = tuiTurnTreeEvent({ sessionId: "s", model: "m1", seq: 4, status: "done", commandKind: "slash", commandName: "doctor" });
    expect(ev.task).toBe("TUI slash command · /doctor");
    expect(ev.kind).toBe("llm");
    expect(ev.model).toBe("m1");
    expect(JSON.stringify(ev)).not.toContain("secret-arg");
  });

  test("slash name outside strict shape stays generic (hostile names dropped)", () => {
    for (const bad of ["Doctor", "a b", "../etc", "x".repeat(100), "a_b", "", "-lead", "9lives", "a/b", "tok=abc"]) {
      const ev = tuiTurnTreeEvent({ sessionId: "s", seq: 5, status: "running", commandKind: "slash", commandName: bad });
      expect(ev.task).toBe("TUI slash command");
      if (bad) expect(JSON.stringify(ev)).not.toContain(bad);
    }
    const noName = tuiTurnTreeEvent({ sessionId: "s", seq: 5, status: "error", commandKind: "slash" });
    expect(noName.task).toBe("TUI slash command");
    expect(noName.status).toBe("error");
  });

  test("shell node is never named and carries no model, even if caller passes both", () => {
    const ev = tuiTurnTreeEvent({ sessionId: "s", model: "m1", seq: 6, status: "running", commandKind: "shell", commandName: "rm" });
    expect(ev.task).toBe("TUI shell command");
    expect(ev.kind).toBe("tool");
    expect(ev.model).toBeUndefined();
    expect(JSON.stringify(ev)).not.toContain("rm");
  });

  test("bogus commandKind falls back to a plain turn node", () => {
    const ev = tuiTurnTreeEvent({ sessionId: "s", seq: 7, status: "done", commandKind: "bogus" as never, commandName: "doctor" });
    expect(ev.task).toBe("TUI turn");
    expect(ev.kind).toBe("llm");
    expect(JSON.stringify(ev)).not.toContain("doctor");
  });

  test("slash/shell running→terminal share the turn node id", () => {
    const run = tuiTurnTreeEvent({ sessionId: "s", seq: 8, status: "running", commandKind: "shell" });
    const err = tuiTurnTreeEvent({ sessionId: "s", seq: 8, status: "error", commandKind: "shell" });
    expect(run.id).toBe(err.id);
    expect(run.parentId).toBe("s");
  });

  test("TUI app wires slash dispatch and !cmd paths, name allowlisted", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf8");
    expect(app).toContain('commandKind: "shell"');
    expect(app).toContain('commandKind: "slash"');
    expect(app).toContain("knownSlashName");
    expect(app).toContain("knownSlashCommandName(input, PALETTE_COMMANDS)"); // shared allowlist, loop 0246Z
    // shell exit status drives done vs error, not mere return
    expect(app).toContain("shellOk");
  });

  // Loop 0246Z residual: legacy TUI posts like fullscreen; the
  // known-name allowlist is one shared hostile-safe helper.
  test("knownSlashCommandName: known palette name only, args never", () => {
    const palette = ["/doctor", "/mode ask|auto", "/plan <task>"];
    expect(knownSlashCommandName("/doctor secret-arg", palette)).toBe("doctor");
    expect(knownSlashCommandName("/MODE auto", palette)).toBe("mode");
    expect(knownSlashCommandName("/custom-thing x", palette)).toBeUndefined();
    expect(knownSlashCommandName("doctor", palette)).toBeUndefined();
    expect(knownSlashCommandName("/", palette)).toBeUndefined();
    expect(knownSlashCommandName("", palette)).toBeUndefined();
  });

  test("knownSlashCommandName: hostile input/palette never throws or echoes", () => {
    expect(knownSlashCommandName("/" + "x".repeat(100_000), ["/doctor"])).toBeUndefined();
    expect(knownSlashCommandName(null as never, ["/doctor"])).toBeUndefined();
    expect(knownSlashCommandName("/doctor", null as never)).toBeUndefined();
    expect(knownSlashCommandName("/doctor", [42, null, {}, "/doctor"] as never)).toBe("doctor");
    expect(knownSlashCommandName("/tok=abc", ["/tok=abc"])).toBeUndefined();
  });

  test("legacy TUI wires orchestrator + slash paths, fullscreen shares helper", () => {
    const legacy = readFileSync(join(import.meta.dir, "../src/tui/legacy.ts"), "utf8");
    expect(legacy).toContain("tuiTurnTreeEvent");
    expect(legacy).toContain("postTreeEvent");
    expect(legacy).toContain("knownSlashCommandName");
    expect(legacy).toContain('commandKind: "slash"');
    expect(legacy.match(/emitLegacyTurn\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf8");
    expect(app).toContain("knownSlashCommandName(input, PALETTE_COMMANDS)");
  });

  // Loop 0316Z: instant UI/pref shortcuts stay unposted PROVISIONAL
  // (noise), but front-door WORK commands (history-mutating) post.
  test("frontDoorWorkCommandName: work set only, pref/UI never", () => {
    for (const w of ["compact", "fork", "rewind", "redo"]) {
      expect(frontDoorWorkCommandName(`/${w} secret-arg`)).toBe(w);
    }
    for (const pref of ["/mode auto", "/effort high", "/model x", "/review on", "/thinking", "/verbose", "/permissions", "/palette", "/exit", "/steer hi", "/doctor", "compact", "/", ""]) {
      expect(frontDoorWorkCommandName(pref)).toBeUndefined();
    }
  });

  test("frontDoorWorkCommandName: hostile input never throws or echoes", () => {
    expect(frontDoorWorkCommandName("/" + "x".repeat(100_000))).toBeUndefined();
    expect(frontDoorWorkCommandName(null as never)).toBeUndefined();
    expect(frontDoorWorkCommandName(42 as never)).toBeUndefined();
    expect(frontDoorWorkCommandName("/compact=tok")).toBeUndefined();
    expect(frontDoorWorkCommandName("  /COMPACT now")).toBe("compact");
  });

  test("fullscreen wires front-door work posting, pref path untouched", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf8");
    expect(app).toContain("frontDoorWorkCommandName(input)");
  });

  // Loop 0346Z: early-return surfaces probed — only genuinely
  // work-like forms post. /web <query> (network search) and
  // /skills import <url> (network fetch + install on confirm) are
  // work; bare /web (tab switch), /promptup (local instant draft
  // transform), /skills list/show/new/paste/edit/remove/inject
  // (UI forms / editor fill) stay unposted PROVISIONAL noise.
  test("earlyReturnWorkCommandName: network-work forms only, UI forms never", () => {
    expect(earlyReturnWorkCommandName("/web secret query")).toBe("web");
    expect(earlyReturnWorkCommandName("/skills import https://example.com/s.md")).toBe("skills");
    expect(earlyReturnWorkCommandName("/skills import https://example.com/s.md project")).toBe("skills");
    for (const ui of ["/web", "/web   ", "/promptup", "/promptup improve this draft", "/skills", "/skills show x", "/skills new x", "/skills paste", "/skills edit x", "/skills remove x", "/skills some-skill", "/skills import", "/skills import https://x bogus-target", "/palette", "web query", "/", ""]) {
      expect(earlyReturnWorkCommandName(ui)).toBeUndefined();
    }
  });

  test("earlyReturnWorkCommandName: hostile input never throws or echoes args", () => {
    expect(earlyReturnWorkCommandName("/web " + "x".repeat(100_000))).toBe("web");
    expect(earlyReturnWorkCommandName("/" + "x".repeat(100_000))).toBeUndefined();
    expect(earlyReturnWorkCommandName(null as never)).toBeUndefined();
    expect(earlyReturnWorkCommandName(42 as never)).toBeUndefined();
    expect(earlyReturnWorkCommandName("  /WEB query")).toBe("web");
    expect(earlyReturnWorkCommandName("/web=tok query")).toBeUndefined();
  });

  test("fullscreen wires early-return work posting", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf8");
    expect(app).toContain("earlyReturnWorkCommandName(input)");
  });

  // Loop 0416Z: modal link-form import posts like slash import —
  // one wrapper site (running/done/error, name only), both callers
  // route through it, paste import stays unposted (local).
  test("modal + slash skill import share one Board-tree posting site", () => {
    const app = readFileSync(join(import.meta.dir, "../src/tui/app.ts"), "utf8");
    expect(app.split('commandName: "skills"').length - 1).toBe(3);
    expect(app).toContain("await importSkillInner(url, target, back)");
    expect(app).toContain("void importSkill(parts[1]");
    expect(app).toContain("void importSkill(r.form.url, r.form.target, modal.back)");
    expect(app).not.toContain("pasteSkillInner");
  });
});

describe("cliRunTreeEvent builder (loop 0446Z)", () => {
  test("running/done/error share one node id, prompt never rides", () => {
    const base = { runId: "run-abc_123", sessionId: "sess-1", model: "qwen4", agentRole: "planner" };
    const run = cliRunTreeEvent({ ...base, status: "running" });
    const done = cliRunTreeEvent({ ...base, status: "done" });
    const err = cliRunTreeEvent({ ...base, status: "error" });
    expect(run.id).toBe("cli-run-run-abc_123");
    expect(done.id).toBe(run.id);
    expect(err.id).toBe(run.id);
    expect(run.parentId).toBe("sess-1");
    expect(run.role).toBe("cli");
    expect(run.kind).toBe("llm");
    expect(run.model).toBe("qwen4");
    expect(run.task).toContain("planner");
    expect(JSON.stringify(run)).not.toContain("secret prompt");
  });

  test("hostile inputs bounded, junk runId never echoed", () => {
    const ev = cliRunTreeEvent({
      runId: "../../etc/passwd " + "x".repeat(10_000),
      sessionId: "s".repeat(10_000),
      model: "m".repeat(10_000),
      agentRole: "r".repeat(10_000),
      status: "bogus" as never,
    });
    expect(ev.id).toBe("cli-run-run");
    expect((ev.parentId ?? "").length).toBeLessThanOrEqual(200);
    expect((ev.model ?? "").length).toBeLessThanOrEqual(200);
    expect(ev.task.length).toBeLessThanOrEqual(500);
    expect(ev.status).toBe("running");
    expect(JSON.stringify(ev)).not.toContain("etc/passwd");
  });

  test("bare run still postable; cli.ts wires running + awaited terminal (source pin)", () => {
    const ev = cliRunTreeEvent({ status: "done" });
    expect(ev.id).toBe("cli-run-run");
    expect(ev.parentId).toBeUndefined();
    expect(ev.model).toBeUndefined();
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('void postCliRunTree("running")');
    expect(cli).toContain('await postCliRunTree(exit === 0 ? "done" : "error")');
    expect(cli).toContain("cliRunTreePosted");
  });

  test("again/task command labels allowlisted, junk falls back to run un-echoed (loop 0516Z)", () => {
    const again = cliRunTreeEvent({ command: "again", runId: "again-abc", status: "running" });
    expect(again.id).toBe("cli-again-again-abc");
    expect(again.task).toBe("CLI again");
    const task = cliRunTreeEvent({ command: "task", runId: "task-abc", model: "qwen4", status: "done" });
    expect(task.id).toBe("cli-task-task-abc");
    expect(task.task).toBe("CLI task");
    const junk = cliRunTreeEvent({ command: "rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cliTreePoster: running + terminal once, second terminal dropped (fake fetch)", async () => {
    const bodies: string[] = [];
    const fetchImpl: TreeEventFetch = async (_url, init) => {
      bodies.push(String(init.body));
      return new Response("{}", { status: 200 });
    };
    const post = cliTreePoster("task", { runId: "task-xyz", port: 8791, fetchImpl });
    await post("running");
    await post("done");
    await post("error");
    expect(bodies.length).toBe(2);
    expect(JSON.parse(bodies[0]!).status).toBe("running");
    expect(JSON.parse(bodies[1]!).status).toBe("done");
    expect(JSON.parse(bodies[1]!).id).toBe("cli-task-task-xyz");
  });

  test("cli.ts wires again + task posters with awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("again"');
    expect(cli).toContain('void postAgainTree("running")');
    expect(cli).toContain('await postAgainTree(ok ? "done" : "error")');
    expect(cli).toContain('cliTreePoster("task"');
    expect(cli).toContain('void postTaskTree("running")');
    expect(cli).toContain('await postTaskTree("done")');
  });

  test("demo command label allowlisted, task text never rides (loop 0546Z)", () => {
    const demo = cliRunTreeEvent({ command: "demo", runId: "demo-abc", status: "running" });
    expect(demo.id).toBe("cli-demo-demo-abc");
    expect(demo.task).toBe("CLI demo");
    expect(JSON.stringify(demo)).not.toContain("hello world");
    const junk = cliRunTreeEvent({ command: "demo; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires demo poster, awaited terminal on every exit (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("demo"');
    expect(cli).toContain('void postDemoTree("running")');
    expect(cli).toContain('await postDemoTree(ok ? "done" : "error")');
    expect(cli).toContain('await postDemoTree("error"); process.exit(1)');
  });

  test("moa command label allowlisted, task text never rides (loop 0616Z)", () => {
    const moa = cliRunTreeEvent({ command: "moa", runId: "moa-abc", status: "running" });
    expect(moa.id).toBe("cli-moa-moa-abc");
    expect(moa.task).toBe("CLI moa");
    expect(JSON.stringify(moa)).not.toContain("secret task");
    const junk = cliRunTreeEvent({ command: "moa; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires moa poster, awaited terminal on every exit (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("moa"');
    expect(cli).toContain('void postMoaTree("running")');
    expect(cli).toContain('await postMoaTree(status === "completed" ? "done" : "error")');
    expect(cli).toContain('await postMoaTree("error");\n        throw e;');
  });

  test("swarm command label allowlisted, tasks path/id never rides (loop 0646Z)", () => {
    const swarm = cliRunTreeEvent({ command: "swarm", runId: "swarm-abc", status: "running" });
    expect(swarm.id).toBe("cli-swarm-swarm-abc");
    expect(swarm.task).toBe("CLI swarm");
    expect(JSON.stringify(swarm)).not.toContain("secret-tasks.json");
    const junk = cliRunTreeEvent({ command: "swarm; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires swarm poster for run/apply only, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("swarm"');
    expect(cli).toContain('swarmPositional[0] === "run" || swarmPositional[0] === "apply"');
    expect(cli).toContain('void postSwarmTree("running")');
    expect(cli).toContain('await postSwarmTree(result.code === 0 ? "done" : "error")');
    expect(cli).toContain('await postSwarmTree("error");\n          throw e;');
  });

  test("sandbox command label allowlisted, command/args never rides (loop 0716Z)", () => {
    const sandbox = cliRunTreeEvent({ command: "sandbox", runId: "sandbox-abc", status: "running" });
    expect(sandbox.id).toBe("cli-sandbox-sandbox-abc");
    expect(sandbox.task).toBe("CLI sandbox");
    expect(JSON.stringify(sandbox)).not.toContain("secret-cmd --token");
    const junk = cliRunTreeEvent({ command: "sandbox; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires sandbox poster for exec-with-command only, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("sandbox"');
    expect(cli).toContain('filtered[0] === "exec" && sandboxSeparator >= 0 && Boolean(filtered[sandboxSeparator + 1])');
    expect(cli).toContain('void postSandboxTree("running")');
    expect(cli).toContain('await postSandboxTree(result.code === 0 ? "done" : "error")');
    expect(cli).toContain('await postSandboxTree("error");\n          throw e;');
  });

  test("eval command label allowlisted, model value never rides (loop 0746Z)", () => {
    const evalEvent = cliRunTreeEvent({ command: "eval", runId: "eval-abc", status: "running" });
    expect(evalEvent.id).toBe("cli-eval-eval-abc");
    expect(evalEvent.task).toBe("CLI eval");
    expect(JSON.stringify(evalEvent)).not.toContain("secret-model-id");
    const junk = cliRunTreeEvent({ command: "eval; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires eval poster after validateFlags, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("eval"');
    expect(cli).toContain('void postEvalTree("running")');
    expect(cli).toContain('await postEvalTree("done")');
    expect(cli).toContain('await postEvalTree("error");\n      throw e;');
    // Usage errors stay unposted: poster created after validateFlags.
    expect(cli.indexOf('usage: "ra eval [--model id]"')).toBeLessThan(cli.indexOf('cliTreePoster("eval"'));
  });

  test("warm command label allowlisted, model value never rides (loop 0816Z)", () => {
    const warm = cliRunTreeEvent({ command: "warm", runId: "warm-abc", status: "running" });
    expect(warm.id).toBe("cli-warm-warm-abc");
    expect(warm.task).toBe("CLI warm");
    expect(JSON.stringify(warm)).not.toContain("secret-model-id");
    const junk = cliRunTreeEvent({ command: "warm; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires warm poster after validateFlags, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("warm"');
    expect(cli).toContain('void postWarmTree("running")');
    expect(cli).toContain('await postWarmTree("done")');
    expect(cli).toContain('await postWarmTree("error");\n    process.exit(EXIT.PROVIDER);');
    // Usage errors stay unposted: poster created after validateFlags.
    expect(cli.indexOf('usage: "ra warm [--model ID]"')).toBeLessThan(cli.indexOf('cliTreePoster("warm"'));
  });

  test("probe command label allowlisted, provider name never rides (loop 0846Z)", () => {
    const probe = cliRunTreeEvent({ command: "probe", runId: "probe-abc", status: "running" });
    expect(probe.id).toBe("cli-probe-probe-abc");
    expect(probe.task).toBe("CLI probe");
    expect(JSON.stringify(probe)).not.toContain("secret-provider-name");
    const junk = cliRunTreeEvent({ command: "probe; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires probe poster after usage checks, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("probe"');
    expect(cli).toContain('void postProbeTree("running")');
    expect(cli).toContain('await postProbeTree("done")');
    expect(cli).toContain('await postProbeTree("error");\n    if (e instanceof ProbeError)');
    // Usage errors stay unposted: poster created after name validation.
    expect(cli.indexOf('usage: "ra provider probe <name> [--json] [--no-write]"')).toBeLessThan(cli.indexOf('cliTreePoster("probe"'));
  });

  test("undo command label allowlisted, cwd path never rides (loop 0916Z)", () => {
    const undo = cliRunTreeEvent({ command: "undo", runId: "undo-abc", status: "running" });
    expect(undo.id).toBe("cli-undo-undo-abc");
    expect(undo.task).toBe("CLI undo");
    expect(JSON.stringify(undo)).not.toContain("/secret/cwd/path");
    const junk = cliRunTreeEvent({ command: "undo; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires undo poster after validateFlags, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("undo"');
    expect(cli).toContain('void postUndoTree("running")');
    expect(cli).toContain('await postUndoTree("done")');
    expect(cli).toContain('await postUndoTree("error");\n    process.exit(1);');
    expect(cli).toContain('await postUndoTree("error");\n    throw e;');
    // Usage errors stay unposted: poster created after validateFlags.
    expect(cli.indexOf('usage: "ra undo [--cwd DIR]"')).toBeLessThan(cli.indexOf('cliTreePoster("undo"'));
  });

  test("hybrid command label allowlisted, model ids never ride (loop 0946Z)", () => {
    const hybrid = cliRunTreeEvent({ command: "hybrid", runId: "hybrid-abc", status: "running" });
    expect(hybrid.id).toBe("cli-hybrid-hybrid-abc");
    expect(hybrid.task).toBe("CLI hybrid");
    expect(JSON.stringify(hybrid)).not.toContain("secret-local-model");
    expect(JSON.stringify(hybrid)).not.toContain("secret-cloud-model");
    const junk = cliRunTreeEvent({ command: "hybrid; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires hybrid poster after run validation, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("hybrid"');
    expect(cli).toContain('void postHybrid("running")');
    expect(cli).toContain('await postHybrid("done");\n        process.exit(EXIT.OK);');
    expect(cli).toContain('if (postHybridTree) await postHybridTree("error");');
    // Usage errors stay unposted: poster created after live-model validation;
    // plan/summary branches precede it and never set the poster.
    expect(cli.indexOf("ra bench hybrid run --live: --local-model and --cloud-model are required")).toBeLessThan(cli.indexOf('cliTreePoster("hybrid"'));
    expect(cli.indexOf('if (hsub === "plan")')).toBeLessThan(cli.indexOf('cliTreePoster("hybrid"'));
  });

  test("external command label allowlisted, model id never rides (loop 1016Z)", () => {
    const external = cliRunTreeEvent({ command: "external", runId: "external-abc", status: "running" });
    expect(external.id).toBe("cli-external-external-abc");
    expect(external.task).toBe("CLI external");
    expect(JSON.stringify(external)).not.toContain("secret-model");
    const junk = cliRunTreeEvent({ command: "external; rm -rf / secret", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires external poster after validation, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("external"');
    expect(cli).toContain('void postExternal("running")');
    expect(cli).toContain('await postExternal(report.passAt1 >= 0 ? "done" : "error");');
    expect(cli).toContain('await postExternal("error");\n      process.exit(classifyError(e));');
    // Usage errors stay unposted: poster created after --model/--budget validation.
    expect(cli.indexOf("ra bench external: --budget needs a USD amount")).toBeLessThan(cli.indexOf('cliTreePoster("external"'));
  });

  test("skills-import command label allowlisted, source never rides (loop 1046Z)", () => {
    const ev = cliRunTreeEvent({ command: "skills-import", runId: "skills-import-abc", status: "running" });
    expect(ev.id).toBe("cli-skills-import-skills-import-abc");
    expect(ev.task).toBe("CLI skills-import");
    expect(JSON.stringify(ev)).not.toContain("secret");
    const junk = cliRunTreeEvent({ command: "skills-import https://secret.example/SKILL.md", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires skills-import poster after usage check, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("skills-import"');
    expect(cli).toContain('void postSkillsImport("running")');
    expect(cli).toContain('await postSkillsImport("done");\n      process.exit(EXIT.OK);');
    expect(cli).toContain('await postSkillsImport("error");\n      process.exit(e instanceof SkillImportError && e.kind === "invalid" ? EXIT.CONFIG : EXIT.USAGE);');
    // Usage errors stay unposted: poster created after source validation.
    expect(cli.indexOf("Usage: ra skills import <path|https-url>")).toBeLessThan(cli.indexOf('cliTreePoster("skills-import"'));
  });

  test("update command label allowlisted, clone path never rides (loop 1116Z)", () => {
    const ev = cliRunTreeEvent({ command: "update", runId: "update-abc", status: "running" });
    expect(ev.id).toBe("cli-update-update-abc");
    expect(ev.task).toBe("CLI update");
    expect(JSON.stringify(ev)).not.toContain("secret");
    const junk = cliRunTreeEvent({ command: "update /secret/clone --apply", status: "error" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires update poster only on --apply, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("update"');
    expect(cli).toContain('void postUpdate("running")');
    expect(cli).toContain('await postUpdate("done");\n  process.exit(0);');
    expect(cli.split('await postUpdate("error"); process.exit(EXIT.RUNTIME);').length - 1).toBe(4);
    // Check-only/usage stay unposted: poster created after --apply gate.
    expect(cli.indexOf('if (!args.includes("--apply")) process.exit')).toBeLessThan(cli.indexOf('cliTreePoster("update"'));
  });

  test("setup/init command labels allowlisted, paths never ride (loop 1146Z)", () => {
    for (const command of ["setup", "init"]) {
      const ev = cliRunTreeEvent({ command, runId: `${command}-abc`, status: "running" });
      expect(ev.id).toBe(`cli-${command}-${command}-abc`);
      expect(ev.task).toBe(`CLI ${command}`);
      expect(JSON.stringify(ev)).not.toContain("secret");
      const junk = cliRunTreeEvent({ command: `${command} /secret/project --json`, status: "error" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires setup/init posters, --check/usage unposted, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('flags.check ? undefined : cliTreePoster("setup"');
    expect(cli).toContain('await postSetupTree(code === 0 ? "done" : "error");\n    process.exit(code);');
    expect(cli).toContain('cliTreePoster("init"');
    expect(cli).toContain('void postInitTree("running");');
    expect(cli).toContain('await postInitTree("done");\n    process.exit(0);');
    expect(cli).toContain('await postInitTree("error");\n    throw e;');
    // Usage errors stay unposted: posters created after validateFlags.
    expect(cli.indexOf('usage: "ra setup')).toBeLessThan(cli.indexOf('cliTreePoster("setup"'));
    expect(cli.indexOf('usage: "ra init')).toBeLessThan(cli.indexOf('cliTreePoster("init"'));
  });

  test("hooks-test command label allowlisted, event/tool never ride (daily 1209Z)", () => {
    const ev = cliRunTreeEvent({ command: "hooks-test", runId: "hooks-test-abc", status: "running" });
    expect(ev.id).toBe("cli-hooks-test-hooks-test-abc");
    expect(ev.task).toBe("CLI hooks-test");
    const junk = cliRunTreeEvent({ command: "hooks-test PreToolUse secret-tool", status: "error" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires hooks-test poster, usage/config unposted, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("hooks-test"');
    expect(cli).toContain('void postHooksTree("running");');
    expect(cli).toContain('await postHooksTree(outcome.blocked ? "error" : "done");');
    expect(cli).toContain('await postHooksTree("error");\n      throw e;');
    // Usage/config errors stay unposted: poster created after both gates.
    expect(cli.indexOf("hooks config invalid")).toBeLessThan(cli.indexOf('cliTreePoster("hooks-test"'));
  });

  test("pack-init command label allowlisted, dir/name never ride (loop 1246Z)", () => {
    const ev = cliRunTreeEvent({ command: "pack-init", runId: "pack-init-abc", status: "running" });
    expect(ev.id).toBe("cli-pack-init-pack-init-abc");
    expect(ev.task).toBe("CLI pack-init");
    const junk = cliRunTreeEvent({ command: "pack-init /secret/dir secret-name", status: "error" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires pack-init poster, usage/read-only unposted, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("pack-init"');
    expect(cli).toContain('void postPackInitTree("running");');
    expect(cli).toContain('await postPackInitTree("done");\n      process.exit(EXIT.OK);');
    expect(cli).toContain('await postPackInitTree("error");');
    // Usage error stays unposted: poster created after the dir gate.
    expect(cli.indexOf("Usage: ra pack init")).toBeLessThan(cli.indexOf('cliTreePoster("pack-init"'));
    // Read-only pack subcommands never post.
    expect(cli).not.toContain('cliTreePoster("pack-list"');
    expect(cli).not.toContain('cliTreePoster("pack-show"');
    expect(cli).not.toContain('cliTreePoster("pack-validate"');
    expect(cli).not.toContain('cliTreePoster("pack-proof"');
  });

  test("bench-init/bench-smoke labels allowlisted, cwd path never rides (loop 1316Z)", () => {
    const init = cliRunTreeEvent({ command: "bench-init", runId: "bench-init-abc", status: "running" });
    expect(init.id).toBe("cli-bench-init-bench-init-abc");
    expect(init.task).toBe("CLI bench-init");
    const smoke = cliRunTreeEvent({ command: "bench-smoke", runId: "bench-smoke-abc", status: "error" });
    expect(smoke.id).toBe("cli-bench-smoke-bench-smoke-abc");
    expect(smoke.task).toBe("CLI bench-smoke");
    const junk = cliRunTreeEvent({ command: "bench-init /secret/cwd", status: "error" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires bench-init/bench-smoke posters, usage unposted, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("bench-init"');
    expect(cli).toContain('void postBenchInitTree("running");');
    expect(cli).toContain('await postBenchInitTree("done");\n    process.exit(0);');
    expect(cli).toContain('await postBenchInitTree("error");\n      throw e;');
    expect(cli).toContain('cliTreePoster("bench-smoke"');
    expect(cli).toContain('void postBenchSmokeTree("running");');
    expect(cli).toContain('await postBenchSmokeTree(smokeCode === 0 ? "done" : "error");\n    process.exit(smokeCode);');
    expect(cli).toContain('await postBenchSmokeTree("error");\n      throw e;');
    // Usage errors stay unposted: posters created after the --cwd gate.
    expect(cli.indexOf("--cwd needs a directory")).toBeLessThan(cli.indexOf('cliTreePoster("bench-init"'));
  });

  test("mcp-add/mcp-remove labels allowlisted, server name/url never rides (loop 1346Z)", () => {
    const add = cliRunTreeEvent({ command: "mcp-add", runId: "mcp-add-abc", status: "running" });
    expect(add.id).toBe("cli-mcp-add-mcp-add-abc");
    expect(add.task).toBe("CLI mcp-add");
    const rm = cliRunTreeEvent({ command: "mcp-remove", runId: "mcp-remove-abc", status: "error" });
    expect(rm.id).toBe("cli-mcp-remove-mcp-remove-abc");
    expect(rm.task).toBe("CLI mcp-remove");
    const junk = cliRunTreeEvent({ command: "mcp-add secret-server https://secret.example", status: "error" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires mcp-add/mcp-remove posters, usage unposted, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("mcp-add"');
    expect(cli).toContain('void postMcpAddTree("running");');
    expect(cli).toContain('await postMcpAddTree("done");\n      process.exit(0);');
    expect(cli).toContain('await postMcpAddTree("error");\n      process.exit(EXIT.USAGE);');
    expect(cli).toContain('cliTreePoster("mcp-remove"');
    expect(cli).toContain('void postMcpRemoveTree("running");');
    expect(cli).toContain('await postMcpRemoveTree(ok ? "done" : "error");\n    process.exit(ok ? 0 : 1);');
    // Usage errors stay unposted: add poster created after the
    // exactly-one-of --command/--url gate.
    expect(cli.indexOf("give exactly one of --command or --url")).toBeLessThan(cli.indexOf('cliTreePoster("mcp-add"'));
  });

  test("benchmark-run label allowlisted, scenario name/cwd never rides (loop 1446Z)", () => {
    const run = cliRunTreeEvent({ command: "benchmark-run", runId: "benchmark-run-abc", status: "error" });
    expect(run.id).toBe("cli-benchmark-run-benchmark-run-abc");
    expect(run.task).toBe("CLI benchmark-run");
    const junk = cliRunTreeEvent({ command: "benchmark-run secret-scenario /secret/cwd", status: "error" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires benchmark-run poster, bench usage unposted, awaited terminal (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("benchmark-run"');
    expect(cli).toContain('void postBenchmarkRunTree("running");');
    expect(cli).toContain('await postBenchmarkRunTree(benchmarkCode === 0 ? "done" : "error");\n    process.exit(benchmarkCode);');
    expect(cli).toContain('await postBenchmarkRunTree("error");\n      throw e;');
    // Scenario name is passed to the runner only, never to the poster.
    expect(cli).not.toContain('cliTreePoster("benchmark-run", { runId: args');
    // Usage failure stays unposted: poster created after the bench gate.
    expect(cli.indexOf("--suite is required")).toBeLessThan(cli.indexOf('cliTreePoster("benchmark-run"'));
  });

  test("session mutator labels allowlisted, ids/paths never ride (loop 1516Z)", () => {
    for (const verb of ["session-fork", "session-rewind", "session-redo", "session-import", "session-delete"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "error" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-session-id /secret/import.json`, status: "error" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires session mutator posters, usage unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const [verb, name] of [["session-fork", "postSessionForkTree"], ["session-rewind", "postSessionRewindTree"], ["session-redo", "postSessionRedoTree"], ["session-import", "postSessionImportTree"], ["session-delete", "postSessionDeleteTree"]] as const) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).toContain(`void ${name}("running");`);
      // Session id / import path never passed to the poster.
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: target`);
    }
    expect(cli).toContain('await postSessionForkTree("done");\n    process.exit(0);');
    expect(cli).toContain('await postSessionRewindTree("error");\n      process.exit(EXIT.RUNTIME);');
    expect(cli).toContain('await postSessionRedoTree("error"); process.exit(EXIT.RUNTIME);');
    expect(cli).toContain('await postSessionImportTree("done");\n      process.exit(0);');
    expect(cli).toContain('await postSessionDeleteTree(ok ? "done" : "error");\n    process.exit(ok ? 0 : 1);');
    // Usage gates precede poster creation.
    expect(cli.indexOf("--at needs a message index")).toBeLessThan(cli.indexOf('cliTreePoster("session-fork"'));
    expect(cli.indexOf("--to needs a message index")).toBeLessThan(cli.indexOf('cliTreePoster("session-rewind"'));
    expect(cli.indexOf("--from needs claude-code|codex")).toBeLessThan(cli.indexOf('cliTreePoster("session-import"'));
    // Read-only verbs stay unposted.
    expect(cli).not.toContain('cliTreePoster("session-list"');
    expect(cli).not.toContain('cliTreePoster("session-show"');
    expect(cli).not.toContain('cliTreePoster("session-export"');
  });

  test("harness proposal labels allowlisted, ids/paths never ride (loop 1546Z)", () => {
    for (const verb of ["harness-apply-proposal", "harness-revert-proposal"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "error" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-proposal-id /secret/cwd`, status: "error" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires harness proposal posters, usage unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["harness-apply-proposal", "harness-revert-proposal"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      // Proposal id / cwd never passed to the poster.
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: target`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
    }
    expect(cli).toContain('void postHarnessProposalTree("running");');
    expect(cli).toContain('await postHarnessProposalTree("done");\n        process.exit(EXIT.OK);');
    expect(cli).toContain('if (postHarnessProposalTree) await postHarnessProposalTree("error"); if (postHarnessWorkTree) await postHarnessWorkTree("error"); process.exit(e.exitCode);');
    // Usage gate (missing target) precedes poster creation.
    expect(cli.indexOf('sub === "apply-proposal" || sub === "revert-proposal" ? "proposal-id"')).toBeLessThan(cli.indexOf('cliTreePoster("harness-apply-proposal"'));
    // deltas stays unposted residual (read-only).
    expect(cli).not.toContain('cliTreePoster("harness-deltas"');
  });

  test("harness gate/iterate labels allowlisted, ids/paths never ride (loop 1616Z)", () => {
    for (const verb of ["harness-gate", "harness-iterate"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "error" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-profile /secret/cwd`, status: "error" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires harness gate/iterate posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["harness-gate", "harness-iterate"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      // Profile id / --from run id / cwd never passed to the poster.
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: target`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: fromFlag`);
    }
    expect(cli).toContain('void postHarnessWorkTree("running");');
    // Gate verdict non-zero = error terminal, exit code preserved.
    expect(cli).toContain('await postHarnessWorkTree(verdict.exitCode === 0 ? "done" : "error");\n        process.exit(verdict.exitCode);');
    expect(cli).toContain('await postHarnessWorkTree("done");\n        process.exit(EXIT.OK);');
    // Flag/profile validation precedes poster creation (usage unposted).
    expect(cli.indexOf('"ra harness gate: --tolerance needs a number in 0..1"')).toBeLessThan(cli.indexOf('cliTreePoster("harness-gate"'));
    expect(cli.indexOf("unknown profile")).toBeLessThan(cli.indexOf('cliTreePoster("harness-iterate"'));
    // deltas stays unposted residual (read-only).
    expect(cli).not.toContain('cliTreePoster("harness-deltas"');
  });

  test("mcp skills approve/revoke labels allowlisted, names/digest never ride (loop 1646Z)", () => {
    for (const verb of ["mcp-skills-approve", "mcp-skills-revoke"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "error" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-server secret-skill`, status: "error" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires mcp skills posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["mcp-skills-approve", "mcp-skills-revoke"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      // Server/skill names never passed to the poster.
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: name`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: skillName`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
    }
    expect(cli).toContain('if (postMcpSkillTree) void postMcpSkillTree("running");');
    // Revoke no-pin = error terminal, exit code preserved.
    expect(cli).toContain('if (postMcpSkillTree) await postMcpSkillTree(ok ? "done" : "error");\n        process.exit(ok ? 0 : 1);');
    expect(cli).toContain('if (postMcpSkillTree) await postMcpSkillTree("done");\n        process.exit(0);');
    expect(cli).toContain('if (postMcpSkillTree) await postMcpSkillTree("error");\n      process.exit(EXIT.RUNTIME);');
    // Action validation precedes poster creation (usage unposted).
    expect(cli.indexOf("ra mcp skills: usage:")).toBeLessThan(cli.indexOf('cliTreePoster("mcp-skills-approve"'));
    // list/show/files stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("mcp-skills-list"');
  });

  test("mcp auth/tasks labels allowlisted, names/tickets/args never ride (loop 1716Z)", () => {
    for (const verb of ["mcp-auth", "mcp-tasks-start", "mcp-tasks-cancel", "mcp-tasks-collect", "mcp-tasks-forget"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "error" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-server secret-ticket`, status: "error" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires mcp auth/tasks posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["mcp-auth", "mcp-tasks-start", "mcp-tasks-cancel", "mcp-tasks-collect", "mcp-tasks-forget"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      // Server/ticket/operation/env-var names never passed to poster.
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: name`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: target`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: envVar`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
    }
    expect(cli).toContain('if (postMcpTaskTree) void postMcpTaskTree("running");');
    expect(cli).toContain('void postMcpAuthTree("running");');
    // Forget-unknown / collect-not-ready = error terminal, exit preserved.
    expect(cli).toContain('if (postMcpTaskTree) await postMcpTaskTree(ok ? "done" : "error");\n        process.exit(ok ? 0 : 1);');
    expect(cli).toContain('if (postMcpTaskTree) await postMcpTaskTree("error");\n        process.exit(1);');
    expect(cli).toContain('if (postMcpTaskTree) await postMcpTaskTree("error");\n      process.exit(EXIT.RUNTIME);');
    expect(cli).toContain('await postMcpAuthTree("done");\n    process.exit(0);');
    expect(cli).toContain('await postMcpAuthTree("error");\n      throw e;');
    // Usage validation precedes poster creation (usage unposted).
    expect(cli.indexOf("ra mcp tasks: usage:")).toBeLessThan(cli.indexOf('cliTreePoster("mcp-tasks-start"'));
    expect(cli.indexOf("--args must be a JSON object")).toBeLessThan(cli.indexOf('cliTreePoster("mcp-tasks-start"'));
    expect(cli.indexOf("ra mcp auth: --env needs")).toBeLessThan(cli.indexOf('cliTreePoster("mcp-auth"'));
    // status/list read-only stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("mcp-tasks-status"');
    expect(cli).not.toContain('cliTreePoster("mcp-tasks-list"');
  });

  test("skills new/export/remove labels allowlisted, names/paths never ride (loop 1746Z)", () => {
    for (const verb of ["skills-new", "skills-export", "skills-remove"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-skill /secret/dest`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires skills new/export/remove posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["skills-new", "skills-export", "skills-remove"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      // Skill name/dest/path never passed to the poster.
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: name`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: dest`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
    }
    expect(cli).toContain('void postSkillsNew("running");');
    expect(cli).toContain('void postSkillsExport("running");');
    expect(cli).toContain('void postSkillsRemove("running");');
    expect(cli).toContain('await postSkillsNew("done");\n      process.exit(EXIT.OK);');
    expect(cli).toContain('await postSkillsExport("done");\n      process.exit(EXIT.OK);');
    expect(cli).toContain('await postSkillsRemove("done");\n      process.exit(EXIT.OK);');
    // Declined/non-TTY removal = error terminal, exit 2 preserved.
    expect(cli).toContain('await postSkillsRemove("error");\n          process.exit(EXIT.USAGE);');
    expect(cli).toContain('await postSkillsRemove("error");\n      process.exit(EXIT.USAGE);');
    // Usage validation precedes poster creation (usage unposted).
    expect(cli.indexOf("Usage: ra skills new <name>")).toBeLessThan(cli.indexOf('cliTreePoster("skills-new"'));
    expect(cli.indexOf("Usage: ra skills export <name>")).toBeLessThan(cli.indexOf('cliTreePoster("skills-export"'));
    expect(cli.indexOf("Usage: ra skills remove <name>")).toBeLessThan(cli.indexOf('cliTreePoster("skills-remove"'));
    // list/show/run read/print stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("skills-list"');
    expect(cli).not.toContain('cliTreePoster("skills-show"');
    expect(cli).not.toContain('cliTreePoster("skills-run"');
  });

  test("workflow-new/harness-defaults-snapshot labels allowlisted, names/paths never ride (loop 1816Z)", () => {
    for (const verb of ["workflow-new", "harness-defaults-snapshot"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-name /secret/path`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires workflow-new/defaults-snapshot posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["workflow-new", "harness-defaults-snapshot"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: name`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: rationale`);
    }
    expect(cli).toContain('void postWorkflowNew("running");');
    expect(cli).toContain('void postDefaultsSnapshot("running");');
    expect(cli).toContain('await postWorkflowNew("done");\n      process.exit(EXIT.OK);');
    expect(cli).toContain('await postDefaultsSnapshot("done");\n      process.exit(0);');
    expect(cli).toContain('await postWorkflowNew("error");\n        throw e;');
    expect(cli).toContain('await postDefaultsSnapshot("error");\n        throw e;');
    // Usage validation precedes poster creation (usage unposted).
    expect(cli.indexOf("Usage: ra workflow new <name>")).toBeLessThan(cli.indexOf('cliTreePoster("workflow-new"'));
    // Read/check paths stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("workflow-list"');
    expect(cli).not.toContain('cliTreePoster("workflow-validate"');
    expect(cli).not.toContain('cliTreePoster("harness-smoke"');
    expect(cli).not.toContain('cliTreePoster("harness-audit"');
    expect(cli).not.toContain('cliTreePoster("harness-defaults-diff"');
  });

  test("agents-new/config-edit labels allowlisted, names/keys/values never ride (loop 1846Z)", () => {
    for (const verb of ["agents-new", "config-edit"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-name secret-key=secret-value`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires agents-new/config-edit posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["agents-new", "config-edit"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: name`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: configPositional`);
    }
    expect(cli).toContain('void postAgentsNew("running");');
    expect(cli).toContain('await postAgentsNew("done");\n        process.exit(0);');
    expect(cli).toContain('await postAgentsNew("error");\n          throw e;');
    // Usage validation precedes poster creation (usage unposted).
    expect(cli.indexOf("Usage: ra agents new <name>")).toBeLessThan(cli.indexOf('cliTreePoster("agents-new"'));
    // Config poster gated on edit shape; terminal mirrors exit code.
    expect(cli).toContain('configPositional[0] === "edit"');
    expect(cli).toContain('await postConfigEdit(result.code === EXIT.OK ? "done" : "error");');
    // Read-only paths stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("agents-list"');
    expect(cli).not.toContain('cliTreePoster("config-show"');
    expect(cli).not.toContain('cliTreePoster("config-validate"');
  });

  test("doctor-fix/security-scan-history labels allowlisted, category/cwd never ride (loop 1916Z)", () => {
    for (const verb of ["doctor-fix", "security-scan-history"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-category /secret/cwd`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires doctor-fix/security-scan-history posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["doctor-fix", "security-scan-history"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: category`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: flagValue`);
    }
    // Doctor poster gated on --fix; plain doctor read-only unposted.
    expect(cli).toContain('args.includes("--fix") ? cliTreePoster("doctor-fix"');
    expect(cli).toContain('await postDoctorFix(doctorCode === EXIT.OK ? "done" : "error");');
    expect(cli).toContain('await postDoctorFix("error");\n    throw e;');
    // Usage validation precedes poster creation (usage unposted).
    expect(cli.indexOf("unknown --category")).toBeLessThan(cli.indexOf('cliTreePoster("doctor-fix"'));
    expect(cli.indexOf("unknown subcommand")).toBeLessThan(cli.indexOf('cliTreePoster("security-scan-history"'));
    // Scan terminal mirrors suspected>0 exit contract.
    expect(cli).toContain('await postSecurityScan(report.suspected > 0 ? "error" : "done");');
    // Read-only paths stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("doctor"');
    expect(cli).not.toContain('cliTreePoster("completions"');
    expect(cli).not.toContain('cliTreePoster("selfcheck"');
  });

  test("bench-manifest-dry-run/bench-protocol-dry-run labels allowlisted, paths/model/arms never ride (loop 2016Z)", () => {
    for (const verb of ["bench-manifest-dry-run", "bench-protocol-dry-run"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-model /secret/task.json generic,bare`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires bench dry-run posters, dry-run-gated, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["bench-manifest-dry-run", "bench-protocol-dry-run"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: taskFile`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: flagValue`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { model:`);
    }
    // Manifest poster only inside dry-run branch, after --live/subcommand/--task-file validation.
    expect(cli.indexOf("live headless runs are not authorized")).toBeLessThan(cli.indexOf('cliTreePoster("bench-manifest-dry-run"'));
    expect(cli.indexOf("--task-file <path> is required")).toBeLessThan(cli.indexOf('cliTreePoster("bench-manifest-dry-run"'));
    expect(cli).toContain('await postManifestDryRun(result.manifestErrors.length ? "error" : "done");');
    expect(cli).toContain('if (postManifestDryRun) await postManifestDryRun("error");');
    // Protocol poster dry-run-gated, after --live/subcommand/arm validation; plan unposted.
    expect(cli).toContain('if (psub === "dry-run") {\n        postProtocolDryRun = cliTreePoster("bench-protocol-dry-run"');
    expect(cli.indexOf("live protocol runs are not authorized")).toBeLessThan(cli.indexOf('cliTreePoster("bench-protocol-dry-run"'));
    expect(cli.indexOf("unknown arm")).toBeLessThan(cli.indexOf('cliTreePoster("bench-protocol-dry-run"'));
    expect(cli).toContain('if (postProtocolDryRun) await postProtocolDryRun("done");');
    expect(cli).toContain('if (postProtocolDryRun) await postProtocolDryRun("error");');
    // Read-only forms stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("bench-manifest-show"');
    expect(cli).not.toContain('cliTreePoster("bench-manifest-validate"');
    expect(cli).not.toContain('cliTreePoster("bench-manifest-atif"');
    expect(cli).not.toContain('cliTreePoster("bench-protocol-plan"');
  });

  test("trust/trust-remove/auth-login labels allowlisted, dir/provider/env never ride (loop 2046Z)", () => {
    for (const verb of ["trust", "trust-remove", "auth-login"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} /secret/dir secret-provider SECRET_KEY`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires trust/auth-login posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["trust", "trust-remove", "auth-login"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: dir`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: provider`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { model:`);
    }
    // Trust poster after --list read-only exit; auth poster after provider validation.
    expect(cli.indexOf('args.includes("--list")')).toBeLessThan(cli.indexOf('cliTreePoster("trust-remove"'));
    expect(cli.indexOf("needs a provider name")).toBeLessThan(cli.indexOf('cliTreePoster("auth-login"'));
    expect(cli).toContain('await postTrust("done");');
    expect(cli).toContain('await postTrust("error");');
    expect(cli).toContain('await postAuthLogin("done");');
    expect(cli).toContain('await postAuthLogin("error");');
    // Read-only forms stay unposted residual.
    expect(cli).not.toContain('cliTreePoster("trust-list"');
    expect(cli).not.toContain('cliTreePoster("auth-list"');
  });

  test("github-install/export labels allowlisted, paths/content never ride (loop 2116Z)", () => {
    for (const verb of ["github-install", "export"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} /secret/dir secret-out`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires github-install/export posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["github-install", "export"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: dir`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: out`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { model:`);
    }
    // Posters after flag validation; export poster only when --out present.
    expect(cli.indexOf('usage: "ra github install [--cwd DIR] [--force]"')).toBeLessThan(cli.indexOf('cliTreePoster("github-install"'));
    expect(cli.indexOf('usage: "ra export [--cwd DIR] [--out FILE]"')).toBeLessThan(cli.indexOf('cliTreePoster("export"'));
    expect(cli).toContain('const postExport = out ? cliTreePoster("export"');
    expect(cli).toContain('await postGithubInstall("done");');
    expect(cli).toContain('await postGithubInstall("error");');
    expect(cli).toContain('await postExport("done");');
    expect(cli).toContain('await postExport("error");');
    // Legion run/pilot already emitTree — no duplicate one-shot poster.
    expect(cli).not.toContain('cliTreePoster("legion-run"');
    expect(cli).not.toContain('cliTreePoster("legion-pilot"');
  });

  test("plugins-import/plugins-remove/lang labels allowlisted, names/codes never ride (loop 2146Z)", () => {
    for (const verb of ["plugins-import", "plugins-remove", "lang"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-plugin pt-BR`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires plugins/lang posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["plugins-import", "plugins-remove", "lang"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: rest`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: args`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { model:`);
    }
    // Posters after validation: lang after supported-code match,
    // plugins only for import/remove with a name present.
    expect(cli.indexOf("const match = SUPPORTED.find")).toBeLessThan(cli.indexOf('cliTreePoster("lang"'));
    expect(cli).toContain('const pluginsWork = (rest[0] === "import" || rest[0] === "remove")');
    expect(cli.indexOf('usage: "ra plugins [import <name>')).toBeLessThan(cli.indexOf('cliTreePoster("plugins-import"'));
    expect(cli).toContain('await postLang("done");');
    expect(cli).toContain('await postLang("error");');
    expect(cli).toContain('await postPlugins(result.code === 0 ? "done" : "error");');
    expect(cli).toContain('await postPlugins("error");');
    // Read-only forms stay unposted.
    expect(cli).not.toContain('cliTreePoster("plugins-list"');
    expect(cli).not.toContain('cliTreePoster("plugins-verify"');
  });

  test("catalog/sessions-kill/sessions-switch labels allowlisted, ids never ride (loop 2216Z)", () => {
    for (const verb of ["catalog", "sessions-kill", "sessions-switch"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-session-id`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires catalog/sessions posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["catalog", "sessions-kill", "sessions-switch"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: killId`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { runId: switchId`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { model:`);
    }
    expect(cli.indexOf('usage: "ra catalog [--json]"')).toBeLessThan(cli.indexOf('cliTreePoster("catalog"'));
    expect(cli.indexOf("SESSIONS_USAGE")).toBeLessThan(cli.indexOf('cliTreePoster("sessions-kill"'));
    expect(cli).toContain('await postCatalog("done");');
    expect(cli).toContain('await postCatalog("error");');
    expect(cli).toContain('await postKill(ok ? "done" : "error");');
    expect(cli).toContain('await postSwitch(session ? "done" : "error");');
    // Read-only forms stay unposted.
    expect(cli).not.toContain('cliTreePoster("sessions-list"');
    expect(cli).not.toContain('cliTreePoster("external-bar"');
  });

  test("ping/models/which labels allowlisted, hosts never ride (loop 2246Z)", () => {
    for (const verb of ["ping", "models", "which"]) {
      const run = cliRunTreeEvent({ command: verb, runId: `${verb}-abc`, status: "done" });
      expect(run.id).toBe(`cli-${verb}-${verb}-abc`);
      expect(run.task).toBe(`CLI ${verb}`);
      const junk = cliRunTreeEvent({ command: `${verb} secret-host`, status: "done" });
      expect(junk.id).toBe("cli-run-run");
      expect(JSON.stringify(junk)).not.toContain("secret");
    }
  });

  test("cli.ts wires ping/models/which posters, validation unposted, awaited terminals (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    for (const verb of ["ping", "models", "which"]) {
      expect(cli).toContain(`cliTreePoster("${verb}"`);
      expect(cli).not.toContain(`cliTreePoster("${verb}", { model:`);
      expect(cli.indexOf(`usage: "ra ${verb}"`)).toBeLessThan(cli.indexOf(`cliTreePoster("${verb}"`));
    }
    expect(cli).toContain('await postPing("done");');
    expect(cli).toContain('await postPing("error");');
    expect(cli).toContain('await postModels("done");');
    expect(cli).toContain('await postModels("error");');
    expect(cli).toContain('await postWhich("done");');
    expect(cli).toContain('await postWhich("error");');
    // Read-only forms stay unposted.
    expect(cli).not.toContain('cliTreePoster("verify"');
    expect(cli).not.toContain('cliTreePoster("intelligence"');
  });

  test("experience-export label allowlisted, out path never rides (loop 2316Z)", () => {
    const run = cliRunTreeEvent({ command: "experience-export", runId: "experience-export-abc", status: "done" });
    expect(run.id).toBe("cli-experience-export-experience-export-abc");
    expect(run.task).toBe("CLI experience-export");
    const junk = cliRunTreeEvent({ command: "experience-export /secret/out.jsonl", status: "done" });
    expect(junk.id).toBe("cli-run-run");
    expect(JSON.stringify(junk)).not.toContain("secret");
  });

  test("cli.ts wires experience-export poster on strict shape only (source pin)", () => {
    const cli = readFileSync(join(import.meta.dir, "../src/cli.ts"), "utf-8");
    expect(cli).toContain('cliTreePoster("experience-export"');
    expect(cli).not.toContain('cliTreePoster("experience-export", { model:');
    // Shape gate precedes poster creation; terminal mirrors exit code, awaited.
    expect(cli.indexOf("exportOutShape = ok && training && out")).toBeLessThan(cli.indexOf('cliTreePoster("experience-export"'));
    expect(cli).toContain('await postExperienceExport(result.code === EXIT.OK ? "done" : "error");');
    // Read-only forms stay unposted.
    expect(cli).not.toContain('cliTreePoster("experience-list"');
    expect(cli).not.toContain('cliTreePoster("experience-search"');
  });
});
