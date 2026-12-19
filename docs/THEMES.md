# FeverBug themes

Builtin themes ship with FeverBug; pick one with `/theme` in the TUI
(the choice persists). You can also add your own.

## User theme files

Drop colours-only JSON files in `~/.ra/themes/` (one theme per file,
`*.json`). There is deliberately no project/cwd tier — a cloned repo
must never silently retheme your surfaces.

```json
{
  "name": "midnight-orchid",
  "foreground": "#e8e3ff",
  "background": "#14101f",
  "accent": "#ac91ff",
  "muted": "#9a92b8",
  "success": "#caff16",
  "warning": "#ffb454",
  "error": "#ff6b81"
}
```

Rules (a file that breaks one is refused by filename and skipped —
never a crash, never silently enabled):

- Exactly the eight fields above. Extra fields (including
  secret-shaped ones) or missing fields refuse the file: colours only.
- Every colour is strict `#rrggbb` hex.
- `name` matches `^[A-Za-z][A-Za-z0-9_-]{0,31}$`, must not collide
  with a builtin theme name, and must be unique across your files
  (first file in sorted order wins; later duplicates are refused).
- Foreground on background must clear a WCAG 4.5:1 contrast floor.
- `muted` below 4.5:1 on `background` is not refused — the TUI
  adapts it at paint time (blended toward the foreground until it
  clears 4.5:1, same as builtin themes like Pharaonic). The painted
  muted then differs from the authored value: `ra doctor` names
  adapted themes with their authored ratio, and the `/theme` picker
  marks them "muted adapted for readability". Author muted at or
  above 4.5:1 to keep it exactly as written.
- Caps: at most 32 files considered (sorted by filename), each at
  most 16 KiB, regular files only. Malformed JSON is refused.

## Seeing refusals

`ra doctor` reports user themes as the `config.user-themes` check:
none found (info), loaded names (pass), or every refused file with
its reason (fail, config-class exit). `ra doctor --json` carries the
same check machine-readably. Refused themes are skipped; builtin
themes are never shadowed and stay usable.
