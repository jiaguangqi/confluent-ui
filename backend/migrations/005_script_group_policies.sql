CREATE TABLE IF NOT EXISTS script_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  scope_type text NOT NULL DEFAULT 'group' CHECK (scope_type IN ('global','group','node')),
  priority integer NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 9999),
  enabled boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  sync_status text NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','synced','failed')),
  last_applied_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(cluster_id, name),
  CHECK (NOT is_default OR scope_type='global')
);

CREATE UNIQUE INDEX IF NOT EXISTS script_policies_default_cluster_unique
  ON script_policies(cluster_id) WHERE is_default;

CREATE INDEX IF NOT EXISTS script_policies_cluster_scope_idx
  ON script_policies(cluster_id,scope_type,enabled,priority);

CREATE TABLE IF NOT EXISTS script_policy_targets (
  policy_id uuid NOT NULL REFERENCES script_policies(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('group','node')),
  target_id uuid NOT NULL,
  mode text NOT NULL DEFAULT 'include' CHECK (mode IN ('include','exclude')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(policy_id,target_type,target_id,mode),
  CHECK (target_type='node' OR mode='include')
);

CREATE INDEX IF NOT EXISTS script_policy_targets_lookup_idx
  ON script_policy_targets(target_type,target_id,mode);

CREATE TABLE IF NOT EXISTS script_policy_scripts (
  policy_id uuid NOT NULL REFERENCES script_policies(id) ON DELETE CASCADE,
  script_id uuid NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  script_version_id uuid NOT NULL REFERENCES script_versions(id) ON DELETE RESTRICT,
  sort_order integer NOT NULL DEFAULT 100 CHECK (sort_order BETWEEN 0 AND 9999),
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(policy_id,script_id)
);

CREATE INDEX IF NOT EXISTS script_policy_scripts_order_idx
  ON script_policy_scripts(policy_id,sort_order,script_id);

INSERT INTO script_policies (cluster_id,name,description,scope_type,priority,enabled,is_default,sync_status)
SELECT c.id,'全局默认安装策略','没有命中特定节点策略时，PXE 安装仅执行此策略中的脚本。','global',0,true,true,'pending'
FROM clusters c
ON CONFLICT DO NOTHING;

INSERT INTO script_policy_scripts (policy_id,script_id,script_version_id,sort_order)
SELECT p.id,s.id,v.id,
  CASE s.slug WHEN 'cluster-security-baseline' THEN 100 WHEN 'confluent-ssh-trust-validation' THEN 120 ELSE 500 END
FROM script_policies p
JOIN scripts s ON s.cluster_id=p.cluster_id
JOIN LATERAL (
  SELECT sv.id FROM script_versions sv
  WHERE sv.script_id=s.id AND sv.published_at IS NOT NULL
  ORDER BY sv.version DESC LIMIT 1
) v ON true
WHERE p.is_default=true
  AND s.slug IN ('cluster-security-baseline','confluent-ssh-trust-validation')
ON CONFLICT (policy_id,script_id) DO UPDATE SET
  script_version_id=EXCLUDED.script_version_id,
  sort_order=EXCLUDED.sort_order,
  updated_at=now();

-- 策略成为 PXE 配置的新事实来源后，旧的物化结果必须重新生成。
UPDATE install_template_materializations m
SET status='stale',error_message='',updated_at=now()
FROM install_template_versions v,install_templates t
WHERE m.template_version_id=v.id
  AND v.template_id=t.id
  AND v.version=t.current_version
  AND m.status IN ('ready','failed');
