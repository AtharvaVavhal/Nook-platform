-- phase-scope: slice-5.20
-- Additive only: one new table, no existing row read, changed or backfilled. Rows are written by the API when a backup job
-- reports its own result (V2.5d). They hold operational metadata only, never backup content or a storage address.
-- Retention: rows older than 400 days may be removed by an operator (see docs/platform/SUPERADMIN_V2_5D.md); the console shows 90 days.
CREATE TABLE backup_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id text NOT NULL,
  backup_type text NOT NULL,
  status text NOT NULL,
  trigger text,
  started_at timestamptz(6) NOT NULL,
  completed_at timestamptz(6),
  duration_ms integer,
  size_bytes bigint,
  object_count integer,
  artifact_reference text,
  artifact_sha256 text,
  integrity_status text NOT NULL DEFAULT 'NOT_CHECKED',
  encryption_status text NOT NULL DEFAULT 'NOT_CHECKED',
  failure_category text,
  reported_at timestamptz(6) NOT NULL DEFAULT now(),
  schema_version integer NOT NULL DEFAULT 1,
  CONSTRAINT backup_runs_pkey PRIMARY KEY (id),
  CONSTRAINT backup_runs_run_id_check CHECK (run_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  CONSTRAINT backup_runs_type_check CHECK (backup_type IN ('DATABASE', 'OBJECT_STORAGE')),
  CONSTRAINT backup_runs_status_check CHECK (status IN ('RUNNING', 'SUCCESS', 'FAILED')),
  CONSTRAINT backup_runs_trigger_check CHECK (trigger IS NULL OR trigger IN ('SCHEDULED', 'MANUAL')),
  CONSTRAINT backup_runs_integrity_check CHECK (integrity_status IN ('VERIFIED', 'FAILED', 'NOT_CHECKED')),
  CONSTRAINT backup_runs_encryption_check CHECK (encryption_status IN ('ENCRYPTED', 'FAILED', 'NOT_CHECKED')),
  CONSTRAINT backup_runs_failure_check CHECK (failure_category IS NULL OR failure_category ~ '^[A-Z_]{3,40}$'),
  CONSTRAINT backup_runs_reference_check CHECK (artifact_reference IS NULL OR artifact_reference ~ '^[A-Za-z0-9._-]{1,120}$'),
  CONSTRAINT backup_runs_sha256_check CHECK (artifact_sha256 IS NULL OR artifact_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT backup_runs_numbers_check CHECK (
    (duration_ms IS NULL OR duration_ms BETWEEN 0 AND 86400000)
    AND (size_bytes IS NULL OR size_bytes >= 0)
    AND (object_count IS NULL OR object_count >= 0)
  ),
  CONSTRAINT backup_runs_state_check CHECK (
    (status = 'RUNNING' AND completed_at IS NULL)
    OR (status IN ('SUCCESS', 'FAILED') AND completed_at IS NOT NULL AND completed_at >= started_at)
  ),
  CONSTRAINT backup_runs_failure_only_when_failed CHECK (status = 'FAILED' OR failure_category IS NULL)
);
CREATE UNIQUE INDEX backup_runs_backup_type_run_id_key ON backup_runs (backup_type, run_id);
CREATE INDEX backup_runs_backup_type_started_at_idx ON backup_runs (backup_type, started_at DESC);
CREATE INDEX backup_runs_last_success_idx ON backup_runs (backup_type, completed_at DESC) WHERE status = 'SUCCESS';
