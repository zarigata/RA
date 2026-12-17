#!/usr/bin/env bash
# FeverBug one-liner remote installer — curl -fsSL https://raw.githubusercontent.com/zarigata/RA/main/install-ra.sh | bash
#
# Detects OS + package-manager flavor, installs prerequisites (git, bun),
# clones FeverBug (formerly RA), runs the repo's ./install, and puts
# `feverbug` (plus legacy `ra` / `anubis`) on PATH.
# Safe to re-run: existing clones are updated (git pull --ff-only).
set -euo pipefail

REPO_URL="https://github.com/zarigata/RA.git"
say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31minstall-ra:\033[0m %s\n' "$*" >&2; exit 1; }

[[ -n "${HOME:-}" ]] || die "HOME is not set — cannot choose install paths"
# Relative install paths would bake a cwd-dependent PATH line into the
# shell rc and break in every other directory — refuse by name.
case "${RA_INSTALL_ROOT:-}" in
  ""|/*) ;;
  *) die "RA_INSTALL_ROOT must be an absolute path (got: $RA_INSTALL_ROOT)" ;;
esac
case "${RA_INSTALL_DIR:-}" in
  ""|/*) ;;
  *) die "RA_INSTALL_DIR must be an absolute path (got: $RA_INSTALL_DIR)" ;;
esac
DEST_DIR="${RA_INSTALL_ROOT:-$HOME/RA}"

say "FEVERBUG (formerly RA) one-liner install"

# ---- OS + flavor detection -----------------------------------------------
OS="$(uname -s)"
FLAVOR="unknown"
case "$OS" in
  Darwin) FLAVOR="darwin-brew" ;;
  Linux)
    . /etc/os-release 2>/dev/null || true
    for f in apt-get dnf yum pacman zypper apk; do
      command -v "$f" >/dev/null 2>&1 && { FLAVOR="$f"; break; }
    done
    [[ "$FLAVOR" == "unknown" ]] && [[ -n "${ID:-}" ]] && FLAVOR="$ID"
    ;;
  *) die "unsupported OS: $OS (macOS and Linux only)" ;;
esac
say "detected: $OS ($FLAVOR)"

needs() { command -v "$1" >/dev/null 2>&1; }

# ---- prerequisites --------------------------------------------------------
SUDO=""
[[ "$OS" == "Linux" ]] && [[ $EUID -ne 0 ]] && SUDO="sudo"

if ! needs git; then
  say "installing git"
  case "$FLAVOR" in
    apt-get|dnf|yum|zypper) $SUDO "$FLAVOR" install -y git ;;
    pacman)                 $SUDO pacman -Sy --noconfirm git ;;
    apk)                    $SUDO apk add git ;;
    darwin-brew)            xcode-select --install 2>/dev/null || true; die "restart after Xcode CLT install, then re-run" ;;
    *)                      die "git missing and no known package manager — install git, then re-run" ;;
  esac
fi

if ! needs bun; then
  say "installing bun"
  curl -fsSL https://bun.sh/install | bash
  export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
  export PATH="$BUN_INSTALL/bin:$PATH"
  needs bun || die "bun installed but not on PATH — open a new shell and re-run"
fi

# ---- clone / update FeverBug ----------------------------------------------------
# RA_REPO_URL / RA_REPO_REF let CI (and forks) install a pinned tree instead
# of main — unset, the public default applies.
REPO_URL="${RA_REPO_URL:-$REPO_URL}"
if [[ -d "$DEST_DIR/.git" ]]; then
  say "updating existing clone at $DEST_DIR"
  # An explicit RA_REPO_URL that disagrees with the clone's origin
  # must not silently update the old remote instead.
  if [[ -n "${RA_REPO_URL:-}" ]]; then
    ORIGIN_URL="$(git -C "$DEST_DIR" remote get-url origin 2>/dev/null || true)"
    norm_url() { local u="${1%/}"; printf '%s' "${u%.git}"; }
    if [[ -n "$ORIGIN_URL" && "$(norm_url "$ORIGIN_URL")" != "$(norm_url "$REPO_URL")" ]]; then
      die "existing clone at $DEST_DIR tracks $ORIGIN_URL but RA_REPO_URL is $REPO_URL — unset RA_REPO_URL to update it, or move the clone aside to install from the other repository"
    fi
  fi
  git -C "$DEST_DIR" fetch -q origin "${RA_REPO_REF:-main}" || die "git fetch failed (offline, or ref '${RA_REPO_REF:-main}' does not exist?)"
  # P10.6c: never silently destroy local work on update. A dirty tree
  # or local commits ahead of the fetched ref stop the update unless
  # the user explicitly forces it (RA_INSTALL_FORCE=1).
  if [[ "${RA_INSTALL_FORCE:-}" != "1" ]]; then
    if [[ -n "$(git -C "$DEST_DIR" status --porcelain)" ]]; then
      die "existing clone at $DEST_DIR has uncommitted changes — commit/stash them, or re-run with RA_INSTALL_FORCE=1 to discard"
    fi
    AHEAD="$(git -C "$DEST_DIR" rev-list --count FETCH_HEAD..HEAD 2>/dev/null || echo 0)"
    if [[ "$AHEAD" != "0" ]]; then
      die "existing clone at $DEST_DIR has $AHEAD local commit(s) not on the fetched ref — push/branch them, or re-run with RA_INSTALL_FORCE=1 to discard"
    fi
  fi
  git -C "$DEST_DIR" reset -q --hard FETCH_HEAD || die "update of $DEST_DIR to the fetched ref failed"
elif [[ -e "$DEST_DIR" ]] && { [[ ! -d "$DEST_DIR" ]] || [[ -n "$(ls -A "$DEST_DIR" 2>/dev/null)" ]]; }; then
  # Occupied by something that is not a FeverBug clone: never clone over
  # it, never delete it — refuse by name, contents untouched.
  die "install dir $DEST_DIR already exists and is not a git clone — move it aside, or set RA_INSTALL_ROOT to another absolute path"
else
  say "cloning FeverBug → $DEST_DIR"
  git clone -q --depth 1 "$REPO_URL" "$DEST_DIR" \
    || die "clone failed from $REPO_URL (offline, or repository does not exist / is not accessible?)"
  if [[ -n "${RA_REPO_REF:-}" ]]; then
    git -C "$DEST_DIR" fetch -q origin "$RA_REPO_REF" \
      || die "fetch of RA_REPO_REF '$RA_REPO_REF' failed (ref does not exist?) — clone left at $DEST_DIR, fix the ref and re-run"
    git -C "$DEST_DIR" reset -q --hard FETCH_HEAD \
      || die "checkout of RA_REPO_REF '$RA_REPO_REF' failed in $DEST_DIR"
  fi
fi

# ---- repo install (PATH links + .env) --------------------------------------
say "running ./install (non-interactive; configure endpoints later with: feverbug doctor)"
"$DEST_DIR/install" --non-interactive || die "repo ./install failed — see output above"

# ---- PATH persistence ------------------------------------------------------
add_path() { # add_path <shell-file> <export-line> — no-op when file absent
  [[ -f "$1" ]] || return 0
  grep -Fqs -- "$2" "$1" || printf '\n%s\n' "$2" >> "$1"
}
# A fresh account may have neither rc file; without one the PATH line
# would silently never persist. Create the current shell's rc.
if [[ ! -f "$HOME/.zshrc" && ! -f "$HOME/.bashrc" ]]; then
  case "${SHELL:-}" in
    */zsh) touch "$HOME/.zshrc" ;;
    *)     touch "$HOME/.bashrc" ;;
  esac
