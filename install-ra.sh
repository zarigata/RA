#!/usr/bin/env bash
# FeverBug one-liner remote installer — curl -fsSL https://raw.githubusercontent.com/zarigata/RA/main/install-ra.sh | bash
#
# Detects OS + package-manager flavor, installs prerequisites (git, bun),
# clones FeverBug (formerly RA), runs the repo's ./install, and puts
# `feverbug` (plus legacy `ra` / `anubis`) on PATH.
# Safe to re-run: existing clones are updated (git pull --ff-only).
# Pinned install: fetch this script at a commit and set
# RA_REPO_COMMIT=<full 40-char hash> — the tree is verified to be
# exactly that commit before ./install runs (pin wins over
# RA_REPO_REF). Unset, the moving main branch is installed.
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
# P10.6c: exact-commit pin. Validate before any clone/fetch so a
# hostile or abbreviated value installs nothing.
REPO_COMMIT=""
if [[ -n "${RA_REPO_COMMIT:-}" ]]; then
  REPO_COMMIT="$(printf '%s' "$RA_REPO_COMMIT" | tr 'A-F' 'a-f')"
  [[ "$REPO_COMMIT" =~ ^[0-9a-f]{40}$ ]] \
    || die "RA_REPO_COMMIT must be a full 40-character commit hash (got: $RA_REPO_COMMIT)"
