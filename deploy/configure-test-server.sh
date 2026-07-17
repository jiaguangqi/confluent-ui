#!/usr/bin/env bash
set -euo pipefail

app_dir=/opt/confluent-ui-v2
env_file=/etc/confluent-ui.env
credential_file=/root/confluent-ui-initial-password
audit_dir=/var/lib/confluent-ui
dropin_dir=/etc/systemd/system/confluent-ui-v2.service.d
tls_dir=/etc/confluent-ui/tls

if ! id confluent-ui >/dev/null 2>&1; then
  useradd --system --gid confluent --home-dir /nonexistent --shell /sbin/nologin confluent-ui
fi

install -d -o confluent-ui -g confluent -m 0700 "$audit_dir"
install -d -o confluent-ui -g confluent -m 0700 "$audit_dir/service-configs"
install -d -o confluent-ui -g confluent -m 0700 "$audit_dir/iso-imports"
install -d -o confluent-ui -g confluent -m 0750 "$audit_dir/iso"
install -d -o root -g confluent -m 0750 /var/log/confluent-nodes
install -d -o root -g root -m 0700 /opt/confluent-backups/confluent-ui
install -d -o root -g confluent -m 0750 "$tls_dir"
if [[ ! -s "$tls_dir/server.key" || ! -s "$tls_dir/server.crt" ]]; then
  server_ip="$(hostname -I | awk '{print $1}')"
  openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 825 \
    -subj "/CN=${server_ip}" -addext "subjectAltName=IP:${server_ip}" \
    -keyout "$tls_dir/server.key" -out "$tls_dir/server.crt"
fi
chown root:confluent "$tls_dir/server.key" "$tls_dir/server.crt"
chmod 0640 "$tls_dir/server.key"
chmod 0644 "$tls_dir/server.crt"
install -d -m 0755 "$dropin_dir"
install -m 0644 "$app_dir/deploy/confluent-ui-hardening.conf" "$dropin_dir/20-hardening.conf"
install -o root -g root -m 0755 "$app_dir/deploy/confluent-ui-admin" /usr/local/sbin/confluent-ui-admin
install -o root -g root -m 0644 "$app_dir/deploy/confluent-ui-admin.service" /etc/systemd/system/confluent-ui-admin.service

password="$(openssl rand -base64 24 | tr -d '\n')"
password_hash="$(printf '%s' "$password" | node "$app_dir/server/generate-password-hash.js" --stdin)"
session_secret="$(openssl rand -hex 48)"
temp_env="$(mktemp)"

if [[ -f "$env_file" ]]; then
  awk '!/^CONFLUENT_UI_(ADMIN_USER|PASSWORD_HASH|SESSION_SECRET|SESSION_TTL_MS|AUDIT_PATH|DB_PATH|MATERIALIZE_DIR|SCRIPT_SCAN_PATHS|NODE_LOG_DIR|SECURE_COOKIES|HTTPS_PORT|TLS_CERT|TLS_KEY|PRIVILEGED_AGENT_SOCKET|SERVICE_CONFIG_MANIFEST_DIR)=/ && !/^(ISO_IMPORT_MANIFEST_DIR|ISO_LIBRARY_PATH|ISO_SCAN_PATHS|ISO_BROWSER_ROOTS)=/' "$env_file" > "$temp_env"
fi
printf '%s\n' \
  'CONFLUENT_UI_ADMIN_USER=admin' \
  "CONFLUENT_UI_PASSWORD_HASH=$password_hash" \
  "CONFLUENT_UI_SESSION_SECRET=$session_secret" \
  'CONFLUENT_UI_SESSION_TTL_MS=28800000' \
  'CONFLUENT_UI_AUDIT_PATH=/var/lib/confluent-ui/audit.jsonl' \
  'CONFLUENT_UI_DB_PATH=/var/lib/confluent-ui/platform.db' \
  'CONFLUENT_UI_MATERIALIZE_DIR=/var/lib/confluent-ui/materialize' \
  'CONFLUENT_UI_SCRIPT_SCAN_PATHS=/opt/confluent-script-library,/install/postscripts' \
  'CONFLUENT_UI_NODE_LOG_DIR=/var/log/confluent-nodes' \
  'CONFLUENT_UI_PRIVILEGED_AGENT_SOCKET=/run/confluent-ui-admin.sock' \
  'CONFLUENT_UI_SERVICE_CONFIG_MANIFEST_DIR=/var/lib/confluent-ui/service-configs' \
  'ISO_IMPORT_MANIFEST_DIR=/var/lib/confluent-ui/iso-imports' \
  'ISO_LIBRARY_PATH=/var/lib/confluent-ui/iso' \
  'ISO_SCAN_PATHS=/var/lib/confluent-ui/iso' \
  'ISO_BROWSER_ROOTS=/' \
  'CONFLUENT_UI_SECURE_COOKIES=false' >> "$temp_env"
printf '%s\n' \
  'CONFLUENT_UI_HTTPS_PORT=4174' \
  'CONFLUENT_UI_TLS_CERT=/etc/confluent-ui/tls/server.crt' \
  'CONFLUENT_UI_TLS_KEY=/etc/confluent-ui/tls/server.key' >> "$temp_env"
install -o root -g root -m 0600 "$temp_env" "$env_file"
rm -f "$temp_env"

printf '%s\n' "$password" | install -o root -g root -m 0600 /dev/stdin "$credential_file"
chown -R root:root "$app_dir"
chmod -R o-w "$app_dir"

systemctl daemon-reload
systemctl enable --now confluent-ui-admin.service
systemctl restart confluent-ui-v2.service
systemctl is-active --quiet confluent-ui-v2.service

printf '%s\n' "Confluent UI authentication and service hardening configured."
printf '%s\n' "Initial password is stored in $credential_file (root 0600)."
