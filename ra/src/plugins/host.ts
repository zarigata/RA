import { join } from "node:path";
import { PLUGINS_DIR } from "../paths.ts";
import { redact } from "../../../anubis/src/redact.ts";
import { redactHookValueCounted } from "../redact-value.ts";
import { truncate } from "../../../anubis/src/truncate.ts";
import { enhancePrompt } from "../tier.ts";
import { roleDisplayName } from "../../../anubis/src/ui.ts";

type HookFn = (input: Record<string, unknown>, output: Record<string, unknown>) => Promise<void>;

/** Render a hook failure for stderr: never throws, never leaks. Non-Error
 *  throws are named by type only (String() on a hostile/cyclic object can
 *  throw or dump payload); overlong messages are dropped whole by length
 *  so no partial secret fragment survives a cut; the rest is redacted
 *  before truncation for the same reason. */
function boundedHookError(e: unknown): string {
  try {
    const msg = e instanceof Error ? e.message : typeof e === "string" ? e : null;
    if (msg === null) return `[non-Error throw: ${typeof e}]`;
    if (msg.length > 65_536) return `[error message truncated: ${msg.length} chars]`;
    return truncate(redact(msg).text, 200);
  } catch {
    return "[unreadable error]";
  }
}

const PLUGIN_EXPORT: Record<string, string> = {
  horus: "HorusPlugin",
  vibeguard: "VibeguardPlugin",
  dcp: "DcpPlugin",
  "cost-tracker": "CostTrackerPlugin",
  notify: "NotifyPlugin",
  moa: "MoaPlugin",
  router: "RouterPlugin",
  lan: "LanPlugin",
  papyrus: "PapyrusPlugin",
};

export class PluginHost {
  private hooks = new Map<string, HookFn[]>();

  async load(pluginNames: string[]): Promise<void> {
    for (const name of pluginNames) {
      try {
        const mod = await import(join(PLUGINS_DIR, `${name}.ts`));
        const exportName = PLUGIN_EXPORT[name] ?? "default";
        const factory = mod[exportName] ?? mod.default;
        if (typeof factory !== "function") continue;
        const plugin = await factory({ client: {} });
        if (plugin && typeof plugin === "object") {
          for (const [hook, fn] of Object.entries(plugin)) {
            if (typeof fn === "function") this.on(hook, fn as HookFn);
          }
        }
      } catch {
        /* plugin optional */
      }
    }
    // Built-in compression hooks
    this.on("tui.prompt.append", async (input, output) => {
      const text = String((input as { text?: string }).text ?? "");
      (output as { text?: string }).text = enhancePrompt(text);
    });
    this.on("tool.execute.before", async (input, output) => {
      const tool = String((input as { tool?: string }).tool ?? "");
      if (tool !== "bash" && tool !== "read") return;
      const args = ((output as { args?: unknown }).args ?? (input as { args?: unknown }).args) as Record<string, string> | undefined;
      if (!args) return;
      // Bounded walker, never throws: the old redact(JSON.stringify(args))
      // threw TypeError out of emit() on cyclic/BigInt args and scanned
      // huge args unbounded (W1-m residual, proven 2026-12-21). Clean
      // args keep identity; secret-bearing args get the redacted copy;
      // unscannable args (truncated/circular/unreadable markers) fail
      // closed PROVISIONAL with the bounded copy rather than executing
      // content vibeguard could not fully inspect.
      const r = redactHookValueCounted(args);
      if (r.redactions > 0 || r.truncated) {
        (output as { args?: unknown }).args = r.value;
        console.error(`\x1b[2m[plugin] vibeguard redacted ${r.redactions} secret(s) in ${tool} args${r.truncated ? " (bounded: unscannable part replaced)" : ""}\x1b[0m`);
      }
    });
    this.on("message.part.updated", async (_input, output) => {
      const part = (output as { part?: { text?: string } }).part;
      if (part?.text) part.text = truncate(part.text, 20000);
    });
    // Expanded hook surface: agent lifecycle events
    this.on("agent.turn.start", async (input, _output) => {
      const role = String((input as { role?: string }).role ?? "");
      const task = String((input as { task?: string }).task ?? "");
      if (role) console.error(`\x1b[2m[plugin] agent ${roleDisplayName(role)} starting: ${task.slice(0, 60)}\x1b[0m`);
    });
    this.on("agent.turn.end", async (input, _output) => {
      const role = String((input as { role?: string }).role ?? "");
      const model = String((input as { model?: string }).model ?? "");
      if (role) console.error(`\x1b[2m[plugin] agent ${roleDisplayName(role)} done (${model})\x1b[0m`);
    });
    // Hook: before file write — allows plugins to validate or transform content
    this.on("tool.write.before", async (input, output) => {
      const filename = String((input as { file?: string }).file ?? "");
      const content = String((input as { content?: string }).content ?? "");
      const r = redact(content);
      if (r.count > 0) {
        (output as { content?: string }).content = r.text;
        console.error(`\x1b[2m[plugin] vibeguard redacted ${r.count} secret(s) in ${filename}\x1b[0m`);
      }
    });
    // Hook: after file write — allows plugins to trigger diagnostics or indexing
    this.on("tool.write.after", async (input, _output) => {
      const filename = String((input as { file?: string }).file ?? "");
      if (filename) {
        // Could trigger diagnostics, reindex, etc. — kept lightweight for now.
      }
    });
    // Hook: session events
    this.on("session.save", async (input, _output) => {
      const cwd = String((input as { cwd?: string }).cwd ?? "");
      // Plugins can observe session saves (e.g. for backup/sync)
    });
    // Hook: model fallback
    this.on("model.fallback", async (input, _output) => {
      const from = String((input as { from?: string }).from ?? "");
      const to = String((input as { to?: string }).to ?? "");
      const reason = String((input as { reason?: string }).reason ?? "");
      if (from && to) console.error(`\x1b[2m[plugin] model fallback: ${from} → ${to} (${reason})\x1b[0m`);
    });
  }

