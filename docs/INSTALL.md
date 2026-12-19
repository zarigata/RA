# Installing FeverBug

FeverBug (formerly RA — Relic Agent) is a Bun + TypeScript runtime
with zero npm runtime dependencies. It installs from a git clone on
every platform; `ra update --apply` fast-forwards the clone. The
`feverbug` command and the legacy `ra` / `anubis` commands dispatch
the same CLI — examples below use `ra`, and `feverbug` works in its
place. Repository, installer filename, environment variables
(`RA_*`), and state paths (`~/.ra`, `ra.json`) keep their legacy
names for compatibility.

## macOS / Linux

```sh
curl -fsSL https://raw.githubusercontent.com/zarigata/RA/main/install-ra.sh | bash
```

Or manually:

```sh
git clone https://github.com/zarigata/RA.git ~/RA
cd ~/RA && ./install
ra doctor
```

The one-liner installs Bun if missing — a pinned release zip,
SHA256-verified before anything executes (never a piped remote
script; `RA_BUN_VERSION` / `RA_BUN_SHA256` override the pin).
For signed checksums, set `RA_BUN_GPG_KEYRING=/path/to/keyring.gpg`
(a keyring you trust — no signing key is embedded): the installer
then also verifies `SHASUMS256.txt.asc` against it and refuses by
name on any failure; `RA_BUN_REQUIRE_SIGNATURE=1` makes a missing
keyring a refusal instead of a silent skip.
`./install` requires Bun on PATH, links `feverbug` (plus legacy
`ra` / `anubis`) onto your PATH, and runs a first-run setup scan.
Re-running is safe.

## Windows

FeverBug runs on Windows through Bun. Two supported routes:

### Route 1 — WSL2 (recommended)

1. Install WSL2 with a Linux distro (`wsl --install` in an elevated
   PowerShell, then restart).
2. Inside the distro, run the macOS/Linux one-liner above.
3. Keep your repos inside the Linux filesystem (`~/...`) for full
   speed; `/mnt/c/...` works but is slower.

This route gets the full FeverBug surface, including the OS command
sandbox (bubblewrap) when installed.

### Route 2 — Native Windows (Bun for Windows)

1. Install [Bun for Windows](https://bun.sh) and Git for Windows.
2. Clone and install from PowerShell:

```powershell
git clone https://github.com/zarigata/RA.git $HOME\RA
cd $HOME\RA
bun install --cwd ra
# add ra\bin to PATH, or call it directly:
.\ra\bin\ra.cmd doctor
```

3. Shell completions: `ra completions powershell >> $PROFILE`.

**Native-Windows limits (explicit, by design):**

- There is no OS sandbox backend on Windows. FeverBug says so in
  `ra doctor` and `ra permissions`, and commands run unsandboxed
  only when you set `"sandbox": { "allow_unsandboxed": true }` in
  `ra.json` — explicit consent, never silent. File-access rules
  (workspace boundaries, permission modes, approvals) still apply.
- MCP servers and hooks run outside the sandbox on every platform
  (they are your own configured code); FeverBug discloses this in
  `ra permissions`.
- The TUI needs a terminal with ANSI + mouse support: Windows
  Terminal works; legacy `cmd.exe` falls back to the readline TUI.

## First run

```sh
ra init      # detect providers, write config + AGENTS.md, doctor pass
ra           # open the TUI
ra run "fix the failing test" --verify   # headless
```

`ra init` is idempotent: it never overwrites an existing `ra.json`
or `AGENTS.md`. Provider keys are configured with `ra auth login
<provider>` and stored as `{env:VAR}` templates — FeverBug never writes a
literal secret to disk.

## Updating

```sh
ra update            # check for a newer release
ra update --apply    # fast-forward the clone (refuses on a dirty tree)
```
