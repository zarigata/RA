#!/usr/bin/env bash
# RA one-liner remote installer — curl -fsSL https://raw.githubusercontent.com/zarigata/RA/main/install-ra.sh | bash
#
# Detects OS + package-manager flavor, installs prerequisites (git, bun),
# clones RA, runs the repo's ./install, and puts `ra` on PATH.
# Safe to re-run: existing clones are updated (git pull --ff-only).
set -euo pipefail

REPO_URL="https://github.com/zarigata/RA.git"
DEST_DIR="${RA_INSTALL_ROOT:-$HOME/RA}"
say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31minstall-ra:\033[0m %s\n' "$*" >&2; exit 1; }

say "RA — Relic Agent one-liner install"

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

# ---- clone / update RA ----------------------------------------------------
# RA_REPO_URL / RA_REPO_REF let CI (and forks) install a pinned tree instead
# of main — unset, the public default applies.
REPO_URL="${RA_REPO_URL:-$REPO_URL}"
if [[ -d "$DEST_DIR/.git" ]]; then
  say "updating existing clone at $DEST_DIR"
  git -C "$DEST_DIR" fetch -q origin "${RA_REPO_REF:-main}" || die "git fetch failed (offline?)"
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
  git -C "$DEST_DIR" reset -q --hard FETCH_HEAD
else
  say "cloning RA → $DEST_DIR"
  git clone -q --depth 1 "$REPO_URL" "$DEST_DIR"
  if [[ -n "${RA_REPO_REF:-}" ]]; then
    git -C "$DEST_DIR" fetch -q origin "$RA_REPO_REF"
    git -C "$DEST_DIR" reset -q --hard FETCH_HEAD
  fi
fi

# ---- repo install (PATH links + .env) --------------------------------------
say "running ./install (non-interactive; configure endpoints later with: ra doctor)"
"$DEST_DIR/install" --non-interactive

# ---- PATH persistence ------------------------------------------------------
add_path() { # add_path <shell-file> <export-line> — no-op when file absent
  [[ -f "$1" ]] || return 0
  grep -qs "$2" "$1" || printf '\n%s\n' "$2" >> "$1"
}
BIN_DIR="${RA_INSTALL_DIR:-$HOME/.local/bin}"
if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  say "adding $BIN_DIR to PATH"
  add_path "$HOME/.zshrc"  "export PATH=\"$BIN_DIR:\$PATH\""
  add_path "$HOME/.bashrc" "export PATH=\"$BIN_DIR:\$PATH\""
  export PATH="$BIN_DIR:$PATH"
fi
BUN_BIN="${BUN_INSTALL:-$HOME/.bun}/bin"
if [[ ":$PATH:" != *":$BUN_BIN:"* ]]; then
  add_path "$HOME/.zshrc"  "export BUN_INSTALL=\"\$HOME/.bun\"; export PATH=\"\$BUN_INSTALL/bin:\$PATH\""
  add_path "$HOME/.bashrc" "export BUN_INSTALL=\"\$HOME/.bun\"; export PATH=\"\$BUN_INSTALL/bin:\$PATH\""
  export PATH="$BUN_BIN:$PATH"
fi

# ---- verify ----------------------------------------------------------------
"$BIN_DIR/ra" --version

say "done. Type \033[1mra\033[0m to start (new shell, or: source ~/.zshrc)"
say "next: ra doctor  → add OLLAMA_LAN_URL / OLLAMA_API_KEY in $DEST_DIR/anubis/.env"
