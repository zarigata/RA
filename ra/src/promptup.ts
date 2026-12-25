// PromptUp — flagship native skill (ROADMAP P9.5).
//
// One-click prompt improvement, local-first: deterministic rules turn a vague
// vibe-coder prompt into a structured brief (Goal / Context / Requirements /
// Constraints / Done when) while preserving intent and every concrete detail
// verbatim (names, numbers, file paths, quoted strings, code blocks). An
// optional injected small-model completer may polish the local draft; its
// output is only accepted if it is sane and keeps every concrete detail —
// any provider failure falls back to the local result. Nothing here touches
// the network or any dependency: the completer is injected by the caller.
//
// Invariants (test-pinned in tests/promptup.test.ts):
//   - empty/whitespace prompt  -> improved === original, explained
//   - already-structured prompt -> light touch only (fill a missing
//     "Done when", tidy blank lines); never mangled
//   - idempotent: promptUpLocal(promptUpLocal(x).improved).improved is the
//     same text again — the second pass adds no new sections
//   - huge prompts stay linear-time and keep the original verbatim

export interface PromptUpChange {
  kind: string;
  why: string;
}

export interface PromptUpResult {
  original: string;
  improved: string;
  changes: PromptUpChange[];
  source: "local-rules" | "small-model";
  /** Per-project memory provenance, present only when a project file was read. */
  project?: ProjectPromptMeta;
}

export interface ProjectPromptMeta {
  source: string;
  folded: number;
  truncated: boolean;
  redactions: number;
  conflicts: number;
}

/** Conventions extracted from a project's AGENTS.md / RA.md (loader: promptup-project.ts). */
export interface ProjectConventions {
  source: string;
  conventions: string[];
  truncated: boolean;
  redactions: number;
  /** Why the file could not be used (binary, symlink escape, ...); conventions empty. */
  skipped?: string;
}

type TaskType = "build" | "fix" | "explain" | "refactor" | "test" | "design" | "general";
type Lang = "en" | "pt" | "es" | "fr" | "de";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const PLACEHOLDER = "\u0001";

function capitalize(s: string): string {
  if (!s) return s;
  const first = s.charAt(0);
  // Only touch a plain leading letter — never a path, quote, code span, or
  // placeholder, so concrete details survive byte-for-byte.
  if (/[a-zà-ÿ]/.test(first)) return first.toUpperCase() + s.slice(1);
  return s;
}

function sentence(s: string): string {
  const t = s.trim().replace(/[,;:]+$/, "");
  if (!t) return t;
  const capped = capitalize(t);
  return /[.!?…]["'”’)]?$/.test(capped) ? capped : capped + ".";
}

function wordCount(s: string): number {
  const m = s.match(/[\p{L}\p{N}]+/gu);
  return m ? m.length : 0;
}

// ---------------------------------------------------------------------------
// Language detection (respectful pass-through / localized scaffolding)
// ---------------------------------------------------------------------------

const LANG_MARKERS: Record<Exclude<Lang, "en">, string[]> = {
  pt: ["um", "uma", "com", "para", "que", "não", "nao", "cria", "criar", "faz", "fazer", "quero", "preciso", "aplicativo", "tela", "usuário", "usuario", "salva", "salvar", "celular", "também", "tambem", "isso", "quando", "depois"],
  es: ["un", "una", "con", "para", "que", "quiero", "necesito", "crea", "crear", "hace", "hacer", "aplicación", "aplicacion", "pantalla", "usuario", "guarda", "guardar", "también", "tambien", "esto", "cuando", "después", "despues"],
  fr: ["un", "une", "avec", "pour", "que", "je", "veux", "crée", "cree", "créer", "fais", "faire", "application", "écran", "ecran", "utilisateur", "enregistre", "aussi", "quand", "après", "apres", "besoin"],
  de: ["ein", "eine", "mit", "für", "fuer", "und", "ich", "will", "möchte", "moechte", "erstelle", "erstellen", "mach", "machen", "anwendung", "bildschirm", "benutzer", "speichern", "auch", "wenn", "danach", "brauche"],
};

const EN_MARKERS = new Set([
  "the", "a", "an", "and", "with", "for", "to", "make", "build", "create", "fix", "add",
  "please", "when", "it", "should", "users", "user", "app", "page", "screen", "works",
]);

function detectLang(text: string): Lang {
  const words = (text.toLowerCase().match(/[\p{L}]+/gu) ?? []).slice(0, 400);
  if (words.length < 3) return "en";
  let en = 0;
  for (const w of words) if (EN_MARKERS.has(w)) en++;
  let best: Lang = "en";
  let bestScore = 0;
  (Object.keys(LANG_MARKERS) as Exclude<Lang, "en">[]).forEach((lang) => {
    const markers = new Set(LANG_MARKERS[lang]);
    let score = 0;
    for (const w of words) if (markers.has(w)) score++;
    if (score > bestScore) {
      bestScore = score;
      best = lang;
    }
  });
  // Require real evidence, and clearly more of it than English.
  return bestScore >= 2 && bestScore > en ? best : "en";
}

/** True when the text is mostly a non-Latin script we should not rewrite. */
function mostlyNonLatin(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length < 8) return false;
  const latin = text.match(/[A-Za-zÀ-ÿ]/g) ?? [];
  return latin.length / letters.length < 0.5;
}

interface Headings {
  goal: string;
  context: string;
  requirements: string;
  constraints: string;
  doneWhen: string;
  openQuestions: string;
  doneBullets: string[];
}

const HEADINGS: Record<Lang, Headings> = {
  en: {
    goal: "Goal", context: "Context", requirements: "Requirements",
    constraints: "Constraints", doneWhen: "Done when", openQuestions: "Open questions",
    doneBullets: [],
  },
  pt: {
    goal: "Objetivo", context: "Contexto", requirements: "Requisitos",
    constraints: "Restrições", doneWhen: "Pronto quando", openQuestions: "Perguntas em aberto",
    doneBullets: [
      "O pedido acima está feito e dá para ver o resultado funcionando.",
      "Os testes relevantes passam (ou o comportamento novo tem um teste).",
    ],
  },
  es: {
    goal: "Objetivo", context: "Contexto", requirements: "Requisitos",
    constraints: "Restricciones", doneWhen: "Listo cuando", openQuestions: "Preguntas abiertas",
    doneBullets: [
      "Lo pedido arriba está hecho y se puede ver el resultado funcionando.",
      "Las pruebas relevantes pasan (o el comportamiento nuevo tiene una prueba).",
    ],
  },
  fr: {
    goal: "Objectif", context: "Contexte", requirements: "Exigences",
    constraints: "Contraintes", doneWhen: "Terminé quand", openQuestions: "Questions ouvertes",
    doneBullets: [
      "La demande ci-dessus est réalisée et le résultat fonctionne visiblement.",
      "Les tests concernés passent (ou le nouveau comportement a un test).",
    ],
  },
  de: {
    goal: "Ziel", context: "Kontext", requirements: "Anforderungen",
    constraints: "Einschränkungen", doneWhen: "Fertig wenn", openQuestions: "Offene Fragen",
    doneBullets: [
      "Die obige Anfrage ist erledigt und das Ergebnis funktioniert sichtbar.",
      "Die relevanten Tests bestehen (oder das neue Verhalten hat einen Test).",
    ],
  },
};

