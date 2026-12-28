DROP TABLE IF EXISTS plan_restore_preview;

ALTER TABLE simulation_preview
  DROP COLUMN IF EXISTS invalidated_at,
  DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS summary_fingerprint,
  DROP COLUMN IF EXISTS profile_version,
  DROP COLUMN IF EXISTS profile_id,
  DROP COLUMN IF EXISTS parameters_fingerprint,
  DROP COLUMN IF EXISTS business_fingerprint,
  DROP COLUMN IF EXISTS result_fingerprint,
  DROP COLUMN IF EXISTS result_id,
  DROP COLUMN IF EXISTS actor_id;
