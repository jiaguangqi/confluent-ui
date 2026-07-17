CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS clusters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT '',
  timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  name text NOT NULL,
  purpose text NOT NULL DEFAULT '',
  confluent_name text NOT NULL,
  power_state text NOT NULL DEFAULT 'unknown' CHECK (power_state IN ('on','off','unknown')),
  lifecycle_state text NOT NULL DEFAULT 'planned' CHECK (lifecycle_state IN ('planned','installing','running','powered_off','maintenance','failed')),
  os_profile text NOT NULL DEFAULT '',
  os_version text NOT NULL DEFAULT '',
  sync_status text NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','synced','conflict','failed')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, name),
  UNIQUE(cluster_id, confluent_name)
);

CREATE TABLE IF NOT EXISTS node_interfaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT 'pxe',
  mac_address macaddr,
  ipv4_address inet,
  ipv4_gateway inet,
  is_pxe boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(node_id, name)
);

CREATE UNIQUE INDEX IF NOT EXISTS node_interfaces_mac_unique ON node_interfaces(mac_address) WHERE mac_address IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS node_interfaces_ipv4_unique ON node_interfaces(ipv4_address) WHERE ipv4_address IS NOT NULL;

CREATE TABLE IF NOT EXISTS bmc_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL UNIQUE REFERENCES nodes(id) ON DELETE CASCADE,
  address inet NOT NULL UNIQUE,
  method text NOT NULL DEFAULT 'ipmi' CHECK (method IN ('ipmi','redfish','lenovo-xcc','vmware','proxmox')),
  username_ref text NOT NULL DEFAULT '',
  password_ref text NOT NULL DEFAULT '',
  privilege text NOT NULL DEFAULT 'operator' CHECK (privilege IN ('user','operator','administrator')),
  credential_configured boolean NOT NULL DEFAULT false,
  console_url text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS node_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  member_expression text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'platform' CHECK (source IN ('platform','confluent')),
  sync_status text NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','synced','conflict','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, name),
  CHECK (name ~ '^[a-z0-9]+$')
);

CREATE TABLE IF NOT EXISTS node_group_memberships (
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES node_groups(id) ON DELETE CASCADE,
  priority integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(node_id, group_id)
);

CREATE TABLE IF NOT EXISTS node_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  default_template_id uuid,
  acceptance_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, slug),
  CHECK (slug ~ '^[a-z0-9][a-z0-9-]*$')
);

CREATE TABLE IF NOT EXISTS node_role_assignments (
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES node_roles(id) ON DELETE CASCADE,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(node_id, role_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS node_primary_role_unique ON node_role_assignments(node_id) WHERE is_primary;

CREATE TABLE IF NOT EXISTS os_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  name text NOT NULL,
  family text NOT NULL,
  version text NOT NULL,
  architecture text NOT NULL,
  distribution_name text NOT NULL DEFAULT '',
  profile_name text NOT NULL,
  source_path text NOT NULL DEFAULT '',
  checksum text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('draft','importing','ready','invalid','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, profile_name)
);

CREATE TABLE IF NOT EXISTS install_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  current_version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, name)
);

CREATE TABLE IF NOT EXISTS install_template_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES install_templates(id) ON DELETE CASCADE,
  version integer NOT NULL,
  image_id uuid REFERENCES os_images(id) ON DELETE SET NULL,
  timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  partitioning jsonb NOT NULL DEFAULT '[]'::jsonb,
  packages jsonb NOT NULL DEFAULT '[]'::jsonb,
  services jsonb NOT NULL DEFAULT '[]'::jsonb,
  sync_files jsonb NOT NULL DEFAULT '[]'::jsonb,
  kickstart_custom text NOT NULL DEFAULT '',
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(template_id, version)
);

ALTER TABLE node_roles DROP CONSTRAINT IF EXISTS node_roles_default_template_fk;
ALTER TABLE node_roles ADD CONSTRAINT node_roles_default_template_fk FOREIGN KEY(default_template_id) REFERENCES install_templates(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  stage text NOT NULL CHECK (stage IN ('pre','post','firstboot')),
  language text NOT NULL CHECK (language IN ('bash','python')),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, slug)
);