// ---------------------------------------------------------------------------
// Structure detection
// ---------------------------------------------------------------------------

const ALL_HEADING_WORDS = [
  "goal", "context", "requirements", "constraints", "done when", "open questions",
  "acceptance criteria", "definition of done", "task", "background", "notes",
  ...Object.values(HEADINGS).flatMap((h) => [h.goal, h.context, h.requirements, h.constraints, h.doneWhen, h.openQuestions]),
].map((w) => w.toLowerCase());

function hasDoneWhen(text: string): boolean {
  return /(^|\n)\s{0,3}#{0,6}\s*(done when|acceptance criteria|definition of done|pronto quando|listo cuando|terminé quand|fertig wenn)\b/i.test(text)
    || /\b(done when|acceptance criteria|definition of done)\s*:/i.test(text);
}

function isStructured(text: string): boolean {
  const lines = text.split("\n");
  let headings = 0;
  let bullets = 0;
  for (const line of lines) {
    const md = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*:?\s*$/);
    const label = line.match(/^\s{0,3}([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ ]{1,30})\s*:(?:\s+.*)?$/);
    const word = (md?.[1] ?? label?.[1] ?? "").toLowerCase();
    if (word && ALL_HEADING_WORDS.includes(word)) headings++;
    else if (md) headings++;
    if (/^\s*([-*•]|\d+[.)])\s+\S/.test(line)) bullets++;
  }
  return headings >= 1 || bullets >= 2;
}

// ---------------------------------------------------------------------------
// Task-type detection
// ---------------------------------------------------------------------------

