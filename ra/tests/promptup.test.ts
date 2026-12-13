// PromptUp golden cases (ROADMAP P9.5): vague asks become structured
// briefs, concrete details survive verbatim, structured prompts are only
// lightly touched, polish can never lose detail or throw, and a second
// pass never keeps growing the prompt.

import { describe, expect, test } from "bun:test";
import { promptUp, promptUpLocal } from "../src/promptup.ts";

const sections = (s: string) => (s.match(/^## /gm) ?? []).length;
const occurrences = (s: string, needle: string) => s.split(needle).length - 1;

const CORPUS = [
  "make a todo app with login and dark mode it should save stuff and look nice on mobile",
  "hey please can you fix the login button it does nothing when i click it on Safari, it worked yesterday and dont break the signup flow",
  "i want a website for my bakery where people can order cakes online and pay with card and it needs to work on phones",
  "the search is super slow when there are lots of products, make it faster without breaking the filters in src/search.ts",
  "clean up src/api.ts it is a mess and split the big functions but dont change behaviour",
  "explain how JWT refresh tokens work and when i should use them",
  "add tests for the checkout flow in src/checkout.ts and cover card declined and empty cart",
  "design a landing page for my coffee shop with a big hero and menu section",
  "add dark mode",
  "fix it",
  "build an app",
  "cria um aplicativo de tarefas com login e modo escuro e salva tudo no celular",
  "we use React and the app is in src/App.tsx, add a settings page where users can change their name and only admins can delete accounts, keep the existing header",
  "make the header sticky and add a search box, it should filter the 1,000 products by name and show results in under 200ms",
];

describe("promptUpLocal — vague asks become briefs", () => {
  test("golden: vague build ask", () => {
    const r = promptUpLocal(CORPUS[0]!);
    expect(r.source).toBe("local-rules");
    expect(r.original).toBe(CORPUS[0]);
    expect(r.improved).toContain("## Goal\nMake a todo app with login and dark mode.");
    expect(r.improved).toContain("## Requirements\n1. It should save stuff.\n2. Look nice on mobile.");
    expect(r.improved).toContain("## Done when");
    expect(r.improved).toContain("mobile-sized screen");
    expect(r.improved).toContain("Saved data is still there after a reload or restart.");
    // No constraints were stated, so none are invented.
    expect(r.improved).not.toContain("## Constraints");
    expect(r.changes.length).toBeGreaterThan(0);
    expect(r.changes.map((c) => c.kind)).toContain("done-when");
  });

  test("golden: bug report keeps symptom, regression clue, and limit", () => {
    const r = promptUpLocal(CORPUS[1]!);
    expect(r.improved).toContain("## Goal\nFix the login button.");
    expect(r.improved).toContain("## Context");
    expect(r.improved).toContain("It does nothing when I click it on Safari.");
    expect(r.improved).toContain("It worked yesterday.");
    expect(r.improved).toContain("## Constraints\n- Don't break the signup flow.");
    expect(r.improved).toContain("regression test");
    expect(r.improved).not.toContain("hey");
    expect(r.improved).not.toContain("please can you");
  });

  test("golden: 'I want a website…' gets a Build goal and tailored done-when", () => {
    const r = promptUpLocal(CORPUS[2]!);
    expect(r.improved).toContain("## Goal\nBuild a website for my bakery where people can order cakes online and pay with card.");
    expect(r.improved).toContain("1. It needs to work on phones.");
    expect(r.improved).toContain("payment/checkout flow completes");
    expect(r.improved).toContain("mobile-sized screen");
  });

  test("problem + imperative: imperative is the goal, problem is context, no duplication", () => {
    const r = promptUpLocal(CORPUS[3]!);
    expect(r.improved).toContain("## Goal\nMake it faster.");
    expect(r.improved).toContain("## Context\n- The search is super slow when there are lots of products.");
    expect(r.improved).toContain("## Constraints\n- Without breaking the filters in src/search.ts.");
    expect(occurrences(r.improved, "super slow")).toBe(1);
  });

  test("golden: refactor ask states behaviour must not change", () => {
    const r = promptUpLocal(CORPUS[4]!);
    expect(r.improved).toContain("## Goal\nClean up src/api.ts.");
    expect(r.improved).toContain("Split the big functions.");
    expect(r.improved).toContain("Don't change behaviour.");
    expect(r.improved).toContain("Behaviour is unchanged");
    expect(r.improved).toContain("Existing tests pass before and after");
  });

  test("explain ask: example criterion, explanation-only constraint", () => {
    const r = promptUpLocal(CORPUS[5]!);
    expect(r.improved).toContain("## Goal\nExplain how JWT refresh tokens work.");
    expect(r.improved).toContain("When I should use them.");
    expect(r.improved).toContain("don't change any code");
    expect(r.improved).toContain("at least one concrete example");
  });

  test("test ask is a test task, not a build", () => {
    const r = promptUpLocal(CORPUS[6]!);
    expect(r.improved).toContain("## Goal\nAdd tests for the checkout flow in src/checkout.ts.");
    expect(r.improved).toContain("Cover card declined and empty cart.");
    expect(r.improved).toContain("no flakiness");
  });

  test("design ask gets a buildable-design finish line", () => {
    const r = promptUpLocal(CORPUS[7]!);
    expect(r.improved).toContain("## Goal\nDesign a landing page for my coffee shop");
    expect(r.improved).toContain("clear enough to build from");
    expect(r.improved).toContain("mobile and desktop");
  });

  test("context-first prompt: stack is context, imperative is goal", () => {
    const r = promptUpLocal(CORPUS[12]!);
    expect(r.improved).toContain("## Goal\nAdd a settings page where users can change their name.");
    expect(r.improved).toContain("## Context\n- We use React and the app is in src/App.tsx.");
    expect(r.improved).toContain("Only admins can delete accounts.");
    expect(r.improved).toContain("## Constraints\n- Keep the existing header.");
  });

  test("noun lists are not split into fake requirements", () => {
    const r = promptUpLocal("make an app with login and dark mode and notifications");
    expect(r.improved).toContain("login and dark mode and notifications");
    expect(r.improved).not.toContain("## Requirements");
  });

  test("short concrete ask is not interrogated", () => {
    const r = promptUpLocal("add dark mode");
    expect(r.improved).toContain("## Goal\nAdd dark mode.");
    expect(r.improved).not.toContain("Open questions");
    expect(r.improved).toContain("## Done when");
  });

  test("ultra-vague asks flag open questions instead of inventing detail", () => {
    const fix = promptUpLocal("fix it");
    expect(fix.improved).toContain("## Open questions");
    expect(fix.improved).toContain("What exactly is broken");
    expect(fix.changes.map((c) => c.kind)).toContain("open-questions");

    const build = promptUpLocal("build an app");
    expect(build.improved).toContain("## Open questions");
    expect(build.improved).toContain("What should it do, and who is it for?");
  });

  test("never invents budgets or deadlines", () => {
    for (const prompt of CORPUS) {
      const r = promptUpLocal(prompt);
      expect(r.improved).not.toMatch(/deadline|by (?:monday|tuesday|wednesday|thursday|friday)|within \d+ (?:days|weeks|hours)|\$\d/);
    }
  });

  test("changes teach in plain language and are non-empty whenever text changes", () => {
    for (const prompt of CORPUS) {
      const r = promptUpLocal(prompt);
      if (r.improved !== r.original) expect(r.changes.length).toBeGreaterThan(0);
      for (const c of r.changes) {
        expect(c.kind.length).toBeGreaterThan(0);
        expect(c.why.length).toBeGreaterThan(20);
      }
    }
  });
});

describe("promptUpLocal — concrete details survive verbatim", () => {
  test("quoted strings, numbers, money, and paths", () => {
    const r = promptUpLocal(
      'add a +50 card and a Black Hole card to the game in src/cards.ts, the label should say "OVERDRAWN!" and cost $4.99 in the shop',
    );
    expect(r.improved).toContain("+50");
    expect(r.improved).toContain("Black Hole");
    expect(r.improved).toContain("src/cards.ts");
    expect(r.improved).toContain('"OVERDRAWN!"');
    expect(r.improved).toContain("$4.99");
  });

  test("quoted text containing commas and 'and' is never split", () => {
    const r = promptUpLocal('change the button label to "Save and continue, please" and make it green');
    expect(r.improved).toContain('"Save and continue, please"');
  });

  test("numbers with separators, units, percents, and versions", () => {
    const r = promptUpLocal(
      "make the list in src/list.tsx load 1,000 rows in under 200ms and show 85% zoom on version 1.2.3",
    );
    for (const token of ["src/list.tsx", "1,000", "200ms", "85%", "1.2.3"]) {
      expect(r.improved).toContain(token);
    }
  });

  test("home and relative paths, URLs, and inline code", () => {
    const r = promptUpLocal(
      "update ~/workspace/app/config.json and ./src/index.ts so `fetchUser()` calls https://api.example.com/v2/users",
    );
    for (const token of ["~/workspace/app/config.json", "./src/index.ts", "`fetchUser()`", "https://api.example.com/v2/users"]) {
      expect(r.improved).toContain(token);
    }
  });

  test("fenced code blocks are preserved byte-for-byte", () => {
    const code = "```ts\nconst x = a && b; // keep   spacing\nthrow new Error(\"boom, and bust\");\n```";
    const r = promptUpLocal(`the app crashes when i open settings on Android 14, here is the error ${code} please fix it`);
    expect(r.improved).toContain(code);
    expect(r.improved).toContain("Android 14");
    expect(r.changes.map((c) => c.kind)).toContain("preserve-code");
  });

  test("names keep their spelling and capitalisation", () => {
    const r = promptUpLocal("add a profile page for Torbahead and Mr. V in Zaryville and show their cake count");
    expect(r.improved).toContain("Torbahead");
    expect(r.improved).toContain("Mr. V");
    expect(r.improved).toContain("Zaryville");
  });
});

describe("promptUpLocal — already-structured prompts", () => {
  const good = [
    "## Goal",
    "Add a settings page.",
    "",
    "## Requirements",
    "1. Users can change their name.",
    "2. Only admins can delete accounts.",
    "",
    "## Done when",
    "- The page works and tests pass.",
  ].join("\n");

  test("already-good prompt is returned untouched, with an explanation", () => {
    const r = promptUpLocal(good);
    expect(r.improved).toBe(good);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]!.kind).toBe("none");
  });

  test("structured but missing Done-when: only that section is added", () => {
    const input = "## Goal\nAdd a settings page.\n\n## Requirements\n1. Users can change their name.";
    const r = promptUpLocal(input);
    expect(r.improved.startsWith(input)).toBe(true);
    expect(r.improved).toContain("## Done when");
    expect(sections(r.improved)).toBe(sections(input) + 1);
    expect(r.changes.map((c) => c.kind)).toEqual(["done-when"]);
  });

  test("bulleted prompt keeps its bullets and gains a finish line", () => {
    const input = "Fix the checkout:\n- card payments fail\n- the total is wrong\n- keep the receipt email";
    const r = promptUpLocal(input);
    expect(r.improved.startsWith(input)).toBe(true);
    expect(r.improved).toContain("## Done when");
    expect(r.improved).toContain("regression test");
  });

  test("inline 'Goal:' / 'Requirements:' labels count as structure", () => {
    const input = "Goal: ship the settings page\nRequirements: it works on mobile";
    const r = promptUpLocal(input);
    expect(r.improved.startsWith(input)).toBe(true);
    expect(r.improved).toContain("## Done when");
    expect(sections(r.improved)).toBe(1);
  });

  test("'Acceptance criteria:' counts as a finish line", () => {
    const input = "## Goal\nShip it.\n\nAcceptance criteria:\n- It works.";
    const r = promptUpLocal(input);
    expect(r.improved).toBe(input);
  });

  test("excess blank lines are tidied, wording untouched", () => {
    const input = "## Goal\nShip it.\n\n\n\n## Done when\n- It works.   ";
    const r = promptUpLocal(input);
    expect(r.improved).toBe("## Goal\nShip it.\n\n## Done when\n- It works.");
    expect(r.changes.map((c) => c.kind)).toContain("tighten");
  });
});