fi
BIN_DIR="${RA_INSTALL_DIR:-$HOME/.local/bin}"
# Always persist (grep-guarded, idempotent) — even when BIN_DIR is
# already on this shell's PATH, new shells still need the rc line.
add_path "$HOME/.zshrc"  "export PATH=\"$BIN_DIR:\$PATH\""
add_path "$HOME/.bashrc" "export PATH=\"$BIN_DIR:\$PATH\""
if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  say "adding $BIN_DIR to PATH"
  export PATH="$BIN_DIR:$PATH"
fi
BUN_HOME="${BUN_INSTALL:-$HOME/.bun}"
BUN_BIN="$BUN_HOME/bin"
# Only persist a bun PATH when bun actually lives there — a system
# bun elsewhere must not leave a bogus ~/.bun line in the rc.
if [[ -d "$BUN_BIN" ]]; then
  if [[ "$BUN_HOME" == "$HOME/.bun" ]]; then
    BUN_LINE="export BUN_INSTALL=\"\$HOME/.bun\"; export PATH=\"\$BUN_INSTALL/bin:\$PATH\""
  else
    BUN_LINE="export BUN_INSTALL=\"$BUN_HOME\"; export PATH=\"\$BUN_INSTALL/bin:\$PATH\""
  fi
  add_path "$HOME/.zshrc"  "$BUN_LINE"
  add_path "$HOME/.bashrc" "$BUN_LINE"
  if [[ ":$PATH:" != *":$BUN_BIN:"* ]]; then
    export PATH="$BUN_BIN:$PATH"
  fi
fi

# ---- verify ----------------------------------------------------------------
"$BIN_DIR/ra" --version || die "installed $BIN_DIR/ra failed its --version check"

say "done. Type \033[1mfeverbug\033[0m to start (legacy ra/anubis same CLI; open a new shell to pick up PATH)"
say "next: feverbug doctor  → add OLLAMA_LAN_URL / OLLAMA_API_KEY in $DEST_DIR/anubis/.env"
