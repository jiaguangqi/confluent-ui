#!/usr/bin/env bash
set -Eeuo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source_dir="$(cd "$script_dir/.." && pwd)"
release_root="/opt/confluent-ui-releases"
current_link="/opt/confluent-ui-v2"
config_dir="/etc/confluent-ui"
app_env="/etc/confluent-ui.env"
v2_env="$config_dir/v2.env"
postgres_env="$config_dir/postgresql.env"
tls_dir="$config_dir/tls"
initial_password_file="/root/confluent-ui-initial-password"
backup_root="/opt/confluent-backups/confluent-ui"
postgres_image="docker.io/library/postgres:16"
smoke_password_file=""
ui_url=""
public_os_url=""
tls_cert_source=""
tls_key_source=""
https_port="4174"
pull_postgres=0
run_tests=1
assume_yes=0
preflight_only=0
created_initial_password=0
switched_release=0
previous_release=""
release_dir=""
backup_dir=""

usage() {
  cat <<'EOF'
用法：
  sudo bash deploy/install-production.sh \
    --ui-url https://cluster-manager.example.com:4174 \
    --confluent-public-os-url https://cluster-manager.example.com/confluent-public/os \
    --tls-cert /path/to/fullchain.pem \
    --tls-key /path/to/private.key \
    [--postgres-image registry.example.com/postgres:16] \
    [--admin-password-file /root/current-admin-password] \
    [--pull-postgres] [--skip-tests] [--preflight-only] [--yes]

说明：
  - Confluent 必须提前安装并正常运行。
  - 首次安装必须提供有效 TLS 证书和私钥；升级时可复用已安装证书。
  - 脚本不会自动修改 firewalld、DHCP、DNS、交换机或生产节点。
  - --preflight-only 只检查环境，不写入系统。
EOF
}

fail() {
  printf '错误：%s\n' "$*" >&2
  exit 1
}

log() {
  printf '[confluent-ui] %s\n' "$*"
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "缺少命令：$1"
}

env_value() {
  local file="$1" key="$2"
  [[ -f "$file" ]] || return 0
  awk -F= -v key="$key" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "$file"
}

write_root_env() {
  local file="$1"
  shift
  local temp
  temp="$(mktemp)"
  printf '%s\n' "$@" > "$temp"
  install -o root -g root -m 0600 "$temp" "$file"
  rm -f "$temp"
}

write_merged_root_env() {
  local file="$1"
  shift
  local temp next item key
  temp="$(mktemp)"
  [[ -f "$file" ]] && cat "$file" > "$temp"

  for item in "$@"; do
    key="${item%%=*}"
    next="$(mktemp)"
    awk -F= -v key="$key" '$1 != key { print }' "$temp" > "$next"
    printf '%s\n' "$item" >> "$next"
    mv "$next" "$temp"
  done

  install -o root -g root -m 0600 "$temp" "$file"
  rm -f "$temp"
}

wait_for_postgresql() {
  local attempt
  for attempt in $(seq 1 60); do
    if podman exec confluent-ui-postgres pg_isready -h 127.0.0.1 -U confluent_ui -d confluent_ui >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  fail "PostgreSQL 在 120 秒内未就绪，请检查 confluent-ui-postgresql.service 日志。"
}

restore_previous_release() {
  local exit_code="${1:-$?}"
  trap - EXIT
  if [[ $exit_code -ne 0 && $switched_release -eq 1 && -n "$previous_release" && -e "$previous_release" ]]; then
    log "安装失败，正在恢复上一应用版本。"
    systemctl stop confluent-ui.service confluent-ui-worker.service confluent-ui-v2.service >/dev/null 2>&1 || true
    ln -sfn "$previous_release" "${current_link}.rollback"
    mv -Tf "${current_link}.rollback" "$current_link"
    systemctl start confluent-ui-v2.service confluent-ui-worker.service confluent-ui.service >/dev/null 2>&1 || true
  fi
  exit "$exit_code"
}
trap 'restore_previous_release $?' EXIT

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ui-url) ui_url="${2:-}"; shift 2 ;;
    --confluent-public-os-url) public_os_url="${2:-}"; shift 2 ;;
    --tls-cert) tls_cert_source="${2:-}"; shift 2 ;;
    --tls-key) tls_key_source="${2:-}"; shift 2 ;;
    --postgres-image) postgres_image="${2:-}"; shift 2 ;;
    --admin-password-file) smoke_password_file="${2:-}"; shift 2 ;;
    --https-port) https_port="${2:-}"; shift 2 ;;
    --pull-postgres) pull_postgres=1; shift ;;
    --skip-tests) run_tests=0; shift ;;
    --preflight-only) preflight_only=1; shift ;;
    --yes) assume_yes=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "未知参数：$1" ;;
  esac