describe("promptUpLocal — edge cases", () => {
  test("empty prompt: improved === original, explained", () => {
    const r = promptUpLocal("");
    expect(r.improved).toBe("");
    expect(r.original).toBe("");
    expect(r.changes[0]!.why).toContain("Nothing to improve");
  });

  test("whitespace-only prompt: improved === original exactly", () => {
    const r = promptUpLocal("   \n\t  ");
    expect(r.improved).toBe("   \n\t  ");
    expect(r.changes.length).toBeGreaterThan(0);
  });

  test("improved === original only when there is nothing to do", () => {
    for (const prompt of CORPUS) {
      expect(promptUpLocal(prompt).improved).not.toBe(prompt);
    }
  });

  test("huge prompt (>20000 chars) works and keeps the tail verbatim", () => {
    const filler = "the quick brown fox jumps over the lazy dog near the river bank. ".repeat(400);
    const prompt = `fix the rendering bug in src/render.ts ${filler}TAIL-MARKER-42`;
    expect(prompt.length).toBeGreaterThan(20000);
    const started = Date.now();
    const r = promptUpLocal(prompt);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r.improved).toContain("TAIL-MARKER-42");
    expect(r.improved).toContain("src/render.ts");
    expect(r.improved).toContain("## Done when");
    // Second pass is a fixed point, not another layer of scaffolding.
    expect(promptUpLocal(r.improved).improved).toBe(r.improved);
  });

  test("many separate asks fall back to verbatim context, losing nothing", () => {
    const asks = Array.from({ length: 60 }, (_, i) => `add feature number ${i} to the dashboard`).join(" and ");
    const r = promptUpLocal(asks);
    expect(r.improved).toContain("feature number 59");
    expect(r.improved).toContain("## Done when");
    expect(promptUpLocal(r.improved).improved).toBe(r.improved);
  });

  test("idempotent across the corpus: second pass adds no sections, changes nothing", () => {
    for (const prompt of CORPUS) {
      const once = promptUpLocal(prompt);
      const twice = promptUpLocal(once.improved);
      expect(twice.improved).toBe(once.improved);
      expect(sections(twice.improved)).toBe(sections(once.improved));
    }
  });

  test("deterministic: same input, same output", () => {
    for (const prompt of CORPUS) {
      expect(promptUpLocal(prompt)).toEqual(promptUpLocal(prompt));
    }
  });
});

