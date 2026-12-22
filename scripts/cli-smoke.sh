#!/usr/bin/env bash
# cli-smoke.sh — director-facing CLI surface, end to end (live-readiness
# 2026-12-05). Runs the commands a human actually types and asserts
# exit codes + key output per the contract (docs/EXIT_CODES.md).
# PASS/FAIL per check, summary at the end, non-zero exit on any FAIL.
#
# Environment notes: the doctor and legion no-provider checks run with
# an isolated HOME and dead provider URLs (DEAD below), so they hold on
# a machine that has a live localhost Ollama as well as one that has
# none (#13). The doctor check asserts the summary shape, not a pass.
# The feverdream probe check unsets FEVERDREAM_TOKEN and expects exit 4
# naming it — on token day that check flips to exit 0 only when the var
# is set in the caller's env (the script preserves a caller-set token
# for the probe check and reports which state it saw).
#
# Usage: scripts/cli-smoke.sh [--fast]   (--fast skips legion recorded)

set -u
cd "$(dirname "$0")/../ra" || exit 1
RA=(bun run src/cli.ts)
# Dead provider URLs + the switch that drops the runtime's hardcoded
# localhost fallback, for the checks that must see "no provider".
DEAD=(OLLAMA_LAN_URL=http://127.0.0.1:1 OLLAMA_LOCAL_URL=http://127.0.0.1:1 LM_STUDIO_URL=http://127.0.0.1:1 LLAMACPP_URL=http://127.0.0.1:1 RA_LOCAL_ONLY=1)
FAST=0
[ "${1:-}" = "--fast" ] && FAST=1

TMPREPO="$(mktemp -d)"
TMPHOME="$(mktemp -d)"
trap 'rm -rf "$TMPREPO" "$TMPHOME"' EXIT

PASS=0
FAIL=0
FAILED=()

check() { # check <name> <expected-exit> <output-pattern> <cmd...>
  local name="$1" want="$2" pattern="$3"
  shift 3
  local out code
  out="$("$@" 2>&1)"
  code=$?
  if [ "$code" -ne "$want" ]; then
    echo "FAIL $name — exit $code (wanted $want)"
    echo "$out" | head -5 | sed 's/^/     /'
    FAIL=$((FAIL + 1)); FAILED+=("$name")
    return
  fi
  if [ -n "$pattern" ] && ! printf '%s' "$out" | grep -q -- "$pattern"; then
    echo "FAIL $name — output lacks '$pattern'"
    echo "$out" | head -5 | sed 's/^/     /'
    FAIL=$((FAIL + 1)); FAILED+=("$name")
    return
  fi
  echo "PASS $name"
  PASS=$((PASS + 1))
}

check_any() { # check_any <name> <exit1,exit2> <pattern> <cmd...>
  local name="$1" wants="$2" pattern="$3"
  shift 3
  local out code
  out="$("$@" 2>&1)"
  code=$?
  case ",$wants," in
    *",$code,"*) ;;
    *)
      echo "FAIL $name — exit $code (wanted one of $wants)"
      echo "$out" | head -5 | sed 's/^/     /'
      FAIL=$((FAIL + 1)); FAILED+=("$name")
      return
      ;;
  esac
  if [ -n "$pattern" ] && ! printf '%s' "$out" | grep -q -- "$pattern"; then
    echo "FAIL $name — output lacks '$pattern'"
    echo "$out" | head -5 | sed 's/^/     /'
    FAIL=$((FAIL + 1)); FAILED+=("$name")
    return
  fi
  echo "PASS $name (exit $code)"
  PASS=$((PASS + 1))
}

echo "== help / version =="
check "help grouped"        0 "Bench:"            "${RA[@]}" help
check "help legion"         0 "legion run"        "${RA[@]}" help legion
check "help bench"          0 "coder-first"       "${RA[@]}" help bench
check "version"             0 "RA"                "${RA[@]}" version
check "unknown command"     2 "Did you mean"      "${RA[@]}" legionn

echo "== doctor / config / usage =="
check_any "doctor --summary shape" "0,4" "summary" "${RA[@]}" doctor --summary
check "doctor --json"       4 '"checks"'          env -u RA_CONFIG HOME="$TMPHOME" "${DEAD[@]}" "${RA[@]}" doctor --json
check "config validate"     0 "valid"             "${RA[@]}" config validate
check "usage lanes"         0 "leverage"          "${RA[@]}" usage

