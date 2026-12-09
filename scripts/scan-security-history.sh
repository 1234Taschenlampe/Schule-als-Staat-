#!/usr/bin/env bash
set -euo pipefail
scanner=${GITLEAKS_BIN:-gitleaks}
command -v "$scanner" >/dev/null
cd "$(git rev-parse --show-toplevel)"
tmp=$(mktemp -d)
chmod 700 "$tmp"
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/tree"
git ls-files -z | tar --null --verbatim-files-from --no-recursion -T - -cf - | tar -xf - -C "$tmp/tree"
printf '[extend]\nuseDefault = true\n' > "$tmp/config.toml"
status=0
scan() {
  local label=$1 result=0
  shift
  "$scanner" "$@" --config "$tmp/config.toml" --redact=100 --no-banner --ignore-gitleaks-allow --gitleaks-ignore-path "$tmp/no-baseline" --exit-code 17 >/dev/null 2>&1 || result=$?
  case "$result" in
    0) echo "$label: passed" ;;
    17) echo "$label: candidate findings; private classification required" >&2; status=1 ;;
    *) echo "$label: scanner execution failed (exit $result)" >&2; status=1 ;;
  esac
}
scan "Fetched Git history" git --log-opts="--all --full-history" .
scan "Tracked tree" dir "$tmp/tree"
exit "$status"