describe("promptUpLocal — non-English prompts", () => {
  test("Portuguese keeps its words and gets Portuguese headings", () => {
    const r = promptUpLocal("cria um aplicativo de tarefas com login e modo escuro e salva tudo no celular");
    expect(r.improved).toContain("## Objetivo");
    expect(r.improved).toContain("Cria um aplicativo de tarefas com login e modo escuro.");
    expect(r.improved).toContain("## Requisitos\n1. Salva tudo no celular.");
    expect(r.improved).toContain("## Pronto quando");
    expect(promptUpLocal(r.improved).improved).toBe(r.improved);
  });

  test("Spanish keeps its words and gets Spanish headings", () => {
    const r = promptUpLocal("quiero una aplicación para guardar notas con una pantalla simple y guarda todo en el teléfono");
    expect(r.improved).toContain("## Objetivo");
    expect(r.improved).toContain("aplicación para guardar notas");
    expect(r.improved).toContain("## Listo cuando");
  });

  test("non-Latin script passes through untouched rather than being guessed at", () => {
    const prompt = "请帮我做一个待办事项应用，带登录和深色模式";
    const r = promptUpLocal(prompt);
    expect(r.improved).toBe(prompt);
    expect(r.changes[0]!.why).toContain("exactly as-is");
  });
});

