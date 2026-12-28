ALTER TABLE plan_segment
  ADD COLUMN phases JSONB,
  ADD CONSTRAINT plan_segment_phases_objet CHECK (phases IS NULL OR jsonb_typeof(phases) = 'object');

ALTER TABLE plan_segment_active
  ADD COLUMN phases JSONB,
  ADD CONSTRAINT plan_segment_active_phases_objet CHECK (phases IS NULL OR jsonb_typeof(phases) = 'object');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'staffing_window_sans_chevauchement') THEN
    ALTER TABLE staffing_window
      ADD CONSTRAINT staffing_window_sans_chevauchement
      EXCLUDE USING gist (pool_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&);
  END IF;
END;
$$;
