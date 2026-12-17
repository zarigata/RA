// tests/board-plain-promptup-changes.test.ts — P9 loop: starter
// PromptUp what-changed list in plain words. The list used to render
// the raw change kind slug ("done-when:", "project-skipped:") and the
// raw why sentence (AGENTS.md/RA.md names, "the agent", quoted project
// rules / skipped reasons that can carry paths). Server now precomputes
// plainChanges ({label, why}); starter renders those only; raw changes
// stay in the payload for advanced/API consumers. Mocked lane only —
// no model, no paid API.

import { describe, expect, test } from "bun:test";
import { plainPromptUpChange, PLAIN_PROMPTUP_WHY_CAP } from "../src/server/plain-words.ts";
import {
  AgentTreeStore,
  buildBoardState,
  handlePromptUpApi,
  renderBoard,
} from "../src/server/web.ts";

const HOME = "/home/nicholas";

// Every kind promptup.ts emits (grep-pinned list, 2026-12-14).
const KNOWN_KINDS = [
  "none", "tighten", "goal", "context", "requirements", "constraints",
  "open-questions", "done-when", "preserve-code", "structure", "language",
  "polish", "project-memory", "project-conflict", "project-redacted",
  "project-skipped", "project-truncated",
];

describe("plainPromptUpChange labels", () => {
  test("every known kind gets a hand plain label, never the slug", () => {
    for (const kind of KNOWN_KINDS) {
      const plain = plainPromptUpChange(kind, "Because reasons.", HOME);
      expect(plain.label.length, kind).toBeGreaterThan(3);
      if (kind.includes("-")) expect(plain.label, kind).not.toContain(kind);
      expect(plain.label, kind).not.toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
    expect(plainPromptUpChange("done-when", "x", HOME).label).toBe("How FeverBug knows it is done");
    expect(plainPromptUpChange("preserve-code", "x", HOME).label).toBe("Your code kept exactly");
    expect(plainPromptUpChange("project-skipped", "x", HOME).label).toBe("Saved rules not used");
  });

  test("unknown/hostile/non-string kinds fall back to a fixed label", () => {
    for (const kind of ["evil-kind", "/home/nicholas/.env", "<script>alert(1)</script>", "", null, undefined, 42, {}]) {
      const plain = plainPromptUpChange(kind, "Because reasons.", HOME);
      expect(plain.label).toBe("Wording improved");
    }
  });
});

describe("plainPromptUpChange why sentences", () => {
  test("agent/brief/project-file jargon becomes plain words", () => {
    const a = plainPromptUpChange(
      "done-when",
      "Added a 'Done when' section so the agent knows when to stop and how to check its own work.",
      HOME,
    );
    expect(a.why).toBe("Added a 'Done when' section so FeverBug knows when to stop and how to check its own work.");

    const b = plainPromptUpChange(
      "project-memory",
      "Added from your project's AGENTS.md: \"keep it simple\" — delete any line you don't want before sending.",
      HOME,
    );
    expect(b.why).toContain("your project's saved rules");
    expect(b.why).not.toContain("AGENTS.md");
    expect(b.why).toContain("keep it simple");

    const c = plainPromptUpChange(
      "project-truncated",
      "Your RA.md is long, so PromptUp read a capped amount and folded in at most 12 rules — the rest was left out openly, not silently.",
      HOME,
    );
    expect(c.why).not.toContain("RA.md");
    expect(c.why).not.toContain("capped");
    expect(c.why).not.toContain("folded");
    expect(c.why).toContain("12 rules");
  });

  const hostile: Array<[string, string, string[]]> = [
    ["project-skipped", "Found your project's AGENTS.md but didn't use it: unreadable /home/nicholas/.env. Your prompt was improved without it.",
      ["nicholas", ".env", "/home", "AGENTS.md"]],
    ["project-conflict", "Left out a rule from your project's RA.md (\"deploy with the key in /srv/app/id_rsa\") because your own words say otherwise — your words win.",
      ["id_rsa", "/srv", "RA.md"]],
    ["polish", "Polished using https://files.example/x?sig=abc123secret&exp=999 as a guide.",
      ["sig=", "abc123secret", "/x?"]],
    ["structure", "Kept C:\\Users\\nicholas\\secret-project\\notes.txt word-for-word under 'Context'.",
      ["nicholas", "secret-project", "C:\\"]],
  ];
  for (const [kind, why, forbidden] of hostile) {
    test(`hostile why (${kind}) leaks nothing raw`, () => {
      const plain = plainPromptUpChange(kind, why, HOME);
      for (const f of forbidden) expect(plain.why).not.toContain(f);
      expect(plain.why.length).toBeGreaterThan(10);
    });
  }

  test("private-file mention is flagged for the starter warning", () => {
    const plain = plainPromptUpChange("project-skipped", "Could not read /home/nicholas/.env today.", HOME);
    expect(plain.privateFile).toBe(true);
    expect(plain.why).toContain("a private file");
    const clean = plainPromptUpChange("goal", "Opened with a clear goal line.", HOME);
    expect(clean.privateFile).toBeUndefined();
  });

  test("empty/non-string/huge/control why stays honest and capped", () => {
    for (const why of ["", "   ", null, undefined, 7]) {
      expect(plainPromptUpChange("goal", why, HOME).why)
        .toBe("FeverBug tidied the wording without changing what you asked for.");
    }
    const huge = plainPromptUpChange("goal", "word ".repeat(500), HOME);
    expect(huge.why.length).toBeLessThanOrEqual(PLAIN_PROMPTUP_WHY_CAP);
    expect(huge.why.endsWith("…")).toBe(true);
    const ctrl = plainPromptUpChange("goal", "line\u0000one\u001btwo", HOME);
    expect(ctrl.why).not.toMatch(/[\u0000-\u001f\u007f]/);
  });
});

describe("POST /api/promptup plainChanges", () => {
  const req = (prompt: string) => new Request("http://127.0.0.1/api/promptup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
  });

  test("raw changes kept for advanced/API, plainChanges added for starter", async () => {
    const r = await handlePromptUpApi(req("make a bakery site"), {
      loadPromptUpModule: async () => ({
        promptUpLocal: (prompt: string) => ({
          original: prompt,
          improved: "Goal: a bakery site.",
          changes: [
            { kind: "done-when", why: "Added a section so the agent knows when to stop." },
            { kind: "project-skipped", why: "Found your project's AGENTS.md but didn't use it: unreadable /home/nicholas/.env." },
            { kind: "mystery-kind", why: "Something changed." },
          ],
          source: "local-rules",
        }),
      }),
    });
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.changes[0].kind).toBe("done-when");
    expect(body.changes[1].why).toContain("AGENTS.md");
    expect(body.plainChanges).toHaveLength(3);
    expect(body.plainChanges[0]).toEqual({
      label: "How FeverBug knows it is done",
      why: "Added a section so FeverBug knows when to stop.",
    });
    expect(body.plainChanges[1].label).toBe("Saved rules not used");
    expect(body.plainChanges[1].why).not.toContain("AGENTS.md");
    expect(body.plainChanges[1].why).not.toContain("nicholas");
    expect(body.plainChanges[1].privateFile).toBe(true);
    expect(body.plainChanges[2].label).toBe("Wording improved");
  });

  test("no changes: plainChanges is an honest empty list", async () => {
    const r = await handlePromptUpApi(req("already clear"), {
      loadPromptUpModule: async () => ({
        promptUpLocal: (prompt: string) => ({ original: prompt, improved: prompt, changes: [], source: "local-rules" }),
      }),
    });
    const body = await r.json();
    expect(body.plainChanges).toEqual([]);
  });
});

describe("starter client renders plainChanges only", () => {
  const html = renderBoard(buildBoardState(new AgentTreeStore(), Date.now(), "/tmp"));
  const start = html.indexOf("async function runPromptUp()");
  const slice = html.slice(start, html.indexOf("document.getElementById('promptup-accept')", start));

  test("slice exists and reads plainChanges label/why", () => {
    expect(start).toBeGreaterThan(-1);
    expect(slice).toContain("body.plainChanges");
    expect(slice).toContain("c.label");
    expect(slice).toContain("c.why");
    expect(slice).toContain("private file");
  });

  test("raw kind/why never rendered in starter", () => {
    expect(slice).not.toContain("body.changes");
    expect(slice).not.toContain("c.kind");
  });
});