echo "== harness matrix =="
check "harness list"        0 "qwen3-coder-30b"   "${RA[@]}" harness list
check "harness show"        0 "qwen3-coder-30b"   "${RA[@]}" harness show qwen3-coder-30b
check "harness resolve"     0 "qwen3-coder-30b"   "${RA[@]}" harness resolve qwen3-coder-30b
check "harness smoke"       0 "PASS"              "${RA[@]}" harness smoke

echo "== packs / workflows =="
check "pack list"           0 "mmorpg"            "${RA[@]}" pack list
check "pack validate"       0 ""                  "${RA[@]}" pack validate
check "workflow list"       0 "pilot-fix"         "${RA[@]}" workflow list
check "workflow validate"   0 "valid"             "${RA[@]}" workflow validate

echo "== bench =="
check "bench plan (116)"    0 "116 cells"          "${RA[@]}" bench plan
check "bench plan --coder"  0 "first live smoke"  "${RA[@]}" bench plan --coder
check "bench controls"      0 "23/23"             "${RA[@]}" bench controls

echo "== provider probe (token-day gate) =="
if [ -n "${FEVERDREAM_TOKEN:-}" ]; then
  echo "NOTE FEVERDREAM_TOKEN is set in caller env — probe check expects live success"
  check "provider probe feverdream" 0 "feverdream" "${RA[@]}" provider probe feverdream --no-write
else
  check "provider probe feverdream (no token)" 4 "FEVERDREAM_TOKEN" env -u FEVERDREAM_TOKEN "${RA[@]}" provider probe feverdream
fi

echo "== legion run =="
echo "== experience (P7 M4) =="
check "experience list" 0 "experience" env HOME="$TMPHOME" "${RA[@]}" experience list
check "experience export gated" 2 "disabled by default" env HOME="$TMPHOME" "${RA[@]}" experience export --training
check "intelligence show (M3/M4 lines)" 0 "escalation (M3)" env HOME="$TMPHOME" "${RA[@]}" intelligence show
echo "== tribunal + observability (P7 M5) =="
check "intelligence observe" 0 "ladder:" env HOME="$TMPHOME" "${RA[@]}" intelligence observe
check "intelligence tribunal" 0 "quality tribunal" env HOME="$TMPHOME" "${RA[@]}" intelligence tribunal
check "intelligence providers" 0 "UNSUPPORTED" env HOME="$TMPHOME" "${RA[@]}" intelligence providers
check "intelligence hardware" 0 "RAM" env HOME="$TMPHOME" "${RA[@]}" intelligence hardware --params 7 --quant 4
check "bench hybrid plan" 0 "Hybrid bench plan" "${RA[@]}" bench hybrid plan --suite tb
printf 'export const answer = 42;\n' > "$TMPREPO/main.ts"
git -C "$TMPREPO" init -q
git -C "$TMPREPO" add -A
git -C "$TMPREPO" -c user.email=t@t -c user.name=t commit -qm init
# The bundled anubis/ra.json also carries a keyless localhost ollama
# provider, which an ambient Ollama answers — pin the config so the
# live gate is decided by the missing token.
printf '{"provider":{"feverdream":{"options":{"baseURL":"https://ia.feverdream.cloud/v1","apiKey":"{env:FEVERDREAM_TOKEN}"}}}}\n' > "$TMPHOME/legion-ra.json"
check "legion run --live (no token)" 4 "FEVERDREAM_TOKEN" env -u FEVERDREAM_TOKEN HOME="$TMPHOME" RA_CONFIG="$TMPHOME/legion-ra.json" "${DEAD[@]}" "${RA[@]}" legion run "describe the repo" --live --cwd "$TMPREPO"
if [ "$FAST" -eq 0 ]; then
  check "legion run recorded" 0 "completed" env HOME="$TMPHOME" "${RA[@]}" legion run "describe the repo" --cwd "$TMPREPO" --json
  check "legion run recorded ndjson" 0 "run.end" env HOME="$TMPHOME" "${RA[@]}" legion run "describe the repo" --cwd "$TMPREPO" --format ndjson
  check "legion run budget denial" 5 "" env HOME="$TMPHOME" "${RA[@]}" legion run "describe the repo" --cwd "$TMPREPO" --budget 1
fi

echo
echo "cli-smoke: $PASS passed · $FAIL failed"
if [ "$FAIL" -gt 0 ]; then
  echo "failed checks: ${FAILED[*]}"
  exit 1
fi
exit 0
