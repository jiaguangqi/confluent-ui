import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("V2 特权代理从当前部署目录启动并调用当前管理助手", async () => {
  const service = await readFile(new URL("../../deploy/confluent-ui-admin.service", import.meta.url), "utf8");
  const wrapper = await readFile(new URL("../../deploy/confluent-ui-admin", import.meta.url), "utf8");
  const configure = await readFile(new URL("../../deploy/configure-test-server.sh", import.meta.url), "utf8");

  assert.match(service, /WorkingDirectory=\/opt\/confluent-ui-v2/);
  assert.match(service, /ExecStart=\/usr\/bin\/node \/opt\/confluent-ui-v2\/server\/admin-server\.js/);
  assert.match(service, /ReadWritePaths=.* -\/var\/lib\/confluent\/private\/os(?:\s|$)/);
  assert.match(wrapper, /\/opt\/confluent-ui-v2\/server\/admin-helper\.js/);
  assert.match(configure, /app_dir=\/opt\/confluent-ui-v2/);
  assert.match(configure, /systemctl restart confluent-ui-v2\.service/);
});

test("独立 Worker 使用分层生产配置并等待 PostgreSQL", async () => {
  const service = await readFile(new URL("../../deploy/confluent-ui-worker.service", import.meta.url), "utf8");

  assert.match(service, /WorkingDirectory=\/opt\/confluent-ui-v2/);
  assert.match(service, /ExecStart=\/usr\/bin\/node \/opt\/confluent-ui-v2\/dist-backend\/worker\.js/);
  assert.match(service, /Requires=confluent-ui-postgresql\.service/);
  assert.match(service, /EnvironmentFile=-\/etc\/confluent-ui\.env/);
  assert.match(service, /EnvironmentFile=-\/etc\/confluent-ui\/v2\.env/);
  assert.match(service, /EnvironmentFile=-\/etc\/confluent-ui-v2\.env/);
  assert.match(service, /ReadWritePaths=\/var\/lib\/confluent-ui \/run/);
  assert.doesNotMatch(service, /ReadWritePaths=.*\/var\/lib\/confluent(?:\s|$)/);
});

test("PostgreSQL 仅监听本机且不依赖 firewalld 中的 Podman 端口转发", async () => {
  const service = await readFile(new URL("../../infra/postgresql/confluent-ui-postgresql.service", import.meta.url), "utf8");

  assert.match(service, /--network host/);
  assert.match(service, /-c listen_addresses=127\.0\.0\.1/);
  assert.match(service, /pg_isready -h 127\.0\.0\.1/);
  assert.match(service, /\$\{POSTGRES_IMAGE\}/);
  assert.doesNotMatch(service, /--publish|\s-p\s/);
});

test("生产前端只在 HTTPS 端口对外提供服务", async () => {
  const service = await readFile(new URL("../../infra/systemd/confluent-ui.service", import.meta.url), "utf8");
  const server = await readFile(new URL("../../server/index.js", import.meta.url), "utf8");

  assert.match(service, /Environment=HOST=127\.0\.0\.1/);
  assert.match(service, /Environment=CONFLUENT_UI_HTTPS_HOST=0\.0\.0\.0/);
  assert.match(service, /Requires=confluent-ui-v2\.service/);
  assert.match(service, /ExecStart=\/usr\/bin\/node \/opt\/confluent-ui-v2\/server\/index\.js/);
  assert.match(server, /CONFLUENT_UI_HTTPS_HOST/);
  assert.match(server, /listen\(httpsPort, httpsHost/);
});

test("生产安装器使用安全默认值并保留升级验收入口", async () => {
  const installer = await readFile(new URL("../../deploy/install-production.sh", import.meta.url), "utf8");

  assert.match(installer, /--preflight-only/);
  assert.match(installer, /--admin-password-file/);
  assert.match(installer, /CONFLUENT_UI_SECURE_COOKIES=true/);
  assert.match(installer, /ISO_BROWSER_ROOTS=\/var\/lib\/confluent-ui\/iso,\/opt\/iso/);
  assert.match(installer, /confluent-ui-postgresql\.service confluent-ui-admin\.service confluent-ui-v2\.service confluent-ui-worker\.service confluent-ui\.service/);
  assert.match(installer, /write_merged_root_env/);
  assert.match(installer, /pg_dump -U confluent_ui -d confluent_ui -Fc/);
  assert.match(installer, /trap 'restore_previous_release \$\?' EXIT/);
  assert.match(installer, /encodeURIComponent\(value\)/);
  assert.doesNotMatch(installer, /firewall-cmd|iptables|nft add rule/);
});
