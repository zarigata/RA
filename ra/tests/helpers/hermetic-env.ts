// Child-process environment for CLI-spawn prose tests (#13). These tests
// passed only on machines with no model server on the default ports and no
// terminal type set: the runtime probes an ambient localhost Ollama even
// when OLLAMA_*_URL points elsewhere, and TERM=dumb flips the output to the
// ASCII glyph set. This env removes both dependencies without skipping.
//
//   import { DEAD, hermeticEnv } from "./helpers/hermetic-env.ts";
//   spawnSync(process.execPath, [CLI, ...argv], { env: hermeticEnv(home) });

/** Provider URLs on a dead port, plus the switch that drops the runtime's
 *  hardcoded localhost fallback (anubis/src/ollama.ts smallOllamaUrls). */
export const DEAD = {
  OLLAMA_LAN_URL: "http://127.0.0.1:1",
  OLLAMA_LOCAL_URL: "http://127.0.0.1:1",
  LM_STUDIO_URL: "http://127.0.0.1:1",
  LLAMACPP_URL: "http://127.0.0.1:1",
  RA_LOCAL_ONLY: "1",
};

// Inherited state the CLI picks up: RA_* overrides (RA_CONFIG, RA_ASCII,
// RA_MODEL, ...), ANUBIS_*/OLLAMA_* variables, XDG config dirs, and any
// provider credential.
const LIVE_STATE = /^(RA_|ANUBIS_|OLLAMA_|LM_STUDIO_|LLAMACPP_|XDG_)|_(API_KEY|TOKEN)$/;

/** process.env minus live state, with an isolated HOME, DEAD provider
 *  URLs, and a real terminal type (a TERM=dumb parent shell must not
 *  select the ASCII glyphs). `extra` wins, so a test can still set one
 *  RA_* variable on purpose. */
export function hermeticEnv(
  home: string,
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !LIVE_STATE.test(key)) env[key] = value;
  }
  return { ...env, HOME: home, TERM: "xterm-256color", ...DEAD, ...extra };
}