CREATE TABLE IF NOT EXISTS script_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  script_id uuid NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  version integer NOT NULL,
  content text NOT NULL,
  checksum text NOT NULL,
  compatibility jsonb NOT NULL DEFAULT '{}'::jsonb,
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  dependencies jsonb NOT NULL DEFAULT '[]'::jsonb,
  timeout_seconds integer NOT NULL DEFAULT 900 CHECK (timeout_seconds BETWEEN 1 AND 86400),
  risk_level text NOT NULL DEFAULT 'medium' CHECK (risk_level IN ('low','medium','high')),
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(script_id, version)
);

CREATE TABLE IF NOT EXISTS script_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  script_version_id uuid NOT NULL REFERENCES script_versions(id) ON DELETE CASCADE,
  scope_type text NOT NULL CHECK (scope_type IN ('node','group','role','template')),
  scope_id uuid NOT NULL,
  mode text NOT NULL DEFAULT 'include' CHECK (mode IN ('include','exclude')),
  sort_order integer NOT NULL DEFAULT 100,
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(script_version_id, scope_type, scope_id)
);

CREATE TABLE IF NOT EXISTS software_repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('yum','apt','pip','conda')),
  upstream_url text NOT NULL DEFAULT '',
  local_path text NOT NULL,
  publish_url text NOT NULL DEFAULT '',
  sync_schedule text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','syncing','ready','failed','disabled')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, name),
  UNIQUE(local_path)
);

CREATE TABLE IF NOT EXISTS repository_sync_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id uuid NOT NULL REFERENCES software_repositories(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','cancelled')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  message text NOT NULL DEFAULT '',
  bytes_synced bigint NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS repository_one_active_sync ON repository_sync_runs(repository_id) WHERE status IN ('queued','running');

CREATE TABLE IF NOT EXISTS managed_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  key text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  required boolean NOT NULL DEFAULT true,
  probe_type text NOT NULL,
  unit_names jsonb NOT NULL DEFAULT '[]'::jsonb,
  config_paths jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'unknown' CHECK (status IN ('healthy','degraded','failed','unknown')),
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, key)
);

CREATE TABLE IF NOT EXISTS service_health_samples (
  id bigserial PRIMARY KEY,
  service_id uuid NOT NULL REFERENCES managed_services(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('healthy','degraded','failed','unknown')),
  latency_ms integer,
  summary text NOT NULL DEFAULT '',
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  checked_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS service_health_samples_service_time ON service_health_samples(service_id, checked_at DESC);

CREATE TABLE IF NOT EXISTS service_config_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id uuid NOT NULL REFERENCES managed_services(id) ON DELETE CASCADE,
  version integer NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated','applied','failed','rolled_back')),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  rendered_files jsonb NOT NULL DEFAULT '[]'::jsonb,
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  change_summary text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  applied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(service_id, version)
);

CREATE TABLE IF NOT EXISTS deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('new_cluster','add_nodes','reinstall_upgrade')),
  template_version_id uuid REFERENCES install_template_versions(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validating','queued','running','paused','completed','failed','cancelled')),
  current_stage integer NOT NULL DEFAULT 1 CHECK (current_stage BETWEEN 1 AND 6),
  created_by text NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS deployment_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deployment_id uuid NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
  name text NOT NULL,
  batch_order integer NOT NULL,
  concurrency integer NOT NULL DEFAULT 10 CHECK (concurrency > 0),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','paused','completed','failed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(deployment_id, batch_order)
);

CREATE TABLE IF NOT EXISTS deployment_nodes (
  deployment_id uuid NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  batch_id uuid REFERENCES deployment_batches(id) ON DELETE SET NULL,
  stage integer NOT NULL DEFAULT 1 CHECK (stage BETWEEN 1 AND 6),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','blocked','completed','failed','cancelled')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  message text NOT NULL DEFAULT '',
  started_at timestamptz,
  finished_at timestamptz,
  PRIMARY KEY(deployment_id, node_id)
);

CREATE TABLE IF NOT EXISTS deployment_events (
  id bigserial PRIMARY KEY,
  deployment_id uuid NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
  node_id uuid REFERENCES nodes(id) ON DELETE CASCADE,
  stage integer,
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('debug','info','warning','error')),
  message text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  type text NOT NULL,
  name text NOT NULL,
  target_expression text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','cancelled')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  risk_level text NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low','medium','high','critical')),
  idempotency_key text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  message text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS jobs_idempotency_unique ON jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS job_targets (
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  node_id uuid NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','skipped','cancelled')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  exit_code integer,
  message text NOT NULL DEFAULT '',
  started_at timestamptz,
  finished_at timestamptz,
  PRIMARY KEY(job_id, node_id)
);

