ALTER TABLE install_template_versions
  DROP CONSTRAINT IF EXISTS install_template_versions_image_id_fkey;

ALTER TABLE install_template_versions
  ADD CONSTRAINT install_template_versions_image_id_fkey
  FOREIGN KEY (image_id) REFERENCES os_images(id) ON DELETE RESTRICT;

ALTER TABLE deployments
  DROP CONSTRAINT IF EXISTS deployments_template_version_id_fkey;

ALTER TABLE deployments
  ADD CONSTRAINT deployments_template_version_id_fkey
  FOREIGN KEY (template_version_id) REFERENCES install_template_versions(id) ON DELETE RESTRICT;

ALTER TABLE node_roles
  DROP CONSTRAINT IF EXISTS node_roles_default_template_fk;

ALTER TABLE node_roles
  ADD CONSTRAINT node_roles_default_template_fk
  FOREIGN KEY (default_template_id) REFERENCES install_templates(id) ON DELETE RESTRICT;