describe("promptUp — small-model polish", () => {
  const vague = CORPUS[0]!;

  test("no polish injected: local result, source labelled", async () => {
    const r = await promptUp(vague);
    expect(r.source).toBe("local-rules");
    expect(r).toEqual(promptUpLocal(vague));
  });

  test("polish success: polished text wins, polish step is explained", async () => {
    let seenDraft = "";
    const r = await promptUp(vague, {
      polish: async (draft) => {
        seenDraft = draft;
        return draft.replace("Make a todo app", "Build a polished todo app");
      },
    });
    expect(seenDraft).toContain("## Goal");
    expect(seenDraft).toContain("## Done when");
    expect(r.source).toBe("small-model");
    expect(r.improved).toContain("Build a polished todo app");
    expect(r.changes[r.changes.length - 1]!.kind).toBe("polish");
    expect(r.original).toBe(vague);
  });

  test("polish throwing falls back to local and never throws", async () => {
    const r = await promptUp(vague, {
      polish: async () => {
        throw new Error("provider down");
      },
    });
    expect(r.source).toBe("local-rules");
    expect(r.improved).toBe(promptUpLocal(vague).improved);
  });

  test("polish returning empty or whitespace falls back", async () => {
    for (const out of ["", "   \n  "]) {
      const r = await promptUp(vague, { polish: async () => out });
      expect(r.source).toBe("local-rules");
      expect(r.improved).toBe(promptUpLocal(vague).improved);
    }
  });

  test("garbage polish falls back: refusal, preamble, placeholder, echo, undo", async () => {
    const local = promptUpLocal(vague);
    const garbage = [
      "Sorry, I can't help with that.",
      "As an AI language model, here is a rewritten prompt for you to use in your project today.",
      "## Goal\n[insert your goal here]\n\n## Done when\n- It works and everything is finished properly.",
      local.improved, // echo: no polish happened
      vague, // undid the improvement
      "ok",
    ];
    for (const out of garbage) {
      const r = await promptUp(vague, { polish: async () => out });
      expect(r.source).toBe("local-rules");
      expect(r.improved).toBe(local.improved);
    }
  });

  test("polish that drops a concrete detail is rejected", async () => {
    const prompt = 'add a +50 card in src/cards.ts with the label "OVERDRAWN!" and make it cost $4.99';
    const local = promptUpLocal(prompt);
    const droppers = [
      local.improved.replace("src/cards.ts", "the cards file"),
      local.improved.replace("+50", "fifty"),
      local.improved.replace('"OVERDRAWN!"', "a loud label"),
      local.improved.replace("$4.99", "a few dollars"),
    ];
    for (const out of droppers) {
      const r = await promptUp(prompt, { polish: async () => out });
      expect(r.source).toBe("local-rules");
      expect(r.improved).toBe(local.improved);
    }
  });

  test("polish that drops the Done-when section is rejected", async () => {
    const local = promptUpLocal(vague);
    const r = await promptUp(vague, {
      polish: async () => local.improved.split("## Done when")[0]!.trim(),
    });
    expect(r.source).toBe("local-rules");
  });

  test("polish is not called for empty or already-perfect prompts", async () => {
    let calls = 0;
    const polish = async (d: string) => {
      calls++;
      return d + " More words here to look like a real polish of the brief.";
    };
    await promptUp("", { polish });
    await promptUp("   ", { polish });
    await promptUp("## Goal\nShip it.\n\n## Done when\n- It works.", { polish });
    expect(calls).toBe(0);
  });

  test("result shape matches the contract exactly", async () => {
    const r = await promptUp(vague);
    expect(Object.keys(r).sort()).toEqual(["changes", "improved", "original", "source"]);
    for (const c of r.changes) {
      expect(Object.keys(c).sort()).toEqual(["kind", "why"]);
    }
  });
});
