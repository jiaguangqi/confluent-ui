#!/usr/bin/env bash
set -euo pipefail

base_url="${1:-http://127.0.0.1:4173}"
password_file="${CONFLUENT_UI_PASSWORD_FILE:-/root/confluent-ui-initial-password}"
account="${CONFLUENT_UI_SMOKE_ACCOUNT:-admin}"
smoke_node="${CONFLUENT_UI_SMOKE_NODE:-}"
smoke_profile="${CONFLUENT_UI_SMOKE_PROFILE:-}"
cookie_jar="$(mktemp)"
login_response="$(mktemp)"
preflight_response="$(mktemp)"
trap 'rm -f "$cookie_jar" "$login_response" "$preflight_response"' EXIT

curl_tls_args=()
if [[ "${CONFLUENT_UI_CURL_INSECURE:-0}" == "1" ]]; then
  curl_tls_args+=(--insecure)
fi
curl() {
  command curl "${curl_tls_args[@]}" "$@"
}

expect_status() {
  local expected="$1"
  local label="$2"
  shift 2
  local actual
  actual="$(curl --max-time 30 -sS -o /dev/null -w '%{http_code}' "$@")"
  if [[ "$actual" != "$expected" ]]; then
    printf '%s: expected HTTP %s, got %s\n' "$label" "$expected" "$actual" >&2
    exit 1
  fi
  printf '%s: HTTP %s\n' "$label" "$actual"
}

expect_status 401 "unauthenticated overview" "$base_url/api/confluent/overview"

password="$(<"$password_file")"
login_payload="$(jq -nc --arg account "$account" --arg password "$password" '{account:$account,password:$password}')"
login_status="$(curl --max-time 30 -sS -c "$cookie_jar" -o "$login_response" -w '%{http_code}' -H 'content-type: application/json' --data "$login_payload" "$base_url/api/auth/login")"
if [[ "$login_status" != "200" ]] || [[ "$(jq -r '.authenticated' "$login_response")" != "true" ]]; then
  printf 'login failed: HTTP %s\n' "$login_status" >&2
  jq '{success,authenticated,message,code}' "$login_response" >&2
  exit 1
fi
csrf="$(jq -r '.csrfToken' "$login_response")"
printf 'authenticated login: HTTP 200\n'

expect_status 200 "authenticated session" -b "$cookie_jar" "$base_url/api/auth/session"
expect_status 200 "overview" -b "$cookie_jar" "$base_url/api/confluent/overview"
expect_status 200 "deployment status" -b "$cookie_jar" "$base_url/api/confluent/deployment/status"
if [[ -n "$smoke_node" ]]; then
  expect_status 200 "node attributes" -b "$cookie_jar" "$base_url/api/confluent/nodes/$smoke_node/attributes"
else
  printf 'node attributes: skipped; set CONFLUENT_UI_SMOKE_NODE to validate a real node\n'
fi
expect_status 200 "audit events" -b "$cookie_jar" "$base_url/api/confluent/audit"
expect_status 403 "csrf rejection" -b "$cookie_jar" -H 'content-type: application/json' --data '{"execute":false}' "$base_url/api/confluent/discovery/rescan"

preflight_status="$(curl --max-time 60 -sS -b "$cookie_jar" -o "$preflight_response" -w '%{http_code}' "$base_url/api/confluent/pxe/preflight")"
if [[ "$preflight_status" != "200" ]] || [[ "$(jq -r '.ready' "$preflight_response")" != "true" ]]; then
  printf 'PXE preflight failed: HTTP %s\n' "$preflight_status" >&2
  jq '{ready,readyProfiles,checks,profileFiles}' "$preflight_response" >&2
  exit 1
fi
profile_name="$smoke_profile"
[[ -n "$profile_name" ]] || profile_name="$(jq -r '.readyProfiles[0] // empty' "$preflight_response")"
if [[ -z "$profile_name" ]] || ! jq -e --arg profile "$profile_name" '.readyProfiles | index($profile) != null' "$preflight_response" >/dev/null; then
  printf 'PXE preflight did not return the requested deployable Profile.\n' >&2
  exit 1
fi
printf 'PXE preflight: deployable Profile verified\n'

preview_password="smoke-$(openssl rand -hex 16)"
preview_payload="$(jq -nc --arg profile "$profile_name" --arg password "$preview_password" '{nodeName:"smoke-preview",mac:"02:00:00:00:00:01",ip:"192.0.2.250",gateway:"192.0.2.254",groups:"smoke",profile:$profile,rootPassword:$password,rootPasswordConfirm:$password,execute:false,confirmText:""}')"
unset preview_password
expect_status 200 "node definition preview" -b "$cookie_jar" -H "x-csrf-token: $csrf" -H 'content-type: application/json' --data "$preview_payload" "$base_url/api/confluent/pxe/define-node"

expect_status 200 "logout" -b "$cookie_jar" -H "x-csrf-token: $csrf" -X POST "$base_url/api/auth/logout"
printf 'authenticated smoke test complete\n'
