# RA — Lifecycle Hooks (P4.8)

Deterministic, user-declared gates around agent actions. A hook is a
command RA runs at a lifecycle event; a **blocking** hook can refuse
the action, and the refusal reaches the model as a tool error it can
react to — never a crash. Hooks are how you make policy ("never write
`.env`", "run the scoped test after every edit", "no subagent starts
while the battery runs") mechanical instead of prompt-deep.

Native hooks live in the `hooks` array of `ra.json`, and per-pack in
a pack's `hooks` field. They are separate from *imported* plugin
hooks (`ra plugins`, `plugin_runtime.hooks`): imported hooks are
Claude-format shell commands behind an opt-in policy; native hooks
are argv commands with an explicit blocking flag. Both can fire on
the same run — at turn start the imported prompt guard runs first
(its historical seam), then native hooks; in the tool path imported
`tool.execute.before` fires pre-split, native `PreToolUse` fires on
the repaired single-block call. First block wins within each system.

## Event surface

| Event | Fires | Can block | Payload extras |
| --- | --- | --- | --- |
| `SessionStart` | once per agent run, after model/harness resolution | yes — aborts the run | `agent` |
| `UserPromptSubmit` | when a task/turn prompt is submitted | yes — aborts the turn | `prompt.summary`, `agent` |
| `PreToolUse` | before a tool call executes (repaired, normalized, single-block) | yes | `tool` (incl. full `input`), `agent` |
| `PostToolUse` | after a tool executed | no — observe + annotate | `tool`, `result` |
| `PreEdit` | immediately before WRITE/EDIT/MULTIEDIT applies (after RA's own permission checks) | yes — file untouched | `tool`, `edit.path/verb`, `agent` |
| `Stop` | when the agent returns DONE | yes — agent continues (max 3 refusals/task) | `result`, `budget` |
| `SubagentStart` | before a subagent spawns (runner TASK, Legion, MoA) | yes — spawn denied | `subagent` (role/kind/model/profile), `budget` |
| `SubagentStop` | after a subagent finishes | no — annotate | `subagent`, `result` |
| `PreCompact` | before context compaction folds history | yes — skips this compaction | `budget` (pressure, tokens) |
| `TaskComplete` | after a run returns | no — observe | `result` |

Every payload is typed JSON on the hook's stdin:
`{ event, sessionId, cwd, timestamp, tool?, edit?, prompt?, agent?, subagent?, budget?, result? }`.
Payloads are metadata-safe by construction: summaries are truncated
to 200 chars, every string passes the vibeguard secret redactor, and
neither env values nor transcripts are ever included. `tool.input`
(the full tool-call text) appears only on `PreToolUse`, where a hook
may return a replacement.

## Configuration

```jsonc
// ra.json
"hooks": [
  {
    "name": "protect-env",              // slug; shows as hook:protect-env
    "event": "PreEdit",
    "matcher": "write|edit|multiedit",  // tool-name glob (tool events only)
    "command": ["bun", "hooks/protect-env.ts"],  // argv — never a shell string
    "timeoutMs": 5000,                  // default 5000, max 60000
    "blocking": true,                   // default: gates block, observers watch
    "mode": "enforce"                   // or "shadow": record would-block, never block
  }
]
```

- **matcher**: glob over tool names — `*` wildcard, `|` alternation,
  case-insensitive, anchored (`wr*` matches `write`, `read` does not
  match `readonly`). Only `PreToolUse`/`PostToolUse`/`PreEdit` take a
  matcher; declaring one elsewhere is a config error.
- **command**: argv array, spawned directly (no shell, no string
  interpolation). A relative `command[0]` containing `/` resolves
  against the project root (pack root for pack hooks).
- **mode**: `"enforce"` (default) or `"shadow"` — the trust ramp.
  A shadow hook runs and its verdict is computed exactly as a
  blocking hook's (exit 2, JSON block, timeout, crash, and
  unparseable output all count as would-block; cannot-check never
  prompts or proceeds in shadow), but nothing is blocked and a
  `updatedInput` modify is recorded, never applied. Would-block /
  would-modify firings land in the audit JSONL, the Board node
  (brass `shadow-block` / `shadow-modify` badge, status done), the
  TUI hook strip, and an annotation on the result
  (`[hook:<name>] shadow: would block … (call proceeded; …)`), and
  later hooks still fire so every rule's verdict is on the record.
  The Board aggregates the live tree's verdicts (P9 639): Advanced
  shows exact firings/blocked/shadow would-block/would-modify counts
  above the agent tree, Starter shows a plain-words "Safety checks
  in practice mode" card when shadow verdicts exist. Counts only —
  hook names and reasons never enter the summary.
  Shadow needs a blockable event and cannot combine with
  `blocking: false` (both named config errors); on
  observer-default gates (`SessionStart`, `PreCompact`) shadow
  still computes the blocking verdict, so the ramp previews the
  real gate. Flip `mode` to `"enforce"` when the recorded verdicts
  look right. `ra hooks list` shows `shadow`; `ra hooks test`
  prints the verdict and exits 0.
- **blocking**: defaults to `true` for `UserPromptSubmit`,
  `PreToolUse`, `PreEdit`, `Stop`, `SubagentStart`; `false` for
  `SessionStart`, `PreCompact`, and the after-the-fact observers.
  `blocking: true` on `PostToolUse`/`SubagentStop`/`TaskComplete` is
  a config error — there is nothing left to stop.
- Validation is loud and named (`hooks[2].blocking: …`) at
  `ra config validate`, `ra hooks validate`, pack load, and runtime
  build — invalid hook config exits 3 (docs/EXIT_CODES.md), never
  silently not-fires.

Pack hooks (`"hooks": [...]` in `packs/<name>.json`) fire inside pack
Legion runs after `ra.json` hooks (user policy first), with source
`pack:<name>` in audit records and Board nodes.

## Decision protocol

The hook reads the payload JSON on stdin and answers via exit code
and/or stdout JSON:

| Hook outcome | Blocking hook | Observer hook |
| --- | --- | --- |
| exit 2 | **block** (reason: JSON `reason`, else stderr) | annotate (block request ignored — nothing left to stop) |
| stdout `{"decision":"block","reason":…}` | **block** | annotate |
| stdout `{"decision":"allow","updatedInput":"…"}` | allow + **modify** (PreToolUse only) | allow + modify |
| stdout `{"annotation":"…"}` | allow + annotation | allow + annotation |
| exit 0, plain stdout | allow | allow; on PostToolUse the text becomes an annotation |
| exit 0, broken JSON or unknown `decision` | **cannot-check** — see below | allow, audited `failed-open` with `check-failure:observer` |
| timeout / crash / other exit | **block** — `hook failed: …` (fail-closed) | allow, audited `failed-open` |

- **Cannot-check (P6.4)**: a hook that exits 0 but whose verdict
  cannot be read (stdout starts with `{` and does not parse, or
  `decision` is neither `allow` nor `block`) never becomes a
  silent allow. `RA_CHECK_FAILURE` selects the behaviour:
  `stop` (default) fails the firing closed — the tool is blocked
  with the unparseable reason named; `ask` routes to the run's
  approval surface when one is wired (no surface or a refusal =
  stop); `proceed` allows and stamps `check-failure:proceed …`
  into the firing reason, the audit JSONL and stderr. The same
  law covers RA's other check surfaces: bash commands that
  cannot be segmented (substitution, unbalanced quotes) and
  malformed rule `paths:` globs stop by name
  (`CheckUnavailableError`, exit 5) instead of proceeding
  unchecked. Compound bash commands are checked per segment —
  `git status && rm -rf /` cannot ride a `git*` allow.

- **Block**: the tool never executes. The model receives
  `Error: hook '<name>' blocked <tool>: <reason>` as the tool result
  and can react (choose another path, ask, stop). A blocked
  `SubagentStart` denies the spawn; a blocked `Stop` sends the agent
  back with the reason.
- **Modify** (`updatedInput`, PreToolUse only): RA validates the
  replacement against the tool grammar — same verb, exactly one tool
  call — then executes it and logs `[hook:<name> modified tool input]`
  into the result. A hook may rewrite arguments; it cannot smuggle a
  different tool. Multiple modifying hooks chain in declaration order.
- **Annotate**: annotation text rides the tool result
  (`[hook:<name>] …`) so the model sees it in the same turn.
- **Stop loop guard**: a Stop hook may refuse completion at most 3
  times per task; the 4th refusal completes anyway with the
  exhaustion annotated in the output. On the final step a block is
  annotated, not honored (no steps remain to continue).
- **Order**: matching hooks run sequentially in declaration order;
  first block wins, later hooks do not run.

## Safety + trust model

Hooks are **your code, with the same trust as your shell** — RA does
not sandbox them, and claims no network isolation it cannot enforce.
What RA guarantees is determinism and visibility:

- **Env scrubbed**: variables whose names match the secret pattern
  family (`api-key`, `token`, `secret`, `password`, `credential`,
  `auth`, `key`, …) never reach the hook process.
- **cwd confined**: the hook runs in the project root (pack root for
  pack hooks); a payload cwd outside the root fails the firing.
- **Output capped**: stdout/stderr truncated at 64KB each; the
  process is killed at `timeoutMs` (TERM, then KILL after 250ms) so a
  hook can never hang the agent.
- **Audit**: every firing appends a JSONL record to
  `~/.ra/hooks-audit.jsonl` (hook, event, action, reason, exit code,
  ms) and posts a Board tree node (`hook:<name>`, decision badge)
  when a daemon is listening.
- **Payloads redacted**: secret-shaped strings are replaced before
  stdin, so a hook cannot exfiltrate a key that appeared in a tool
  call it merely observed.

## CLI

```sh
ra hooks list [--pack NAME] [--json]        # resolved hooks + sources
ra hooks validate [--pack NAME]             # named errors, exit 3 on failure
ra hooks test PreToolUse --tool bash        # dry-fire with a synthetic payload
ra hooks test PreEdit --tool write --pack mmorpg
```

`ra hooks test` exits 5 when a blocking hook denies the firing, 0
when allowed, 2 on usage errors, 3 on invalid config.

## Examples (tested — `docs/examples/hooks/`)

Block writes to `.env` files:

```jsonc
{ "name": "protect-env", "event": "PreEdit", "matcher": "write|edit|multiedit",
  "command": ["bun", "docs/examples/hooks/protect-env.ts"] }
```

Run the scoped test after every edit (annotation reaches the model):

```jsonc
{ "name": "post-edit-tests", "event": "PostToolUse", "matcher": "write|edit|multiedit",
  "command": ["bun", "docs/examples/hooks/post-edit-tests.ts"], "timeoutMs": 60000 }
```

Log every tool call to `.ra/tool-use.jsonl`:

```jsonc
{ "name": "tool-logger", "event": "PostToolUse",
  "command": ["bun", "docs/examples/hooks/tool-logger.ts"] }
```

## Residuals

- Live-agent behavior (a real model reacting to hook blocks) is
  unproven until the live wave runs on a reachable endpoint; the
  gates themselves are offline-proven end-to-end (tests/hooks.test.ts).
- `PreToolUse` modify validation is grammar-level (verb + single
  block); per-tool argument schemas are enforced by the tool
  dispatch itself, whose errors the model already handles.
- Runner `SubagentStart` payloads carry the subagent role but not
  its resolved model (the spawn seam resolves models inside the
  child run); Legion and MoA payloads carry exact model + profile.
- The TUI surfaces hook blocks as tool errors in the transcript;
  a dedicated TUI hook panel is future work — the Board is the
  visual surface today.
