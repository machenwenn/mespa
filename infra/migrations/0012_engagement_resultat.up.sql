ALTER TABLE simulation_preview
  ADD COLUMN actor_id UUID REFERENCES mespa_user (id),
  ADD COLUMN result_id UUID REFERENCES simulation_result (id),
  ADD COLUMN result_fingerprint TEXT,
  ADD COLUMN business_fingerprint TEXT,
  ADD COLUMN parameters_fingerprint TEXT,
  ADD COLUMN profile_id UUID REFERENCES scheduling_profile (id),
  ADD COLUMN profile_version INTEGER,
  ADD COLUMN summary_fingerprint TEXT,
  ADD COLUMN expires_at TIMESTAMPTZ,
  ADD COLUMN invalidated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS simulation_preview_actor_idx
  ON simulation_preview (actor_id, simulation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS plan_restore_preview (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  target_version_id UUID NOT NULL REFERENCES plan_version (id),
  token TEXT NOT NULL UNIQUE,
  actor_id UUID NOT NULL REFERENCES mespa_user (id),
  plan_version_id UUID NOT NULL REFERENCES plan_version (id),
  plan_version_number INTEGER NOT NULL,
  target_fingerprint TEXT NOT NULL,
  base_fingerprint TEXT NOT NULL,
  summary_fingerprint TEXT NOT NULL,
  reason TEXT NOT NULL,
  reference_date TIMESTAMPTZ NOT NULL,
  horizon_seconds INTEGER NOT NULL CHECK (horizon_seconds >= 60),
  summary JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS plan_restore_preview_actor_idx
  ON plan_restore_preview (actor_id, section_id, created_at DESC);