function detectTask(text: string): TaskType {
  const t = " " + text.toLowerCase() + " ";
  const score = (re: RegExp) => (t.match(re) ?? []).length;
  const scores: Record<TaskType, number> = {
    fix: score(/\b(fix|bug|broken|crash(?:es|ed|ing)?|error|fails?|failing|not working|doesn'?t work|does nothing|stuck|blank screen|regression|slow|freeze[sd]?|glitch)\b/g) * 2,
    explain: score(/\b(explain|what is|what does|how does|how do|why does|why is|describe|teach me|walk me through|difference between)\b/g) * 2,
    refactor: score(/\b(refactor|clean ?up|restructure|reorganize|reorganise|rename|extract|split (?:the|this|that)|simplify the code|tidy)\b/g) * 2,
    test: score(/\b(add|write|create|need|more|unit|integration|e2e)? ?tests?\b/g) + score(/\btest coverage\b/g) * 2,
    design: score(/\b(design|layout|mockup|wireframe|look and feel|redesign|ui|ux|style the|theme)\b/g),
    build: score(/\b(build|make|create|implement|develop|add|write|new feature|feature)\b/g)
      + (/\b(?:want|need|wish)\b[^.]{0,40}\b(?:app|website|site|game|tool|page|dashboard|shop|store|blog)\b/.test(t) ? 2 : 0),
    general: 0,
  };
  // A question that asks for no change is an explain, even if it names code.
  if (/^\s*(what|how|why|when|where|which)\b/i.test(text) && scores.explain > 0) return "explain";
  // "Add tests for X" is a test task, not a build, despite the "add".
  if (/\b(add|write|create)\s+(?:\w+\s+){0,2}tests?\b/i.test(text)) return "test";
  const order: TaskType[] = ["fix", "refactor", "explain", "test", "design", "build"];
  let best: TaskType = "general";
  let bestScore = 0;
  for (const k of order) {
    if (scores[k] > bestScore) {
      bestScore = scores[k];
      best = k;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Protecting concrete details while we split clauses
// ---------------------------------------------------------------------------

interface Protected {
  text: string;
  spans: string[];
}

function protect(text: string): Protected {
  const spans: string[] = [];
  const stash = (m: string) => {
    spans.push(m);
    return `${PLACEHOLDER}${spans.length - 1}${PLACEHOLDER}`;
  };
  let out = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ");
  // Fenced code blocks first (verbatim, may contain anything).
  out = out.replace(/```[\s\S]*?(?:```|$)/g, stash);
  // Inline code, quoted strings, URLs, abbreviations with dots.
  out = out.replace(/`[^`\n]+`/g, stash);
  out = out.replace(/"[^"\n]{1,300}"|“[^”\n]{1,300}”|'[^'\n]{2,120}'/g, stash);
  out = out.replace(/https?:\/\/[^\s)]+/g, stash);
  out = out.replace(/\b(?:e\.g\.|i\.e\.|etc\.|vs\.|Mr\.|Mrs\.|Dr\.)/g, stash);
  return { text: out, spans };
}

function restore(text: string, spans: string[]): string {
  return text.replace(new RegExp(`${PLACEHOLDER}(\\d+)${PLACEHOLDER}`, "g"), (_, i) => spans[Number(i)] ?? _);
}

function isCodeBlock(span: string): boolean {
  return span.startsWith("```");
}

// ---------------------------------------------------------------------------
// Clause splitting
// ---------------------------------------------------------------------------

const FILLER_PREFIX = /^(?:hey|hi|hello|please|pls|so|ok|okay|well|um+|uh+)[,!\s]+/i;
const ASK_PREFIX = /^(?:can|could|would|will) you (?:please )?/i;
const WANT_PREFIX = /^i (?:really )?(?:want|need|would like|'d like|wish) (?:you to |to have |to )?/i;

function cleanClause(raw: string): string {
  let s = raw.trim().replace(/\s+/g, " ");
  s = s.replace(/^[-*•]\s+/, "").replace(/^\d+[.)]\s+/, "");
  // Peel stacked filler: "hey please can you ..." -> "..."
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(FILLER_PREFIX, "").replace(ASK_PREFIX, "").replace(WANT_PREFIX, "");
    if (s === before) break;
  }
  s = s.replace(/[,;\s]+(?:please|thanks|thank you|thx)[.!]*$/i, "");
  // Tidy missing apostrophes in common contractions (never inside quotes or
  // code — those are placeholders at this point).
  s = s.replace(/\bi\b/g, "I").replace(/\bI'(m|ve|ll|d)\b/g, "I'$1");
  s = s.replace(/\b(dont|cant|wont|doesnt|isnt|didnt|shouldnt|couldnt|wouldnt|havent|thats|whats)\b/gi,
    (m) => ({ dont: "don't", cant: "can't", wont: "won't", doesnt: "doesn't", isnt: "isn't", didnt: "didn't", shouldnt: "shouldn't", couldnt: "couldn't", wouldnt: "wouldn't", havent: "haven't", thats: "that's", whats: "what's" } as Record<string, string>)[m.toLowerCase()] ?? m);
  return s.trim();
}

function isThrowaway(s: string): boolean {
  return /^(?:thanks|thank you|thx|please|ok|okay|great|perfect|cool)[.!]*$/i.test(s.trim());
}

/**
 * Split prose into clauses: sentences, then run-on joins. A join is only
 * split when what follows looks like a new ask (verb / modal / constraint),
 * so noun lists like "login and dark mode" stay together. Linear-time:
 * a fixed set of regex passes over the text, no backtracking blowups.
 */
function splitClauses(prose: string, lang: Lang = "en"): string[] {
  const clauses: string[] = [];
  for (const chunk of prose.split(/\n+/)) {
    const line = chunk.trim();
    if (!line) continue;
    // Sentences: split on . ! ? ; but never inside a decimal/version number.
    const sentences = line.split(/(?<![0-9])[.!?;]+\s+|\s*;\s*/);
    for (const sent of sentences) {
      if (!sent.trim()) continue;
      const localised = lang === "pt" ? sent.split(/\s+e\s+(?=(?:salva|cria|faz|mostra|permite|tem|precisa|guarda|envia)\b)/i)
        : lang === "es" ? sent.split(/\s+y\s+(?=(?:guarda|crea|hace|muestra|permite|tiene|necesita|envía|envia)\b)/i)
        : lang === "fr" ? sent.split(/\s+et\s+(?=(?:enregistre|crée|cree|fait|montre|permet|doit)\b)/i)
        : lang === "de" ? sent.split(/\s+und\s+(?=(?:speichert|erstellt|macht|zeigt|erlaubt|muss)\b)/i)
        : [sent];
      for (const localSent of localised) {
      const parts = localSent.split(
        /\s*,\s*(?:and\s+)?(?=(?:also\s+)?(?:make|add|fix|ensure|keep|don'?t|do not|never|it\s+(?:should|must|needs|has to|worked|used to|stopped|currently)|(?:the|this)\s+\w+\s+(?:should|must|needs to)|users?\s+(?:can|should|must)|there\s+(?:is|are|should)|show|hide|allow|support|include|use|save|store|send|work|look|feel|be\b|have\b|get\b|let\b|give\b))/i,
      );
      for (const part of parts) {
        const sub = part.split(
          /\s+(?:and also|also|plus|and then|then)\s+(?=[a-zà-ÿ])/i,
        );
        for (const piece of sub) {
          const butSplit = piece.split(/\s*,?\s+but\s+(?=(?:don'?t|do not|never|keep|only|make sure|it\s+(?:should|must)))/i);
          for (const b of butSplit) {
            const andSplit = b.split(
              /\s+and\s+(?=(?:make|add|fix|ensure|keep|don'?t|do not|never|it\s+(?:should|must|needs|has to)|users?\s+(?:can|should|must)|show|hide|allow|support|include|save|store|send|let\b|give\b|cover\b|handle\b|look\b|feel\b|work\b|cost\b|when\b|how\b|why\b|where\b|split\b|extract\b|rename\b|remove\b|move\b|change\b|update\b|only\b))/i,
            );
            for (const a of andSplit) {
              // Run-ons with no conjunction at all: "dark mode it should
              // save…", "the button it does nothing…", "…faster without
              // breaking…". "make it faster" is safe: "it" there is not
              // followed by should/is/does/needs.
              const runOn = a.split(/\s+(?=(?:it\s+(?:should|must|needs|does|is|was|worked|used to)\b|without\s+\w+ing\b))/i);
              for (const r of runOn) {
                const c = cleanClause(r.replace(/[.!?]+$/, ""));
                if (c && !isThrowaway(c)) clauses.push(c);
              }
            }
          }
        }
      }
      }
    }
  }
  return clauses;
}

// ---------------------------------------------------------------------------
// Clause classification
// ---------------------------------------------------------------------------

const CONTEXT_RE = /^(?:currently|right now|at the moment|today|we (?:use|have|are using|'re using)|the (?:project|app|site|codebase) (?:uses|is|has)|it (?:currently|already)|existing|there (?:is|are) (?:already|currently)|built with|the stack is|using)\b/i;
const REGRESSION_RE = /\b(?:worked (?:yesterday|before|fine)|used to work|since (?:the|yesterday|last)|after (?:the|updating|upgrading)|broke (?:after|when)|stopped working)\b/i;
const CONSTRAINT_RE = /\b(?:don'?t|do not|never|must not|should not|mustn'?t|without|avoid|no new|keep (?:the|it|existing|all)|must (?:stay|remain|keep)|stay (?:the same|compatible)|backwards?[- ]compatible|offline[- ]only|no (?:dependencies|deps|backend|server|sign[- ]?up|login|ads))\b/i;
const ONLY_SCOPE_RE = /^(?:only\s+(?:change|edit|touch|modify|use|add|update|fix)\b)|(?:\bonly\s+(?:change|edit|touch|modify)\b)/i;


const IMPERATIVE_RE = /^(?:make|add|fix|build|create|implement|write|design|refactor|clean|remove|change|update|move|rename|split|extract|show|hide|allow|support|include|use|save|store|send|let|give|cover|handle|explain|describe|improve|speed|reduce|replace|turn|convert|set up|setup)\b/i;
const PROBLEM_RE = /\b(?:is|are|was|were|feels?|looks?|seems?)\s+(?:super\s+|really\s+|very\s+|so\s+)?(?:slow|broken|wrong|ugly|messy|a mess|confusing|empty|blank|stuck)\b|\b(?:doesn'?t|does not|won'?t|can'?t|cannot|never)\s+(?:work|load|save|open|close|respond|update|show)\b|\bdoes nothing\b|\bcrash(?:es|ed)?\b|\berror\b|\bbroken\b/i;

function classify(clause: string): "context" | "constraint" | "requirement" {
  if (CONSTRAINT_RE.test(clause) || ONLY_SCOPE_RE.test(clause)) return "constraint";
  if (CONTEXT_RE.test(clause) || REGRESSION_RE.test(clause)) return "context";
  if (PROBLEM_RE.test(clause) && !IMPERATIVE_RE.test(clause)) return "context";
  return "requirement";
}

// ---------------------------------------------------------------------------
// Goal line + Done-when derivation
// ---------------------------------------------------------------------------

function goalLine(clause: string, task: TaskType): string {
  const c = clause.trim();
  if (IMPERATIVE_RE.test(c)) return sentence(c);
  if (/^(?:a|an|the|my|our)\b/i.test(c) && task !== "fix" && task !== "explain") {
    const verb = task === "design" ? "Design" : task === "test" ? "Add tests for" : task === "refactor" ? "Refactor" : "Build";
    // "Add tests for the checkout" reads well; "Build a todo app" too.
    const rest = task === "test" ? c : c;
    return sentence(`${verb} ${rest.charAt(0).toLowerCase()}${rest.slice(1)}`);
  }
  if (task === "fix") return sentence(`Fix this: ${c.charAt(0).toLowerCase()}${c.slice(1)}`);
  if (task === "explain") return sentence(c.startsWith("How") || c.startsWith("What") || c.startsWith("Why") ? `Explain: ${c.charAt(0).toLowerCase()}${c.slice(1)}` : c);
  if (/^(?:how|what|why|when|where|which)\b/i.test(c)) return sentence(`Answer this: ${c.charAt(0).toLowerCase()}${c.slice(1)}`);
  return sentence(c);
}

function doneWhen(task: TaskType, fullText: string): string[] {
  const t = fullText.toLowerCase();
  const extras: string[] = [];
  if (/\b(?:mobile|phones?|responsive|small screen)\b/.test(t)) extras.push("It works well on a mobile-sized screen as well as on desktop.");
  if (/\b(?:login|log in|sign[- ]?in|sign[- ]?up|auth|account|password)\b/.test(t) && task === "build") extras.push("Signing in and out works, and signed-out users can't reach signed-in pages.");
  if (/\b(?:save|saves|saved|persist|storage|database|localstorage|remember)\b/.test(t) && task === "build") extras.push("Saved data is still there after a reload or restart.");
  if (/\b(?:pay|payment|payments|checkout|stripe|credit card|pay with card)\b/.test(t) && task === "build") extras.push("The payment/checkout flow completes without errors.");
  if (/\b(?:dark mode|theme)\b/.test(t) && task === "build") extras.push("The theme applies everywhere, with no unreadable text left behind.");

  switch (task) {
    case "fix":
      return [
        "The reported problem no longer happens when you repeat the steps that caused it.",
        ...extras.slice(0, 1),
        "Relevant existing tests still pass — add a regression test for this bug if the project has tests.",
      ];
    case "explain":
      return [
        "The explanation answers the question directly, in plain language.",
        "It includes at least one concrete example.",
      ];
    case "refactor":
      return [
        "Behaviour is unchanged — the same inputs give the same outputs as before.",
        "Existing tests pass before and after the refactor.",
      ];
    case "test":
      return [
        "The new tests pass reliably, with no flakiness on a re-run.",
        "They cover the cases named above, including the failure and edge cases.",
      ];
    case "design":
      return [
        "The design is clear enough to build from without guessing the layout.",
        ...(extras.length ? extras.slice(0, 2) : ["It holds up at both mobile and desktop sizes."]),
      ];
    case "build":
      return [
        "The main flow described above works end to end, not just on screen.",
        ...extras.slice(0, 3),
        "Relevant tests pass — add coverage for the new behaviour if none exists.",
      ];
    default:
      return [
        "The request above is done and the result can be seen or verified.",
        ...extras.slice(0, 1),
        "Relevant tests pass, if the project has them.",
      ];
  }
}

// ---------------------------------------------------------------------------
// Vagueness: flag missing context instead of inventing it
// ---------------------------------------------------------------------------

const VAGUE_WORDS = new Set([
  "it", "this", "that", "thing", "things", "stuff", "something", "anything",
  "better", "nicer", "good", "great", "cool", "awesome", "help", "please",
  "make", "fix", "do", "improve", "change", "update", "work", "working", "build", "create", "design", "new",
  "me", "my", "the", "a", "an", "to", "for", "with", "and", "more", "very",
  "really", "just", "code", "coding", "app", "website", "site", "game", "tool",
]);

function openQuestions(prompt: string, task: TaskType): string[] {
  const words = (prompt.toLowerCase().match(/[\p{L}]+/gu) ?? []);
  const content = words.filter((w) => !VAGUE_WORDS.has(w));
  if (words.length <= 6 && content.length === 0) {
    if (task === "fix") {
      return [
        "What exactly is broken, and what did you expect to happen instead?",
        "Where does it happen — which page, file, or steps lead to it?",
      ];
    }
    if (task === "build" || task === "design") {
      return [
        "What should it do, and who is it for?",
        "What is the one main thing a user does with it?",
      ];
    }
    return [
      "What exactly should change, and where?",
      "What does a good result look like to you?",
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Local engine
// ---------------------------------------------------------------------------

const HUGE_CHARS = 20000;
const VERBATIM_CHARS = 6000;
const MAX_REQUIREMENTS = 40;

function result(original: string, improved: string, changes: PromptUpChange[]): PromptUpResult {
  return { original, improved, changes, source: "local-rules" };
}

function promptUpLocalBase(prompt: string): PromptUpResult {
  const original = prompt;

  if (!prompt.trim()) {
    return result(original, original, [
      { kind: "none", why: "Nothing to improve yet — write what you want first, even roughly, then run PromptUp again." },
    ]);
  }

  // Scripts we cannot rewrite responsibly: hand it back untouched rather
  // than guessing at someone's words.
  if (mostlyNonLatin(prompt)) {
    return result(original, original, [
      { kind: "none", why: "Left your wording exactly as-is: PromptUp's local rules don't rewrite this language yet, and guessing would risk changing what you meant." },
    ]);
  }

  const lang = detectLang(prompt);
  const head = HEADINGS[lang];
  const task = detectTask(prompt);

  // Already structured: light touch only.
  if (isStructured(prompt)) {
    const tidied = prompt
      .split("\n")
      .map((l) => l.replace(/[ \t]+$/, ""))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n");
    if (hasDoneWhen(prompt)) {
      if (tidied === prompt) {
        return result(original, original, [
          { kind: "none", why: "Already a clear, structured brief with a 'Done when' section — nothing needed changing." },
        ]);
      }
      return result(original, tidied, [
        { kind: "tighten", why: "Tidied extra blank lines and trailing spaces; your wording and structure were left alone." },
      ]);
    }
    const bullets = lang === "en" ? doneWhen(task, prompt) : head.doneBullets;
    const improved = `${tidied.replace(/\s+$/, "")}\n\n## ${head.doneWhen}\n${bullets.map((b) => `- ${b}`).join("\n")}`;
    const changes: PromptUpChange[] = [
      { kind: "done-when", why: `Added a '${head.doneWhen}' section so the agent knows when to stop and how to check its own work.` },
    ];
    if (tidied !== prompt) {
      changes.push({ kind: "tighten", why: "Tidied extra blank lines and trailing spaces; your wording was left alone." });
    }
    return result(original, improved, changes);
  }

  // Very long input: keep every word verbatim under Context instead of
  // shredding it into hundreds of numbered items. Linear time, no loss.
  if (prompt.length > VERBATIM_CHARS) {
    const firstLine = prompt.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
    const goalSeed = firstLine.length > 160 ? firstLine.slice(0, 160).trimEnd() + "…" : firstLine;
    const bullets = lang === "en" ? doneWhen(task, prompt.slice(0, 4000)) : head.doneBullets;
    const improved = [
      `## ${head.goal}\n${sentence(goalSeed.replace(/[.!?]+$/, ""))}`,
      `## ${head.context}\n${prompt.trim()}`,
      `## ${head.doneWhen}\n${bullets.map((b) => `- ${b}`).join("\n")}`,
    ].join("\n\n");
    return result(original, improved, [
      { kind: "structure", why: "This was long, so your full text is kept word-for-word under 'Context' instead of being chopped up — nothing can get lost." },
      { kind: "goal", why: "Pulled your opening line up as the goal so the agent sees the point first." },
      { kind: "done-when", why: `Added a '${head.doneWhen}' section so the agent knows when to stop and how to check its own work.` },
    ]);
  }

  // ---- Main path: clause-preserving rewrite -------------------------------
  const { text: protectedText, spans } = protect(prompt);
  const codeBlocks = spans.filter(isCodeBlock);
  // Code blocks leave the prose; they return verbatim under Context.
  const prose = protectedText.replace(new RegExp(`${PLACEHOLDER}(\\d+)${PLACEHOLDER}`, "g"), (m, i) =>
    isCodeBlock(spans[Number(i)] ?? "") ? "\n" : m,
  );
  let clauses = splitClauses(prose, lang).map((c) => restore(c, spans));

  if (clauses.length === 0) {
    // Only code / quotes / punctuation: keep it verbatim, add a finish line.
    const bullets = lang === "en" ? doneWhen(task, prompt) : head.doneBullets;
    const improved = `${prompt.trim()}\n\n## ${head.doneWhen}\n${bullets.map((b) => `- ${b}`).join("\n")}`;
    return result(original, improved, [
      { kind: "done-when", why: `Kept your text exactly as-is and added a '${head.doneWhen}' section so the agent knows when to stop.` },
    ]);
  }

  if (clauses.length > MAX_REQUIREMENTS) {
    // Many asks: still verbatim-safe via the long-input route shape.
    const bullets = lang === "en" ? doneWhen(task, prompt.slice(0, 4000)) : head.doneBullets;
    const improved = [
      `## ${head.goal}\n${sentence(clauses[0]!.replace(/[.!?]+$/, ""))}`,
      `## ${head.context}\n${prompt.trim()}`,
      `## ${head.doneWhen}\n${bullets.map((b) => `- ${b}`).join("\n")}`,
    ].join("\n\n");
    return result(original, improved, [
      { kind: "structure", why: "There were a lot of separate asks, so your full text is kept word-for-word under 'Context' instead of being chopped up." },
      { kind: "done-when", why: `Added a '${head.doneWhen}' section so the agent knows when to stop and how to check its own work.` },
    ]);
  }

  const changes: PromptUpChange[] = [];

  // Pick the goal clause. A problem statement followed by an imperative
  // ("search is slow, make it faster") makes the imperative the goal and
  // the problem the context.
  let goalIdx = 0;
  if (clauses.length > 1 && (PROBLEM_RE.test(clauses[0]!) || CONTEXT_RE.test(clauses[0]!))) {
    const imperativeIdx = clauses.findIndex((c, i) => i > 0 && IMPERATIVE_RE.test(c) && !/^(?:fix|make|do|change) (?:it|this|that)$/i.test(c));
    if (imperativeIdx > 0) goalIdx = imperativeIdx;
  }
  const goalClause = clauses[goalIdx]!;
  const rest = clauses
    .map((c, i) => ({ c, i }))
    .filter(({ i }) => i !== goalIdx);

  const context: string[] = [];
  const constraints: string[] = [];
  const requirements: string[] = [];
  for (const { c: clause, i } of rest) {
    const kind = i < goalIdx ? "context" : classify(clause);
    if (kind === "context") context.push(clause);
    else if (kind === "constraint") constraints.push(clause);
    else requirements.push(clause);
  }

  // Clearly-implied constraints only — never invented budgets/deadlines.
  if (lang === "en" && task === "refactor" && !constraints.some((c) => /behaviou?r|same/i.test(c))) {
    constraints.push("Behaviour must stay exactly the same — this is a cleanup, not a feature change");
  }
  if (lang === "en" && task === "explain" && !constraints.some((c) => /code|change/i.test(c))) {
    constraints.push("Explanation only — don't change any code");
  }

  const questions = lang === "en" ? openQuestions(prompt, task) : [];

  const sections: string[] = [];
  sections.push(`## ${head.goal}\n${goalLine(goalClause, lang === "en" ? task : "general")}`);
  changes.push({
    kind: "goal",
    why: "Opened with a clear goal line, so the agent knows the point before the details.",
  });

  if (context.length > 0 || codeBlocks.length > 0) {
    const parts = context.map((c) => `- ${sentence(c)}`);
    if (codeBlocks.length > 0) {
      parts.push(...codeBlocks);
    }
    sections.push(`## ${head.context}\n${parts.join("\n")}`);
    if (context.length > 0) {
      changes.push({
        kind: "context",
        why: "Moved background ('what already exists / what happened') into 'Context', separate from what you're asking for.",
      });
    }
    if (codeBlocks.length > 0) {
      changes.push({
        kind: "preserve-code",
        why: "Kept your code block exactly as you pasted it, under 'Context'.",
      });
    }
  }

  if (requirements.length > 0) {
    sections.push(
      `## ${head.requirements}\n${requirements.map((r, i) => `${i + 1}. ${sentence(r)}`).join("\n")}`,
    );
    changes.push({
      kind: "requirements",
      why: requirements.length > 1
        ? "Split your run-on ask into numbered requirements, so nothing gets skipped."
        : "Pulled the detail out as its own requirement, so it can't get lost.",
    });
  }

  if (constraints.length > 0) {
    sections.push(`## ${head.constraints}\n${constraints.map((c) => `- ${sentence(c)}`).join("\n")}`);
    changes.push({
      kind: "constraints",
      why: "Listed your limits under 'Constraints' — the things the agent must not break or do.",
    });
  }

  if (questions.length > 0) {
    sections.push(`## ${head.openQuestions}\n${questions.map((q) => `- ${q}`).join("\n")}`);
    changes.push({
      kind: "open-questions",
      why: "Your ask was very open-ended, so instead of guessing, PromptUp flagged the missing details as questions to answer first.",
    });
  }

  const bullets = lang === "en" ? doneWhen(task, prompt) : head.doneBullets;
  sections.push(`## ${head.doneWhen}\n${bullets.map((b) => `- ${b}`).join("\n")}`);
  changes.push({
    kind: "done-when",
    why: `Added a '${head.doneWhen}' section so the agent knows when to stop and how to check its own work.`,
  });

  if (lang !== "en") {
    changes.unshift({
      kind: "language",
      why: "Kept your language and your words — only the section headings were added around them.",
    });
  }

  const improved = sections.join("\n\n");
  // Safety net: if anything concrete vanished, fall back to verbatim.
  if (!preservesConcrete(original, improved)) {
    const fallback = [
      `## ${head.goal}\n${sentence(goalClause.replace(/[.!?]+$/, ""))}`,
      `## ${head.context}\n${prompt.trim()}`,
      `## ${head.doneWhen}\n${bullets.map((b) => `- ${b}`).join("\n")}`,
    ].join("\n\n");
    return result(original, fallback, [
      { kind: "structure", why: "Kept your full text word-for-word under 'Context' so no detail could be lost in a rewrite." },
      { kind: "done-when", why: `Added a '${head.doneWhen}' section so the agent knows when to stop and how to check its own work.` },
    ]);
  }

  return result(original, improved, changes);
}

// ---------------------------------------------------------------------------
// Concrete-detail preservation (shared by local safety net + polish gate)
// ---------------------------------------------------------------------------

function concreteTokens(text: string): string[] {
  const tokens = new Set<string>();
  for (const m of text.matchAll(/```[\s\S]*?(?:```|$)/g)) tokens.add(m[0]);
  for (const m of text.matchAll(/`[^`\n]+`/g)) tokens.add(m[0]);
  for (const m of text.matchAll(/"[^"\n]{1,300}"|“[^”\n]{1,300}”/g)) tokens.add(m[0]);
  for (const m of text.matchAll(/https?:\/\/[^\s)]+/g)) tokens.add(m[0]);
  // File paths: something/something, ./x, ~/x, C:\x
  for (const m of text.matchAll(/(?:~|\.)?\/[\w.@-]+(?:\/[\w.@-]+)+|[\w.@-]+\/[\w.@-]+(?:\/[\w.@-]+)*/g)) {
    if (/[a-zA-Z]/.test(m[0])) tokens.add(m[0].replace(/[.,;:]+$/, ""));
  }
  // Numbers with their units/symbols: 50, +50, $4.99, 1,000, 85%, 3.5
  for (const m of text.matchAll(/[+$€£]?\d[\d,]*(?:\.\d+)?%?/g)) tokens.add(m[0]);
  return [...tokens];
}

function preservesConcrete(original: string, candidate: string): boolean {
  for (const token of concreteTokens(original)) {
    if (!candidate.includes(token)) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Small-model polish (injected; never throws for provider reasons)
// ---------------------------------------------------------------------------

function polishIsSane(original: string, draft: string, polished: string): boolean {
  const p = polished.trim();
  if (!p) return false;
  if (p === draft.trim()) return false; // no-op polish: keep local credit
  if (p === original.trim()) return false; // undid the improvement
  if (p.length < Math.max(20, draft.length * 0.35)) return false;
  if (p.length > draft.length * 2.5 + 500) return false;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(p)) return false;
  if (/^(?:sorry|as an ai|i (?:can'?t|cannot|am unable)|here(?:'s| is) (?:your|the) (?:improved|rewritten) prompt[:.]?)\b/i.test(p)) return false;
  if (/\bas an ai\b/i.test(p) && !/\bas an ai\b/i.test(original)) return false;
  // Placeholders the model invented are garbage, not a brief.
  if (/\[(?:insert|your|todo|placeholder)[^\]]*\]/i.test(p) && !/\[/.test(original)) return false;
  // Folded project conventions must survive a polish — dropping them
  // silently would undo the labelled project-memory step.
  if (/project conventions \(from /i.test(draft) && !/project conventions \(from /i.test(p)) return false;
  // The draft's finish line must survive a polish.
  if (/done when|acceptance criteria/i.test(draft) && !/done when|acceptance criteria|pronto quando|listo cuando|terminé quand|fertig wenn/i.test(p)) return false;
  if (!preservesConcrete(original, p)) return false;
  return true;
}

export async function promptUp(
  prompt: string,
  opts?: { polish?: (draft: string) => Promise<string>; project?: ProjectConventions | null },
): Promise<PromptUpResult> {
  let polish: ((draft: string) => Promise<string>) | undefined;
  let project: ProjectConventions | null | undefined;
  try {
    polish = typeof opts?.polish === "function" ? opts.polish : undefined;
    project = opts?.project;
  } catch {
    polish = undefined; // throwing opts getter: local result stands
    project = undefined;
  }
  const local = promptUpLocal(prompt, { project });
  if (!polish) return local;
  // Nothing to polish: empty input, or a prompt that was already perfect.
  if (!prompt.trim() || local.improved === local.original) return local;
  // A huge draft is not a small-model job.
  if (local.improved.length > HUGE_CHARS) return local;

  let polished: string;
  try {
    polished = await polish(local.improved);
  } catch {
    return local; // provider failure: local result stands, never throws
  }
  if (typeof polished !== "string" || !polishIsSane(prompt, local.improved, polished)) {
    return local;
  }
  return {
    original: prompt,
    improved: polished.trim(),
    changes: [
      ...local.changes,
      {
        kind: "polish",
        why: "A small model then polished the wording of the brief above. Read it before sending — you can edit anything.",
      },
    ],
    source: "small-model",
    ...(local.project ? { project: local.project } : {}),
  };
}

// ---------------------------------------------------------------------------
// Per-project prompt memory (P9 queue): conventions from AGENTS.md / RA.md
//
// Pure half: extract convention lines from (already redacted) markdown,
// rank them against the prompt, fold the relevant ones into the improved
// brief under a labelled heading. The fs loader + vibeguard redaction live
// in promptup-project.ts. Invariants (test-pinned):
//   - no project file / no conventions -> result identical to no-project
//   - folded lines are labelled with their source file, never silent
//   - a convention conflicting with the user's own words is left out and
//     the conflict is noted — the user's words win
//   - re-running on an already-folded brief adds nothing (idempotent)
// ---------------------------------------------------------------------------

export const PROJECT_CONVENTION_CAP = 6;
const CONVENTION_POOL_CAP = 40;
const CONVENTION_MAX_CHARS = 200;

// W1-m entry bounds (PROVISIONAL, 2026-12-25): the project shape is
// caller/on-disk-derived, so promptUpLocal re-validates it instead of
// trusting the type — a hostile source broke the idempotence RegExp
// (SyntaxError) and echoed ESC/newlines into change notes, a 100k-char
// convention folded verbatim into the brief, redactions 1e308 echoed
// as a count, junk conventions/getters raw-threw. Valid loader output
// (source AGENTS.md/RA.md, <=40 conventions <=200 chars, sane counts)
// passes byte-identical; anything else is sanitized or ignored whole
// (base result), never folded partially under a forged label.
export const PROJECT_REDACTIONS_MAX = 1_000_000;
export const PROJECT_SKIPPED_MAX_CHARS = 200;
const PROJECT_SOURCES = new Set(["AGENTS.md", "RA.md"]);
const CONTROL_FORMAT_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

function sanitizeProject(raw: unknown): ProjectConventions | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    const p = raw as Record<string, unknown>;
    const source = p.source;
    if (typeof source !== "string" || !PROJECT_SOURCES.has(source)) return null;
    const rawConventions = p.conventions;
    if (!Array.isArray(rawConventions)) return null;
    let truncated = p.truncated === true;
    const conventions: string[] = [];
    for (const item of rawConventions.slice(0, CONVENTION_POOL_CAP)) {
      if (typeof item !== "string") continue;
      let clean = item.replace(CONTROL_FORMAT_RE, "");
      if (!clean.trim()) continue;
      if (clean.length > CONVENTION_MAX_CHARS) {
        clean = clean.slice(0, CONVENTION_MAX_CHARS - 1).trimEnd() + "…";
        truncated = true;
      }
      conventions.push(clean);
    }
    if (rawConventions.length > CONVENTION_POOL_CAP) truncated = true;
    const rawRedactions = p.redactions;
    const redactions =
      typeof rawRedactions === "number" && Number.isFinite(rawRedactions) && rawRedactions > 0
        ? Math.min(Math.floor(rawRedactions), PROJECT_REDACTIONS_MAX)
        : 0;
    const rawSkipped = p.skipped;
    const skipped =
      typeof rawSkipped === "string" && rawSkipped
        ? rawSkipped.replace(CONTROL_FORMAT_RE, "").slice(0, PROJECT_SKIPPED_MAX_CHARS)
        : undefined;
    return { source, conventions, truncated, redactions, ...(skipped ? { skipped } : {}) };
  } catch {
    return null; // throwing getter etc: ignore the project whole
  }
}

const CONVENTION_SIGNAL =
  /\b(must|never|always|don'?t|do not|avoid|prefer|use|using|run|test|tests|verify|check|lint|format|style|commit|push|keep|only|before|after|write|name|follow|ensure|require|no new|zero|offline)\b/i;
const CONVENTION_HEADING = /\b(convention|rule|style|test|command|constraint|law|guideline|workflow|build|verify)/i;

/** Extract candidate convention lines from redacted AGENTS.md/RA.md text. */
export function extractConventions(body: string): { conventions: string[]; truncated: boolean } {
  // W1-m: junk body extracts nothing (never raw-throws into the loader);
  // a single huge line is scanned only to a bounded prefix — conventions
  // cap at 200 chars anyway, and the cut is labelled truncated.
  if (typeof body !== "string" || !body) return { conventions: [], truncated: false };
  const out: string[] = [];
  const seen = new Set<string>();
  let truncated = false;
  let inFence = false;
  let headingRelevant = false;
  for (const rawLineFull of body.split("\n")) {
    const rawLine = rawLineFull.length > 8192 ? rawLineFull.slice(0, 8192) : rawLineFull;
    if (rawLine !== rawLineFull) truncated = true;
    const line = rawLine.trim();
    if (/^```/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue; // code blocks are not prose conventions
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) { headingRelevant = CONVENTION_HEADING.test(heading[1]!); continue; }
    if (!line || line.startsWith("|") || line.startsWith("<!--") || /^!?\[[^\]]*\]\([^)]*\)$/.test(line)) continue;
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    const text = (bullet?.[1] ?? line.replace(/^>\s*/, ""))
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .trim();
    if (text.length < 12) continue;
    // Plain prose only counts under a conventions-ish heading; bullets
    // count anywhere but still need a convention signal, so project
    // description/history never folds into a prompt as a "rule".
    if (!bullet && !headingRelevant) continue;
    if (!CONVENTION_SIGNAL.test(text)) continue;
    let clean = text.replace(/\s+/g, " ");
    if (clean.length > CONVENTION_MAX_CHARS) {
      clean = clean.slice(0, CONVENTION_MAX_CHARS - 1).trimEnd() + "…";
      truncated = true;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= CONVENTION_POOL_CAP) { truncated = true; break; }
  }
  return { conventions: out, truncated };
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "you",
  "are", "was", "were", "will", "when", "then", "than", "them", "they",
  "have", "has", "had", "not", "but", "all", "any", "can", "should", "must",
  "make", "add", "fix", "use", "using", "used", "new", "more", "also",
]);

function contentWords(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu) ?? [])
      .map((w) => w.replace(/[.-]+$/, ""))
      .filter((w) => w.length >= 4 && !STOPWORDS.has(w)),
  );
}

/** True when the user's own words contradict this convention. */
function conflictsWithPrompt(convention: string, prompt: string): boolean {
  const c = convention.toLowerCase();
  const p = " " + prompt.toLowerCase() + " ";
  // "never use X" / "don't use X" vs the user asking for X.
  const forbidden = c.match(/\b(?:never|don'?t|do not|avoid|no)\s+(?:use\s+|using\s+|add\s+|run\s+)?([a-z][\w.-]{2,})/);
  if (forbidden && !/^(the|a|an|new|more|any)$/.test(forbidden[1]!)) {
    const term = forbidden[1]!.replace(/[.-]+$/, "");
    const asked = new RegExp(`\\b(?:use|using|add|with|via|in)\\s+(?:the\\s+)?${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    if (asked.test(p) && !new RegExp(`\\b(?:never|don'?t|do not|avoid|no)\\s+(?:use\\s+)?${term}\\b`).test(p)) return true;
  }
  // "always run tests" vs "skip / don't run tests" (and the reverse).
  const convTests = /\b(always|must)\b[^.]{0,40}\btests?\b/.test(c) || /\brun\b[^.]{0,30}\btests?\b[^.]{0,30}\b(before|after)\b/.test(c);
  const promptSkipsTests = /\b(?:don'?t|do not|skip|no need (?:to|for)|without)\b[^.]{0,20}\btests?\b/.test(p);
  if (convTests && promptSkipsTests) return true;
  const convSkipsTests = /\b(?:never|don'?t|do not)\b[^.]{0,20}\btests?\b/.test(c);
  const promptWantsTests = /\b(?:add|write|run|with)\b[^.]{0,20}\btests?\b/.test(p) && !promptSkipsTests;
  if (convSkipsTests && promptWantsTests) return true;
  return false;
}

interface SelectedConventions {
  folded: string[];
  conflicts: string[];
}

function selectConventions(project: ProjectConventions, prompt: string): SelectedConventions {
  const words = contentWords(prompt);
  const task = detectTask(prompt);
  const scored = project.conventions.map((text, i) => {
    let score = 0;
    let overlap = 0;
    for (const w of contentWords(text)) if (words.has(w)) overlap++;
    score += overlap * 2;
    // A pure explanation ask doesn't get build/test/commit rules forced in
    // unless the user actually mentioned that ground.
    if (task === "explain" && overlap === 0 && /\b(test|tests|verify|commit|push|build|lint)\b/i.test(text)) {
      return { text, i, score: 0 };
    }
    if (/\b(never|always|must|don'?t|do not)\b/i.test(text)) score += 2; // standing constraints
    if (/\b(test|tests|verify|check)\b/i.test(text) && task !== "explain") score += 3;
    if (/`[^`]+`/.test(text)) score += 1; // names a concrete command/tool
    return { text, i, score };
  });
  const relevant = scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, PROJECT_CONVENTION_CAP);
  const folded: string[] = [];
  const conflicts: string[] = [];
  for (const s of relevant) {
    if (conflictsWithPrompt(s.text, prompt)) conflicts.push(s.text);
    else folded.push(s.text);
  }
  return { folded, conflicts };
}

/**
 * PromptUp with optional per-project memory. Without `project` (or with an
 * empty one) this is exactly the local-rules result, byte for byte.
 */
export function promptUpLocal(
  prompt: string,
  opts?: { project?: ProjectConventions | null },
): PromptUpResult {
  // W1-m: junk prompt refused by name (type only, never echoed) —
  // mirroring promptUpForProject; user words are never truncated.
  if (typeof prompt !== "string") {
    throw new Error(
      `promptup: prompt refused: ${Array.isArray(prompt) ? "array" : typeof prompt} (expected a string)`,
    );
  }
  const base = promptUpLocalBase(prompt);
  let rawProject: unknown;
  try {
    rawProject = opts?.project;
  } catch {
    rawProject = undefined; // throwing opts getter: no project, base stands
  }
  const project = sanitizeProject(rawProject);
  if (!project) return base;
  const meta: ProjectPromptMeta = {
    source: project.source, folded: 0, truncated: project.truncated,
    redactions: project.redactions, conflicts: 0,
  };
  // Nothing to improve (empty / language we don't rewrite): never fold
  // project rules into a prompt the user hasn't written yet.
  if (!prompt.trim() || mostlyNonLatin(prompt)) return base;

  const notes: PromptUpChange[] = [];
  if (project.skipped) {
    notes.push({
      kind: "project-skipped",
      why: `Found your project's ${project.source} but didn't use it: ${project.skipped}. Your prompt was improved without it.`,
    });
    return { ...base, changes: [...base.changes, ...notes], project: meta };
  }
  if (project.conventions.length === 0) return base; // file had no usable rules: unchanged
  if (new RegExp(`## Project conventions \\(from ${project.source.replace(".", "\\.")}\\)`).test(base.improved)) {
    notes.push({
      kind: "project-memory",
      why: `Your project's ${project.source} rules are already in this brief — PromptUp didn't add them twice.`,
    });
    return { ...base, changes: [...base.changes, ...notes], project: meta };
  }

  const { folded, conflicts } = selectConventions(project, prompt);
  meta.conflicts = conflicts.length;
  for (const c of conflicts) {
    notes.push({
      kind: "project-conflict",
      why: `Left out a rule from your project's ${project.source} ("${c}") because your own words say otherwise — your words win.`,
    });
  }
  if (project.redactions > 0) {
    notes.push({
      kind: "project-redacted",
      why: `Removed ${project.redactions} secret-looking value${project.redactions === 1 ? "" : "s"} from ${project.source} before using it — secrets never go into a prompt.`,
    });
  }
  if (folded.length === 0) {
    if (conflicts.length === 0) {
      notes.push({
        kind: "project-memory",
        why: `Checked your project's ${project.source} — none of its rules matched this ask, so nothing was added.`,
      });
    }
    return { ...base, changes: [...base.changes, ...notes], project: meta };
  }
  meta.folded = folded.length;
  const section = `## Project conventions (from ${project.source})\n${folded.map((f) => `- ${sentence(f)}`).join("\n")}`;
  notes.unshift({
    kind: "project-memory",
    why: `Added from your project's ${project.source}: ${folded.map((f) => `"${f}"`).join("; ")} — delete any line you don't want before sending.`,
  });
  if (project.truncated) {
    notes.push({
      kind: "project-truncated",
      why: `Your ${project.source} is long, so PromptUp read a capped amount and folded in at most ${PROJECT_CONVENTION_CAP} rules — the rest was left out openly, not silently.`,
    });
  }
  return {
    ...base,
    improved: `${base.improved.replace(/\s+$/, "")}\n\n${section}`,
    changes: [...base.changes, ...notes],
    project: meta,
  };
}
