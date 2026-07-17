#!/usr/bin/env bash
set -euo pipefail

base_url="${1:-http://127.0.0.1:4273}"
password_file="${CONFLUENT_UI_PASSWORD_FILE:-/root/confluent-ui-initial-password}"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

curl -fsS "$base_url/api/v2/health" > "$work_dir/health.json"
password="$(<"$password_file")"
curl -fsS -c "$work_dir/cookie" \
  -H "content-type: application/json" \
  -d "$(node -e 'process.stdout.write(JSON.stringify({account:"admin",password:process.argv[1]}))' "$password")" \
  "$base_url/api/v2/auth/login" > "$work_dir/login.json"

token="$(node -e '
  const fs = require("fs");
  const line = fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/).find((item) => item.includes("confluent_ui_session"));
  if (line) process.stdout.write(line.trim().split(/\s+/).at(-1));
' "$work_dir/cookie")"
test -n "$token"

curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/dashboard" > "$work_dir/dashboard.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/resources/nodes" > "$work_dir/nodes.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/resources/groups" > "$work_dir/groups.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/resources/roles" > "$work_dir/roles.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/repositories" > "$work_dir/repositories.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/migrations/legacy-preview" > "$work_dir/legacy-preview.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/service-configs" > "$work_dir/service-configs.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/services/health" > "$work_dir/service-health.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/platform/images" > "$work_dir/images.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/platform/templates" > "$work_dir/templates.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/platform/scripts" > "$work_dir/scripts.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/platform/jobs" > "$work_dir/jobs.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/platform/workflows" > "$work_dir/workflows.json"
curl -fsS -H "Cookie: confluent_ui_session=$token" \
  "$base_url/api/v2/confluent/overview" > "$work_dir/confluent-overview.json"

node - "$work_dir/health.json" "$work_dir/dashboard.json" "$work_dir/nodes.json" "$work_dir/groups.json" "$work_dir/roles.json" "$work_dir/repositories.json" "$work_dir/legacy-preview.json" "$work_dir/service-configs.json" "$work_dir/service-health.json" "$work_dir/images.json" "$work_dir/templates.json" "$work_dir/scripts.json" "$work_dir/jobs.json" "$work_dir/workflows.json" "$work_dir/confluent-overview.json" <<'NODE'
const fs = require("fs");
const health = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const dashboard = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const nodes = JSON.parse(fs.readFileSync(process.argv[4], "utf8"));
const groups = JSON.parse(fs.readFileSync(process.argv[5], "utf8"));
const roles = JSON.parse(fs.readFileSync(process.argv[6], "utf8"));
const repositories = JSON.parse(fs.readFileSync(process.argv[7], "utf8"));
const legacyPreview = JSON.parse(fs.readFileSync(process.argv[8], "utf8"));
const serviceConfigs = JSON.parse(fs.readFileSync(process.argv[9], "utf8"));
const serviceHealth = JSON.parse(fs.readFileSync(process.argv[10], "utf8"));
const images = JSON.parse(fs.readFileSync(process.argv[11], "utf8"));
const templates = JSON.parse(fs.readFileSync(process.argv[12], "utf8"));
const scripts = JSON.parse(fs.readFileSync(process.argv[13], "utf8"));
const jobs = JSON.parse(fs.readFileSync(process.argv[14], "utf8"));
const workflows = JSON.parse(fs.readFileSync(process.argv[15], "utf8"));
const confluentOverview = JSON.parse(fs.readFileSync(process.argv[16], "utf8"));
if (![health,dashboard,nodes,groups,roles,repositories,legacyPreview,serviceConfigs,serviceHealth,images,templates,scripts,jobs,workflows,confluentOverview].every((item) => item.success)) process.exit(1);
const data = dashboard.data;
console.log(JSON.stringify({
  health: health.data,
  metrics: data.metrics,
  services: serviceHealth.data.map(({ key, status, summary }) => ({ key, status, summary })),
  disk: data.disk,
  nodeSummary: data.nodeSummary,
  sourceStatus: data.sourceStatus,
  alerts: data.alerts.map(({ severity, title }) => ({ severity, title })),
  resources: { nodes: nodes.data.length, groups: groups.data.length, roles: roles.data.length },
  repositories: {
    system: repositories.data.filter((item) => item.origin === "confluent" && item.readOnly === true).length,
    managed: repositories.data.filter((item) => item.origin !== "confluent").length,
    ready: repositories.data.filter((item) => item.status === "ready").length
  },
  catalog: {
    images: images.images.length,
    templates: templates.templates.length,
    scripts: scripts.scripts.length,
    jobs: jobs.jobs.length,
    workflows: workflows.workflows.length
  },
  confluentNodes: confluentOverview.nodes.length,
  legacyMigration: legacyPreview.data ? {
    ready: legacyPreview.data.ready,
    totals: legacyPreview.data.totals,
    databaseName: legacyPreview.data.source.databaseName
  } : null,
  serviceConfigs: serviceConfigs.data.length
}, null, 2));
NODE
