ALTER TABLE install_template_versions
  ADD COLUMN IF NOT EXISTS installer_type text NOT NULL DEFAULT 'kickstart',
  ADD COLUMN IF NOT EXISTS custom_config text NOT NULL DEFAULT '';

ALTER TABLE install_template_versions
  DROP CONSTRAINT IF EXISTS install_template_versions_installer_type_check;

ALTER TABLE install_template_versions
  ADD CONSTRAINT install_template_versions_installer_type_check
  CHECK (installer_type IN ('kickstart','autoinstall','autoyast','preseed','weasel'));

UPDATE install_template_versions v
SET installer_type = CASE
  WHEN lower(i.family) IN ('ubuntu') THEN 'autoinstall'
  WHEN lower(i.family) IN ('sles','suse','opensuse') THEN 'autoyast'
  WHEN lower(i.family) IN ('debian') THEN 'preseed'
  WHEN lower(i.family) IN ('vmware','esxi') THEN 'weasel'
  ELSE 'kickstart'
END,
custom_config = CASE WHEN v.custom_config = '' THEN v.kickstart_custom ELSE v.custom_config END
FROM os_images i
WHERE i.id = v.image_id;

CREATE INDEX IF NOT EXISTS install_template_versions_image_idx
  ON install_template_versions(image_id);

CREATE TABLE IF NOT EXISTS install_template_materializations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_version_id uuid NOT NULL UNIQUE REFERENCES install_template_versions(id) ON DELETE CASCADE,
  source_profile_name text NOT NULL,
  deployment_profile_name text NOT NULL UNIQUE,
  installer_type text NOT NULL CHECK (installer_type IN ('kickstart','autoinstall','autoyast','preseed','weasel')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','failed','stale')),
  manifest jsonb NOT NULL DEFAULT '{}'::jsonb,
  backup_path text NOT NULL DEFAULT '',
  error_message text NOT NULL DEFAULT '',
  materialized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS install_template_materializations_status_idx
  ON install_template_materializations(status, updated_at DESC);