fi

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
  # P10.6(c) bun bootstrap pinning/verification: never pipe a remote
  # script to a shell. Download the pinned Bun release zip, verify its
  # SHA256 (operator RA_BUN_SHA256 exact pin wins; otherwise the
  # release's SHASUMS256.txt line — same-origin integrity + version
  # pinning, labelled as such), extract, and version-verify before the
  # binary is ever executed. Any mismatch refuses by name and installs
  # nothing. PROVISIONAL pin (director may bump): 1.4.5; override with
  # RA_BUN_VERSION=x.y.z. RA_BUN_DOWNLOAD_BASE (https:// or file://
  # only, no embedded credentials) serves CI/mirrors. An existing bun
  # on PATH is never touched or upgraded by this installer.
  # Signed checksums (P10.6c): RA_BUN_GPG_KEYRING=/path/to/keyring.gpg
  # makes the installer also fetch SHASUMS256.txt.asc and verify it
  # against that operator-supplied keyring (gpgv, else gpg) before the
  # checksum line is trusted — any failure refuses by name and installs
  # nothing; verification is never silently skipped. No signing key is
  # embedded (an unverified embedded key would be theatre), so
  # RA_BUN_REQUIRE_SIGNATURE=1 without a keyring refuses and names the
  # missing piece. Unset, behaviour is exactly the checksum flow above.
  BUN_PIN_VERSION="1.4.5"
  BUN_VERSION="${RA_BUN_VERSION:-$BUN_PIN_VERSION}"
  [[ "$BUN_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || die "RA_BUN_VERSION must be a plain version like $BUN_PIN_VERSION (got: $BUN_VERSION)"
  BUN_ARCH="$(uname -m)"
  BUN_TARGET=""
  case "$OS/$BUN_ARCH" in
    Darwin/arm64)  BUN_TARGET="darwin-aarch64" ;;
    Darwin/x86_64)
      BUN_TARGET="darwin-x64"
      # Baseline (no AVX2) is the safe default unless AVX2 is proven.
      sysctl -n machdep.cpu.leaf7_features 2>/dev/null | grep -q "AVX2" \
        || BUN_TARGET="darwin-x64-baseline"
      ;;
    Linux/x86_64|Linux/aarch64|Linux/arm64)
      if [[ "$BUN_ARCH" == "x86_64" ]]; then BUN_TARGET="linux-x64"; else BUN_TARGET="linux-aarch64"; fi
      if [[ "$FLAVOR" == "apk" ]] || ldd --version 2>&1 | grep -qi "musl"; then
        BUN_TARGET="$BUN_TARGET-musl"
      fi
      if [[ "$BUN_ARCH" == "x86_64" ]] && ! grep -qw "avx2" /proc/cpuinfo 2>/dev/null; then
        BUN_TARGET="$BUN_TARGET-baseline"
      fi
      ;;
    *) die "unsupported architecture for bun bootstrap: $OS/$BUN_ARCH — install bun manually, then re-run" ;;
  esac
  BUN_ASSET="bun-$BUN_TARGET.zip"
  BUN_BASE="${RA_BUN_DOWNLOAD_BASE:-https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION}"
  case "$BUN_BASE" in
    https://*|file://*) ;;
    *) die "RA_BUN_DOWNLOAD_BASE must start with https:// or file:// (got: $BUN_BASE)" ;;
  esac
  case "$BUN_BASE" in
    *://*@*) die "RA_BUN_DOWNLOAD_BASE must not embed credentials" ;;
  esac
  BUN_KEYRING="${RA_BUN_GPG_KEYRING:-}"
  case "${RA_BUN_REQUIRE_SIGNATURE:-}" in
    ""|0) ;;
    1)
      [[ -n "$BUN_KEYRING" ]] \
        || die "RA_BUN_REQUIRE_SIGNATURE=1 needs RA_BUN_GPG_KEYRING=/path/to/keyring.gpg (no bun signing key is embedded — supply a keyring you trust) — refusing to install bun without signature verification"
      ;;
    *) die "RA_BUN_REQUIRE_SIGNATURE must be 1, 0, or unset (got: ${RA_BUN_REQUIRE_SIGNATURE})" ;;
  esac
  if [[ -n "$BUN_KEYRING" ]]; then
    [[ -f "$BUN_KEYRING" && -s "$BUN_KEYRING" ]] \
      || die "RA_BUN_GPG_KEYRING must name a non-empty keyring file (got: $BUN_KEYRING) — refusing to install bun without signature verification"
    needs gpgv || needs gpg \
      || die "RA_BUN_GPG_KEYRING is set but neither gpgv nor gpg is on PATH — refusing to skip bun signature verification (install gnupg, or unset RA_BUN_GPG_KEYRING)"
  fi
  needs curl || die "curl is required to bootstrap bun — install curl (or bun), then re-run"
  export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
  BUN_TMP="$(mktemp -d)" || die "could not create a temp dir for the bun bootstrap"
  trap 'rm -rf "$BUN_TMP"' EXIT
  say "installing bun $BUN_VERSION ($BUN_TARGET, checksum-verified)"
  BUN_CURL_OPTS=(-fsSL)
  [[ "$BUN_BASE" == https://* ]] && BUN_CURL_OPTS+=(--proto '=https' --tlsv1.2)
  curl "${BUN_CURL_OPTS[@]}" -o "$BUN_TMP/$BUN_ASSET" "$BUN_BASE/$BUN_ASSET" \
    || die "bun download failed: $BUN_BASE/$BUN_ASSET (offline, or pinned version $BUN_VERSION has no $BUN_TARGET build?)"
  BUN_PIN_SHA=""
  if [[ -n "${RA_BUN_SHA256:-}" ]]; then
    BUN_PIN_SHA="$(printf '%s' "$RA_BUN_SHA256" | tr 'A-F' 'a-f')"
    [[ "$BUN_PIN_SHA" =~ ^[0-9a-f]{64}$ ]] \
      || die "RA_BUN_SHA256 must be 64 hex characters"
  fi
  if [[ -z "$BUN_PIN_SHA" || -n "$BUN_KEYRING" ]]; then
    # SHASUMS is fetched when there is no exact pin, and also when a
    # keyring is set (the signed file must agree with the pin — two
    # independent anchors, either disagreeing refuses).
    curl "${BUN_CURL_OPTS[@]}" -o "$BUN_TMP/SHASUMS256.txt" "$BUN_BASE/SHASUMS256.txt" \
      || die "bun checksum download failed: $BUN_BASE/SHASUMS256.txt — refusing to install unverified bun"
    if [[ -n "$BUN_KEYRING" ]]; then
      curl "${BUN_CURL_OPTS[@]}" -o "$BUN_TMP/SHASUMS256.txt.asc" "$BUN_BASE/SHASUMS256.txt.asc" \
        || die "bun checksum signature download failed: $BUN_BASE/SHASUMS256.txt.asc — refusing to install bun without signature verification"
      if needs gpgv; then
        gpgv --quiet --keyring "$BUN_KEYRING" \
          "$BUN_TMP/SHASUMS256.txt.asc" "$BUN_TMP/SHASUMS256.txt" 2>/dev/null \
          || die "bun SHASUMS256.txt signature verification failed against RA_BUN_GPG_KEYRING — refusing to install unverified bun"
      else
        mkdir -p "$BUN_TMP/gnupg" && chmod 700 "$BUN_TMP/gnupg"
        gpg --batch --quiet --homedir "$BUN_TMP/gnupg" --no-default-keyring \
          --keyring "$BUN_KEYRING" --trust-model always \
          --verify "$BUN_TMP/SHASUMS256.txt.asc" "$BUN_TMP/SHASUMS256.txt" 2>/dev/null \
          || die "bun SHASUMS256.txt signature verification failed against RA_BUN_GPG_KEYRING — refusing to install unverified bun"
      fi
      say "bun checksum signature verified (SHASUMS256.txt.asc)"
    fi
    BUN_EXPECTED="$(awk -v a="$BUN_ASSET" '$2 == a || $2 == "*" a { print tolower($1); exit }' "$BUN_TMP/SHASUMS256.txt")"
    [[ "$BUN_EXPECTED" =~ ^[0-9a-f]{64}$ ]] \
      || die "SHASUMS256.txt has no valid SHA256 line for $BUN_ASSET — refusing to install unverified bun"
    if [[ -n "$BUN_PIN_SHA" && "$BUN_PIN_SHA" != "$BUN_EXPECTED" ]]; then
      die "RA_BUN_SHA256 pin does not match the signed SHASUMS256.txt line for $BUN_ASSET — refusing to install unverified bun"
    fi
  else
    BUN_EXPECTED="$BUN_PIN_SHA"
  fi
  if needs sha256sum; then
    BUN_ACTUAL="$(sha256sum "$BUN_TMP/$BUN_ASSET" | awk '{ print tolower($1) }')"
  elif needs shasum; then
    BUN_ACTUAL="$(shasum -a 256 "$BUN_TMP/$BUN_ASSET" | awk '{ print tolower($1) }')"
  elif needs openssl; then
    BUN_ACTUAL="$(openssl dgst -sha256 "$BUN_TMP/$BUN_ASSET" | awk '{ print tolower($NF) }')"
  else
    die "no SHA256 tool found (sha256sum, shasum, or openssl) — refusing to install unverified bun"
  fi
  [[ "$BUN_ACTUAL" == "$BUN_EXPECTED" ]] \
    || die "bun checksum mismatch for $BUN_ASSET (expected $BUN_EXPECTED, got $BUN_ACTUAL) — refusing to install unverified bun"
  mkdir -p "$BUN_TMP/extract"
  if needs unzip; then
    unzip -q -o "$BUN_TMP/$BUN_ASSET" -d "$BUN_TMP/extract" \
      || die "bun archive extraction failed ($BUN_ASSET)"
  elif needs python3; then
    python3 -m zipfile -e "$BUN_TMP/$BUN_ASSET" "$BUN_TMP/extract" \
      || die "bun archive extraction failed ($BUN_ASSET)"
  elif needs busybox; then
    busybox unzip -q -o "$BUN_TMP/$BUN_ASSET" -d "$BUN_TMP/extract" \
      || die "bun archive extraction failed ($BUN_ASSET)"
  else
    die "no unzip tool found (unzip, python3, or busybox) — install one (or bun), then re-run"
  fi
  BUN_EXTRACTED="$BUN_TMP/extract/bun-$BUN_TARGET/bun"
  [[ -f "$BUN_EXTRACTED" ]] \
    || die "bun archive $BUN_ASSET did not contain bun-$BUN_TARGET/bun — refusing to install"
  mkdir -p "$BUN_INSTALL/bin"
  cp "$BUN_EXTRACTED" "$BUN_INSTALL/bin/.bun.tmp" \
    && chmod 755 "$BUN_INSTALL/bin/.bun.tmp" \
    && mv "$BUN_INSTALL/bin/.bun.tmp" "$BUN_INSTALL/bin/bun" \
    || die "could not install bun into $BUN_INSTALL/bin"
  BUN_GOT="$("$BUN_INSTALL/bin/bun" --version 2>/dev/null || true)"
  if [[ "$BUN_GOT" != "$BUN_VERSION" ]]; then
    rm -f "$BUN_INSTALL/bin/bun"
    die "installed bun reports version '${BUN_GOT:-unknown}', expected pinned $BUN_VERSION — removed it, refusing to continue"
  fi
  rm -rf "$BUN_TMP"
  trap - EXIT
  export PATH="$BUN_INSTALL/bin:$PATH"
  needs bun || die "bun installed but not on PATH — open a new shell and re-run"
fi

# ---- clone / update FeverBug ----------------------------------------------------
# RA_REPO_URL / RA_REPO_REF let CI (and forks) install a pinned tree instead
# of main — unset, the public default applies.
REPO_URL="${RA_REPO_URL:-$REPO_URL}"
FETCH_REF="${REPO_COMMIT:-${RA_REPO_REF:-main}}"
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
  git -C "$DEST_DIR" fetch -q origin "$FETCH_REF" || die "git fetch failed (offline, or ref '$FETCH_REF' does not exist?${REPO_COMMIT:+ RA_REPO_COMMIT pin not found in the remote})"
  # P10.6c: never silently destroy local work on update. A dirty tree
  # or local commits ahead of the fetched ref stop the update unless
  # the user explicitly forces it (RA_INSTALL_FORCE=1).
  if [[ "${RA_INSTALL_FORCE:-}" != "1" ]]; then
    if [[ -n "$(git -C "$DEST_DIR" status --porcelain)" ]]; then
      die "existing clone at $DEST_DIR has uncommitted changes — commit/stash them, or re-run with RA_INSTALL_FORCE=1 to discard"
    fi
    AHEAD="$(git -C "$DEST_DIR" rev-list --count FETCH_HEAD..HEAD 2>/dev/null || echo 0)"
    # An explicit RA_REPO_COMMIT pin is the operator ordering this
    # exact tree (incl. moving back); it authorizes the reset.
    # A dirty tree above is still refused without RA_INSTALL_FORCE.
    if [[ "$AHEAD" != "0" && -z "$REPO_COMMIT" ]]; then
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
  if [[ -n "${RA_REPO_REF:-}" || -n "$REPO_COMMIT" ]]; then
    git -C "$DEST_DIR" fetch -q origin "$FETCH_REF" \
      || die "fetch of '$FETCH_REF' failed (ref does not exist?${REPO_COMMIT:+ RA_REPO_COMMIT pin not found in the remote}) — clone left at $DEST_DIR, fix the pin/ref and re-run"
    git -C "$DEST_DIR" reset -q --hard FETCH_HEAD \
      || die "checkout of '$FETCH_REF' failed in $DEST_DIR"
  fi
fi

# ---- pin verification + artifact checksum (before ./install) --------------
INSTALLED_COMMIT="$(git -C "$DEST_DIR" rev-parse HEAD 2>/dev/null || true)"
[[ "$INSTALLED_COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "cannot read installed commit in $DEST_DIR — refusing to run ./install"
if [[ -n "$REPO_COMMIT" && "$INSTALLED_COMMIT" != "$REPO_COMMIT" ]]; then
  die "RA_REPO_COMMIT pin mismatch: wanted $REPO_COMMIT but $DEST_DIR is at $INSTALLED_COMMIT — refusing to run ./install"
fi
say "installed commit: $INSTALLED_COMMIT"
if [[ -f "$DEST_DIR/install-ra.sh" ]]; then
  if needs sha256sum; then INSTALLER_SHA="$(sha256sum "$DEST_DIR/install-ra.sh" | awk '{ print tolower($1) }')"
  elif needs shasum; then INSTALLER_SHA="$(shasum -a 256 "$DEST_DIR/install-ra.sh" | awk '{ print tolower($1) }')"
  elif needs openssl; then INSTALLER_SHA="$(openssl dgst -sha256 "$DEST_DIR/install-ra.sh" | awk '{ print tolower($NF) }')"
  else INSTALLER_SHA=""; fi
  [[ -n "$INSTALLER_SHA" ]] && say "install-ra.sh sha256: $INSTALLER_SHA"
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