  on(hook: string, fn: HookFn): void {
    if (!this.hooks.has(hook)) this.hooks.set(hook, []);
    this.hooks.get(hook)!.push(fn);
  }

  async emit(hook: string, input: Record<string, unknown>, output: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    // Per-hook isolation (W1-m residual, proven 2026-12-21): plugins are
    // optional (load() swallows their failures), but a throwing hook used
    // to escape emit() — skipping every later hook (including the built-in
    // vibeguard, registered after plugins in load()), crashing the awaited
    // appendPrompt path, and surfacing as an unhandled rejection on the
    // void agent.turn.* emits, with any secret in the error propagated raw.
    // PROVISIONAL semantics: a failed hook is named on stderr (bounded,
    // redacted), later hooks still run, mutations made before the throw
    // are retained, and emit() itself never throws for a hook failure.
    for (const fn of [...(this.hooks.get(hook) ?? [])]) {
      try {
        await fn(input, output);
      } catch (e) {
        console.error(`\x1b[2m[plugin] hook ${hook.slice(0, 128)} failed (isolated, later hooks still run): ${boundedHookError(e)}\x1b[0m`);
      }
    }
    return output;
  }

  async appendPrompt(text: string): Promise<string> {
    const out = await this.emit("tui.prompt.append", { text }, { text });
    return String(out.text ?? text);
  }

  /** All known hook names that plugins can register for. */
  static readonly KNOWN_HOOKS = [
    "tui.prompt.append",       // before sending prompt to model
    "tui.command.execute",      // when a slash command is dispatched
    "tool.execute.before",      // before any tool runs
    "tool.execute.after",       // after any tool runs (imported PostToolUse)
    "tool.write.before",        // before writing a file (can transform content)
    "tool.write.after",         // after writing a file (can trigger diagnostics)
    "tool.edit.before",         // before editing a file
    "tool.edit.after",          // after editing a file
    "message.part.updated",     // when a message part is updated (can truncate)
    "agent.turn.start",         // when an agent turn begins
    "agent.turn.end",           // when an agent turn ends
    "session.start",            // imported Claude SessionStart handlers
    "session.end",              // imported Claude SessionEnd handlers
    "context.compact",          // imported Claude PreCompact handlers
    "session.save",             // when a session is persisted
    "model.fallback",           // when a model falls back to another
  ] as const;

  /** List currently registered hooks. */
  registeredHooks(): string[] {
    return [...this.hooks.keys()];
  }
}
