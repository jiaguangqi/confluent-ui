#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

failures=0

report_matches() {
  local label="$1"
  local pattern="$2"
  local output

  # Scan the exact Git index that will be committed, not ignored build/runtime files.
  output="$(git grep --cached -n -I -E -- "$pattern" -- . ':!scripts/check-public-repo.sh' 2>/dev/null || true)"
  if [[ -n "$output" ]]; then
    printf 'ERROR: %s\n%s\n' "$label" "$output" >&2
    failures=1
  fi
}

tracked_secrets="$(git ls-files --cached | grep -E '(^|/)(\.env($|\.)|[^/]+\.(pem|key|p12|pfx|sqlite|sqlite3|db|jsonl|log)$)' | grep -vE '(^|/)\.env\.example$' || true)"
if [[ -n "$tracked_secrets" ]]; then
  printf 'ERROR: repository tracks sensitive or runtime artifacts:\n%s\n' "$tracked_secrets" >&2
  failures=1
fi

report_matches "macOS local home paths found" '/Users/[^/[:space:]]+/'
report_matches "RFC1918 address literals found; use RFC documentation ranges in public examples" '(10\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}|172\.(1[6-9]|2[0-9]|3[01])\.[0-9]{1,3}\.[0-9]{1,3}|192\.168\.[0-9]{1,3}\.[0-9]{1,3})'
report_matches "globally assigned MAC example found; use a locally administered 02 prefix" '(^|[^0-9A-Fa-f])00[:-]([0-9A-Fa-f]{2}[:-]){4}[0-9A-Fa-f]{2}([^0-9A-Fa-f]|$)'
report_matches "private key material found" '-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----'
report_matches "common access-token format found" '(gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,})'
report_matches "literal credential assignment found" '(password|passwd|token|secret|api[_-]?key)[[:space:]]*[:=][[:space:]]*["'"'][^$<{][^"'"']{7,}["'"']'

current_home="${HOME%/}/"
current_user="$(id -un)"
if [[ -n "$current_home" ]]; then
  report_matches "current workstation home path found" "$(printf '%s' "$current_home" | sed 's/[][\\.^$*+?{}|()]/\\&/g')"
fi
if [[ ${#current_user} -ge 4 ]]; then
  report_matches "current workstation username found" "(^|[^A-Za-z0-9_])${current_user}([^A-Za-z0-9_]|$)"
fi

if [[ -n "${PUBLIC_REPO_DENY_PATTERNS:-}" ]]; then
  IFS=',' read -r -a deny_patterns <<< "$PUBLIC_REPO_DENY_PATTERNS"
  for pattern in "${deny_patterns[@]}"; do
    [[ -z "$pattern" ]] && continue
    report_matches "site-specific denied value found" "$(printf '%s' "$pattern" | sed 's/[][\\.^$*+?{}|()]/\\&/g')"
  done
fi

if [[ "$failures" -ne 0 ]]; then
  exit 1
fi

printf 'Public repository audit passed: no local paths, private keys, common tokens, credentials, or runtime artifacts found.\n'
