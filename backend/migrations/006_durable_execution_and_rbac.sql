ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  ADD COLUMN IF NOT EXISTS acceptance_deadline_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz,
  ADD COLUMN IF NOT EXISTS result jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS request_fingerprint text NOT NULL DEFAULT '';

DROP INDEX IF EXISTS jobs_idempotency_unique;

CREATE UNIQUE INDEX IF NOT EXISTS jobs_actor_idempotency_unique
  ON jobs(created_by,idempotency_key) WHERE idempotency_key IS NOT NULL;

ALTER TABLE job_targets
  ADD COLUMN IF NOT EXISTS stage text NOT NULL DEFAULT 'queued',
  ADD COLUMN IF NOT EXISTS last_observed_at timestamptz;

ALTER TABLE job_events
  ADD COLUMN IF NOT EXISTS event_type text NOT NULL DEFAULT 'message',
  ADD COLUMN IF NOT EXISTS event_key text,
  ADD COLUMN IF NOT EXISTS details jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS job_events_event_key_unique
  ON job_events(event_key) WHERE event_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS job_events_job_node_time
  ON job_events(job_id, node_id, created_at DESC);

CREATE TABLE IF NOT EXISTS operation_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  command text NOT NULL,
  args jsonb NOT NULL DEFAULT '[]'::jsonb,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','waiting_acceptance','completed','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 20),
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_owner text,
  lease_generation bigint NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  heartbeat_at timestamptz,
  dispatch_started_at timestamptz,
  dispatch_completed_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS operation_commands_claimable
  ON operation_commands(state, available_at, lease_expires_at, created_at);

CREATE TABLE IF NOT EXISTS resource_mutations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  resource_type text NOT NULL CHECK (resource_type IN ('node')),
  resource_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('create','update')),
  state text NOT NULL DEFAULT 'started'
    CHECK (state IN ('started','database_applied','confluent_applied','completed','compensating','compensated','failed')),
  desired_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text NOT NULL DEFAULT '',
  error_message text NOT NULL DEFAULT '',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS resource_mutations_resource_time
  ON resource_mutations(resource_type, resource_id, created_at DESC);

CREATE TABLE IF NOT EXISTS legacy_migration_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_fingerprint text NOT NULL UNIQUE,
  source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK (status IN ('running','completed','failed')),
  counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text NOT NULL DEFAULT '',
  executed_by text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

INSERT INTO permissions (key, description) VALUES
  ('dashboard.read', '查看集群总览'),
  ('resources.read', '查看节点、节点组和节点角色'),
  ('resources.write', '新增、编辑和同步节点资源'),
  ('operations.read', '查看任务和逐节点事件'),
  ('operations.execute', '提交电源、命令和部署操作'),
  ('catalog.read', '查看镜像、安装模板和脚本'),
  ('catalog.write', '维护镜像、安装模板和脚本'),
  ('repositories.read', '查看软件源'),
  ('repositories.write', '维护软件源'),
  ('services.read', '查看服务状态和配置'),
  ('services.write', '修改配置和管理服务'),
  ('migration.execute', '显式执行旧数据迁移'),
  ('audit.read', '查看审计记录'),
  ('rbac.manage', '管理平台用户、角色与权限')
ON CONFLICT (key) DO UPDATE SET description=EXCLUDED.description;

INSERT INTO rbac_roles (slug, name, description) VALUES
  ('platform-admin', '平台管理员', '拥有平台全部权限'),
  ('cluster-operator', '集群运维员', '可管理节点并执行部署和日常运维'),
  ('auditor', '只读审计员', '仅可查看平台数据和审计记录')
ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name,description=EXCLUDED.description;

INSERT INTO role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM rbac_roles role CROSS JOIN permissions permission
WHERE role.slug='platform-admin'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM rbac_roles role JOIN permissions permission ON permission.key = ANY(ARRAY[
  'dashboard.read','resources.read','resources.write','operations.read','operations.execute',
  'catalog.read','repositories.read','services.read'
])
WHERE role.slug='cluster-operator'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT role.id, permission.id
FROM rbac_roles role JOIN permissions permission ON permission.key = ANY(ARRAY[
  'dashboard.read','resources.read','operations.read','catalog.read','repositories.read','services.read','audit.read'
])
WHERE role.slug='auditor'
ON CONFLICT DO NOTHING;