done

[[ $EUID -eq 0 ]] || fail "请使用 root 或 sudo 执行。"
[[ "$ui_url" =~ ^https://[^[:space:]]+$ ]] || fail "--ui-url 必须是完整 HTTPS 地址。"
[[ "$public_os_url" =~ ^https?://[^[:space:]]+/confluent-public/os/?$ ]] || fail "--confluent-public-os-url 必须指向 Confluent 系统内容目录。"
[[ "$https_port" =~ ^[0-9]+$ ]] && (( https_port >= 1 && https_port <= 65535 )) || fail "HTTPS 端口不正确。"
[[ -z "$smoke_password_file" || -r "$smoke_password_file" ]] || fail "管理员密码文件不可读：$smoke_password_file"
[[ -f "$source_dir/package-lock.json" && -f "$source_dir/package.json" ]] || fail "脚本必须从完整项目仓库中执行。"

for command in awk curl getent install ln mv node npm openssl podman readlink sed seq sha256sum systemctl tar useradd; do
  require_command "$command"
done
[[ "$(command -v node)" == "/usr/bin/node" ]] || fail "systemd unit 要求 Node.js 位于 /usr/bin/node。"
[[ "$(command -v npm)" == "/usr/bin/npm" ]] || fail "systemd unit 要求 npm 位于 /usr/bin/npm。"
node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
(( node_major >= 20 )) || fail "需要 Node.js 20 或更高版本。"
getent group confluent >/dev/null || fail "未找到 confluent 用户组，请先完成 Confluent 安装。"
[[ -x /opt/confluent/bin/nodelist ]] || fail "未找到 /opt/confluent/bin/nodelist。"
systemctl is-active --quiet confluent.service || fail "confluent.service 未运行。"

target_cert="$tls_dir/server.crt"
target_key="$tls_dir/server.key"
if [[ -n "$tls_cert_source" || -n "$tls_key_source" ]]; then
  [[ -f "$tls_cert_source" && -f "$tls_key_source" ]] || fail "TLS 证书或私钥不存在。"
else
  [[ -s "$target_cert" && -s "$target_key" ]] || fail "首次安装必须通过 --tls-cert 和 --tls-key 提供 TLS 文件。"
  tls_cert_source="$target_cert"
  tls_key_source="$target_key"
fi
openssl x509 -in "$tls_cert_source" -noout -checkend 86400 >/dev/null || fail "TLS 证书无效或将在 24 小时内过期。"
cert_key_hash="$(openssl x509 -in "$tls_cert_source" -pubkey -noout | openssl pkey -pubin -outform der 2>/dev/null | sha256sum | awk '{print $1}')"
private_key_hash="$(openssl pkey -in "$tls_key_source" -pubout -outform der 2>/dev/null | sha256sum | awk '{print $1}')"
[[ -n "$cert_key_hash" && "$cert_key_hash" == "$private_key_hash" ]] || fail "TLS 证书与私钥不匹配。"

if ! podman image exists "$postgres_image"; then
  if [[ $pull_postgres -eq 1 ]]; then
    log "拉取 PostgreSQL 镜像：$postgres_image"
    podman pull "$postgres_image"
  else
    fail "本机没有 PostgreSQL 镜像 $postgres_image；请预先导入，或使用 --pull-postgres。"
  fi
fi

log "预检通过：Node.js $(node --version)，Confluent 正常，PostgreSQL 镜像可用，TLS 文件匹配。"
if [[ $preflight_only -eq 1 ]]; then
  exit 0
fi

printf '%s\n' \
  "UI 地址：$ui_url" \
  "系统安装源：$public_os_url" \
  "应用目录：$current_link" \
  "PostgreSQL 镜像：$postgres_image"
if [[ $assume_yes -ne 1 ]]; then
  read -r -p '确认安装或升级生产环境？输入 yes 继续：' answer
  [[ "$answer" == "yes" ]] || fail "操作已取消。"
fi

timestamp="$(date +%Y%m%d-%H%M%S)"
release_dir="$release_root/$timestamp"
install -d -o root -g confluent -m 0750 "$release_dir"
(
  cd "$source_dir"
  tar \
    --exclude='./.git' \
    --exclude='./node_modules' \
    --exclude='./dist' \
    --exclude='./dist-backend' \
    --exclude='./data' \
    --exclude='./output' \
    --exclude='./.playwright' \
    --exclude='./.playwright-cli' \
    -cf - .
) | tar -C "$release_dir" -xf -

log "安装依赖并构建发布目录：$release_dir"
(
  cd "$release_dir"
  npm ci
  if [[ $run_tests -eq 1 ]]; then
    npm run test:v2
    npm run test:ui
    npm test
  fi
  npm run build:v2
  npm run build
  npm prune --omit=dev
)
chown -R root:confluent "$release_dir"
chmod -R u=rwX,g=rX,o= "$release_dir"

if id confluent-ui >/dev/null 2>&1; then
  [[ "$(id -gn confluent-ui)" == "confluent" ]] || fail "confluent-ui 用户的主组不是 confluent。"
else
  useradd --system --gid confluent --home-dir /nonexistent --shell /sbin/nologin confluent-ui
fi

install -d -o root -g root -m 0750 "$config_dir"
install -d -o root -g confluent -m 0750 "$tls_dir"
install -d -o confluent-ui -g confluent -m 0700 \
  /var/lib/confluent-ui \
  /var/lib/confluent-ui/service-configs \
  /var/lib/confluent-ui/materialize \
  /var/lib/confluent-ui/iso-imports
install -d -o confluent-ui -g confluent -m 0750 /var/lib/confluent-ui/iso
install -d -o root -g root -m 0700 /var/lib/confluent-ui/postgresql "$backup_root"
install -d -o root -g confluent -m 0750 /var/log/confluent-nodes /opt/confluent-script-library /opt/iso

if systemctl is-active --quiet confluent-ui-postgresql.service && podman container exists confluent-ui-postgres; then
  backup_dir="$backup_root/$timestamp"
  install -d -o root -g root -m 0700 "$backup_dir"
  podman exec confluent-ui-postgres pg_dump -U confluent_ui -d confluent_ui -Fc > "$backup_dir/postgresql.dump"
  config_items=()
  [[ -e /etc/confluent-ui ]] && config_items+=(confluent-ui)
  [[ -e /etc/confluent-ui.env ]] && config_items+=(confluent-ui.env)
  if (( ${#config_items[@]} > 0 )); then
    tar -C /etc -czf "$backup_dir/configuration.tar.gz" "${config_items[@]}"
  fi
  log "升级前备份已保存：$backup_dir"
fi

if [[ "$tls_cert_source" != "$target_cert" ]]; then
  install -o root -g confluent -m 0644 "$tls_cert_source" "$target_cert"
fi
if [[ "$tls_key_source" != "$target_key" ]]; then
  install -o root -g confluent -m 0640 "$tls_key_source" "$target_key"
fi

db_password="$(env_value "$postgres_env" POSTGRES_PASSWORD)"
[[ -n "$db_password" ]] || db_password="$(openssl rand -hex 32)"
db_password_uri="$(printf '%s' "$db_password" | node -e 'let value = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (chunk) => { value += chunk; }); process.stdin.on("end", () => process.stdout.write(encodeURIComponent(value)));')"
write_root_env "$postgres_env" \
  "POSTGRES_IMAGE=$postgres_image" \
  'POSTGRES_DB=confluent_ui' \
  'POSTGRES_USER=confluent_ui' \
  "POSTGRES_PASSWORD=$db_password" \
  'PGDATA=/var/lib/postgresql/data/pgdata'

session_secret="$(env_value "$v2_env" SESSION_SECRET)"
[[ -n "$session_secret" ]] || session_secret="$(env_value "$app_env" CONFLUENT_UI_SESSION_SECRET)"
[[ -n "$session_secret" ]] || session_secret="$(openssl rand -hex 48)"
password_hash="$(env_value "$v2_env" ADMIN_PASSWORD_HASH)"
[[ -n "$password_hash" ]] || password_hash="$(env_value "$app_env" CONFLUENT_UI_PASSWORD_HASH)"
if [[ -z "$password_hash" ]]; then
  initial_password="$(openssl rand -hex 16)"
  password_hash="$(printf '%s' "$initial_password" | node "$release_dir/server/generate-password-hash.js" --stdin)"
  printf '%s\n' "$initial_password" | install -o root -g root -m 0600 /dev/stdin "$initial_password_file"
  smoke_password_file="$initial_password_file"
  created_initial_password=1
fi

write_merged_root_env "$app_env" \
  'CONFLUENT_BIN=/opt/confluent/bin' \
  'CONFLUENT_DOCS_DIR=/opt/confluent-docs-master' \
  'CONFLUENT_OS_PROFILE_DIR=/var/lib/confluent/public/os' \
  "CONFLUENT_PUBLIC_OS_URL=$public_os_url" \
  'CONFLUENT_HTTP_URL=http://127.0.0.1:4005' \
  'CONFLUENT_UI_ADMIN_USER=admin' \
  "CONFLUENT_UI_PASSWORD_HASH=$password_hash" \
  "CONFLUENT_UI_SESSION_SECRET=$session_secret" \
  'CONFLUENT_UI_SESSION_TTL_MS=28800000' \
  'CONFLUENT_UI_AUDIT_PATH=/var/lib/confluent-ui/audit.jsonl' \
  'CONFLUENT_UI_DB_PATH=/var/lib/confluent-ui/platform.db' \
  'CONFLUENT_UI_MATERIALIZE_DIR=/var/lib/confluent-ui/materialize' \
  'CONFLUENT_UI_SERVICE_CONFIG_MANIFEST_DIR=/var/lib/confluent-ui/service-configs' \
  'ISO_IMPORT_MANIFEST_DIR=/var/lib/confluent-ui/iso-imports' \
  'ISO_LIBRARY_PATH=/var/lib/confluent-ui/iso' \
  'ISO_SCAN_PATHS=/var/lib/confluent-ui/iso,/opt/iso' \
  'ISO_BROWSER_ROOTS=/var/lib/confluent-ui/iso,/opt/iso' \
  'CONFLUENT_UI_SCRIPT_SCAN_PATHS=/opt/confluent-script-library,/install/postscripts' \
  'CONFLUENT_UI_NODE_LOG_DIR=/var/log/confluent-nodes' \
  'CONFLUENT_UI_ADMIN_SOCKET=/run/confluent-ui-admin.sock' \
  'PRIVILEGED_AGENT_SOCKET=/run/confluent-ui-admin.sock' \
  'CONFLUENT_UI_SECURE_COOKIES=true' \
  "CONFLUENT_UI_HTTPS_PORT=$https_port" \
  'CONFLUENT_UI_HTTPS_HOST=0.0.0.0' \
  'CONFLUENT_UI_V2_API_PORT=4273' \
  "CONFLUENT_UI_TLS_CERT=$target_cert" \
  "CONFLUENT_UI_TLS_KEY=$target_key"

write_merged_root_env "$v2_env" \
  'NODE_ENV=production' \
  "DATABASE_URL=postgresql://confluent_ui:$db_password_uri@127.0.0.1:5432/confluent_ui" \
  "SESSION_SECRET=$session_secret" \
  'HOST=127.0.0.1' \
  'PORT=4273' \
  'ADMIN_USER=admin' \
  "ADMIN_PASSWORD_HASH=$password_hash" \
  'CONFLUENT_BIN_DIR=/opt/confluent/bin' \
  'PRIVILEGED_AGENT_SOCKET=/run/confluent-ui-admin.sock' \
  'SERVICE_CONFIG_MANIFEST_DIR=/var/lib/confluent-ui/service-configs' \
  'MATERIALIZE_MANIFEST_DIR=/var/lib/confluent-ui/materialize' \
  'ISO_IMPORT_MANIFEST_DIR=/var/lib/confluent-ui/iso-imports' \
  'ISO_LIBRARY_PATH=/var/lib/confluent-ui/iso' \
  'ISO_SCAN_PATHS=/var/lib/confluent-ui/iso,/opt/iso' \
  'ISO_BROWSER_ROOTS=/var/lib/confluent-ui/iso,/opt/iso' \
  'SCRIPT_SCAN_PATHS=/opt/confluent-script-library,/install/postscripts' \
  'CONFLUENT_OS_PROFILE_DIR=/var/lib/confluent/public/os' \
  "CONFLUENT_PUBLIC_OS_URL=$public_os_url" \
  'LEGACY_DATABASE_PATH=/var/lib/confluent-ui/platform.db' \
  'WORKER_POLL_INTERVAL_MS=2000' \
  'WORKER_LEASE_MS=60000' \
  'WORKER_COMMAND_TIMEOUT_MS=600000' \
  'WORKER_ACCEPTANCE_POLL_MS=30000'

if [[ -L "$current_link" ]]; then
  previous_release="$(readlink -f "$current_link")"
elif [[ -e "$current_link" ]]; then
  previous_release="$release_root/pre-managed-$timestamp"
  systemctl stop confluent-ui.service confluent-ui-worker.service confluent-ui-v2.service >/dev/null 2>&1 || true
  mv "$current_link" "$previous_release"
fi
ln -sfn "$release_dir" "${current_link}.new"
mv -Tf "${current_link}.new" "$current_link"
switched_release=1

install -o root -g root -m 0755 "$current_link/deploy/confluent-ui-admin" /usr/local/sbin/confluent-ui-admin
install -o root -g root -m 0644 "$current_link/infra/postgresql/confluent-ui-postgresql.service" /etc/systemd/system/confluent-ui-postgresql.service
install -o root -g root -m 0644 "$current_link/deploy/confluent-ui-admin.service" /etc/systemd/system/confluent-ui-admin.service
install -o root -g root -m 0644 "$current_link/infra/systemd/confluent-ui-v2.service" /etc/systemd/system/confluent-ui-v2.service
install -o root -g root -m 0644 "$current_link/deploy/confluent-ui-worker.service" /etc/systemd/system/confluent-ui-worker.service
install -o root -g root -m 0644 "$current_link/infra/systemd/confluent-ui.service" /etc/systemd/system/confluent-ui.service

systemctl daemon-reload
systemctl enable --now confluent-ui-postgresql.service
wait_for_postgresql
systemctl enable --now confluent-ui-admin.service confluent-ui-v2.service confluent-ui-worker.service confluent-ui.service

for service in confluent-ui-postgresql.service confluent-ui-admin.service confluent-ui-v2.service confluent-ui-worker.service confluent-ui.service; do
  systemctl is-active --quiet "$service" || fail "$service 未正常运行。"
done
curl -fsS http://127.0.0.1:4273/api/v2/health >/dev/null
curl -kfsS "https://127.0.0.1:${https_port}/api/v2/health" >/dev/null
if [[ -n "$smoke_password_file" ]]; then
  CONFLUENT_UI_PASSWORD_FILE="$smoke_password_file" "$current_link/deploy/smoke-v2.sh" http://127.0.0.1:4273 >/dev/null
else
  log "未提供当前管理员密码文件，升级后的认证 smoke test 已跳过；匿名健康检查已通过。"
fi

switched_release=0
log "生产部署完成。"
printf '%s\n' \
  "访问地址：$ui_url" \
  "应用版本目录：$release_dir" \
  "上一版本目录：${previous_release:-无}" \
  "升级前备份：${backup_dir:-首次安装，无旧数据备份}" \
  "防火墙未自动修改；请仅对管理网开放 TCP ${https_port}。"
if [[ $created_initial_password -eq 1 ]]; then
  printf '%s\n' \
    "初始管理员：admin" \
    "初始密码文件：$initial_password_file（仅 root 可读；首次登录后请立即修改）"
else
  printf '%s\n' "管理员账号与密码保持现有配置。"
fi
