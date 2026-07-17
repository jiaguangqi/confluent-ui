CREATE TABLE IF NOT EXISTS platform_seed_runs (
  seed_key text NOT NULL,
  cluster_id uuid NOT NULL REFERENCES clusters(id) ON DELETE CASCADE,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(seed_key, cluster_id)
);