CREATE TABLE IF NOT EXISTS job_events (
  id bigserial PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  node_id uuid REFERENCES nodes(id) ON DELETE CASCADE,
  stream text NOT NULL DEFAULT 'system' CHECK (stream IN ('system','stdout','stderr')),
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warning','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
  source_type text NOT NULL,
  source_id text NOT NULL,
  title text NOT NULL,
  message text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_by text,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  UNIQUE(cluster_id, fingerprint)
);

CREATE TABLE IF NOT EXISTS alert_events (
  id bigserial PRIMARY KEY,
  alert_id uuid NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('opened','updated','acknowledged','resolved','reopened')),
  actor text NOT NULL DEFAULT 'system',
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rbac_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  description text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id uuid NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY(role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES rbac_roles(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, role_id)
);

CREATE TABLE IF NOT EXISTS audit_events (
  id bigserial PRIMARY KEY,
  request_id text NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL DEFAULT '',
  outcome text NOT NULL CHECK (outcome IN ('success','failure','denied')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address inet,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION prevent_node_name_conflict() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM node_groups WHERE cluster_id = NEW.cluster_id AND name = NEW.name) THEN
    RAISE EXCEPTION 'node name conflicts with node group: %', NEW.name USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS prevent_node_group_name_conflict ON nodes;
CREATE TRIGGER prevent_node_group_name_conflict
BEFORE INSERT OR UPDATE OF name, cluster_id ON nodes
FOR EACH ROW EXECUTE FUNCTION prevent_node_name_conflict();

CREATE OR REPLACE FUNCTION prevent_group_name_conflict() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM nodes WHERE cluster_id = NEW.cluster_id AND name = NEW.name) THEN
    RAISE EXCEPTION 'node group conflicts with node name: %', NEW.name USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS prevent_group_node_name_conflict ON node_groups;
CREATE TRIGGER prevent_group_node_name_conflict
BEFORE INSERT OR UPDATE OF name, cluster_id ON node_groups
FOR EACH ROW EXECUTE FUNCTION prevent_group_name_conflict();

INSERT INTO clusters (name, description) VALUES ('default-cluster', '本地 Confluent 集群') ON CONFLICT (name) DO NOTHING;

INSERT INTO node_roles (cluster_id, slug, name, description)
SELECT id, role.slug, role.name, role.description
FROM clusters
CROSS JOIN (VALUES
  ('login', '登录节点', '用户登录与交互入口'),
  ('io', 'IO 节点', '并行文件系统和数据服务'),
  ('ldap-manager', 'LDAP 管理节点', '目录服务管理'),
  ('slurm-manager', 'Slurm 管理节点', '作业调度管理'),
  ('cpu-compute', 'CPU 计算节点', '通用 CPU 计算'),
  ('gpu-compute', 'GPU 计算节点', 'GPU 加速计算')
) AS role(slug, name, description)
WHERE clusters.name = 'default-cluster'
ON CONFLICT (cluster_id, slug) DO NOTHING;

INSERT INTO managed_services (cluster_id, key, name, description, required, probe_type, unit_names)
SELECT id, service.key, service.name, service.description, service.required, service.probe_type, service.unit_names::jsonb
FROM clusters
CROSS JOIN (VALUES
  ('confluent', 'Confluent', '节点管理与 PXE 响应核心服务', true, 'confluent', '["confluent.service"]'),
  ('pxe-dhcp', 'PXE DHCP', 'Confluent PXE DHCP 响应', true, 'udp-port', '["confluent.service"]'),
  ('tftp', 'TFTP', 'Legacy PXE 启动文件分发', false, 'udp-port', '["tftp.socket"]'),
  ('http', 'HTTP', 'Profile 与安装内容分发', true, 'http', '["httpd.service","nginx.service"]'),
  ('dns', 'DNS', '集群主机名解析', true, 'dns', '["dnsmasq.service","named.service"]'),
  ('ntp', 'NTP', '集群时间同步', true, 'ntp', '["chronyd.service"]'),
  ('rsyslog', 'rsyslog', '节点集中日志', false, 'systemd', '["rsyslog.service"]'),
  ('postgresql', 'PostgreSQL', '平台业务数据库', true, 'postgresql', '["confluent-ui-postgresql.service"]')
) AS service(key, name, description, required, probe_type, unit_names)
WHERE clusters.name = 'default-cluster'
ON CONFLICT (cluster_id, key) DO NOTHING;
