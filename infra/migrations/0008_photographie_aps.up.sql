CREATE TABLE scheduling_profile (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  code TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  priorities JSONB NOT NULL CHECK (jsonb_typeof(priorities) = 'array'),
  objective JSONB NOT NULL CHECK (jsonb_typeof(objective) = 'object'),
  frozen_until_seconds INTEGER NOT NULL CHECK (frozen_until_seconds >= 0),
  limited_until_seconds INTEGER NOT NULL CHECK (limited_until_seconds >= frozen_until_seconds),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (section_id, code, version)
);

ALTER TABLE work_order
  ADD COLUMN urgency_declared BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN urgency_motive TEXT,
  ADD COLUMN urgency_author_id UUID REFERENCES mespa_user (id),
  ADD COLUMN urgency_valid_until TIMESTAMPTZ,
  ADD COLUMN urgency_weight NUMERIC CHECK (urgency_weight IS NULL OR urgency_weight > 0),
  ADD CONSTRAINT work_order_urgence_coherente CHECK (
    NOT urgency_declared OR (urgency_motive IS NOT NULL AND urgency_author_id IS NOT NULL)
  );

ALTER TABLE routing_step_predecessor ADD COLUMN max_delay_seconds INTEGER CHECK (max_delay_seconds IS NULL OR max_delay_seconds >= delay_seconds);
ALTER TABLE work_order_operation_predecessor ADD COLUMN max_delay_seconds INTEGER CHECK (max_delay_seconds IS NULL OR max_delay_seconds >= delay_seconds);

CREATE TABLE quantity_conversion (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES site (id),
  from_unit TEXT NOT NULL,
  to_unit TEXT NOT NULL,
  factor NUMERIC NOT NULL CHECK (factor > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (site_id, from_unit, to_unit),
  CHECK (from_unit <> to_unit)
);

CREATE TABLE setup_rule (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  from_setup_key TEXT NOT NULL,
  to_setup_key TEXT NOT NULL,
  setup_seconds INTEGER NOT NULL CHECK (setup_seconds >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (section_id, from_setup_key, to_setup_key)
);

ALTER TABLE work_order_progress
  ADD COLUMN completed_phases TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN occupied BOOLEAN,
  ADD COLUMN occupancy_certain BOOLEAN,
  ADD COLUMN work_started_at TIMESTAMPTZ,
  ADD COLUMN open_windows JSONB,
  ADD CONSTRAINT work_order_progress_phases_valides CHECK (
    completed_phases <@ ARRAY['setup', 'startup', 'run']::text[]
  ),
  ADD CONSTRAINT work_order_progress_fenetres_valides CHECK (open_windows IS NULL OR jsonb_typeof(open_windows) = 'array');

CREATE TABLE operation_external_bound (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id UUID NOT NULL REFERENCES operation_identity (id),
  predecessor_operation_id UUID REFERENCES operation_identity (id),
  source TEXT NOT NULL,
  min_delay_seconds INTEGER NOT NULL CHECK (min_delay_seconds >= 0),
  max_delay_seconds INTEGER CHECK (max_delay_seconds IS NULL OR max_delay_seconds >= min_delay_seconds),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX operation_external_bound_operation_idx ON operation_external_bound (operation_id, id);

CREATE TABLE workforce_pool_section (
  pool_id UUID NOT NULL REFERENCES workforce_pool (id) ON DELETE CASCADE,
  section_id UUID NOT NULL REFERENCES section (id) ON DELETE CASCADE,
  PRIMARY KEY (pool_id, section_id)
);

CREATE INDEX workforce_pool_section_section_idx ON workforce_pool_section (section_id, pool_id);

CREATE OR REPLACE FUNCTION validate_operation_workforce_section() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  operation_section_id UUID;
  pool_owner_section_id UUID;
BEGIN
  SELECT i.section_id INTO operation_section_id FROM operation_identity i WHERE i.id = NEW.operation_id;
  SELECT wp.section_id INTO pool_owner_section_id FROM workforce_pool wp WHERE wp.id = NEW.pool_id;
  IF operation_section_id IS NULL OR pool_owner_section_id IS NULL OR (
    pool_owner_section_id <> operation_section_id AND NOT EXISTS (
      SELECT 1 FROM workforce_pool_section wps
      WHERE wps.pool_id = NEW.pool_id AND wps.section_id = operation_section_id
    )
  ) THEN
    RAISE EXCEPTION 'groupe % hors de la section de l’opération %', NEW.pool_id, NEW.operation_id;
  END IF;
  RETURN NEW;
END;
$$;

ALTER TABLE simulation_input
  ADD COLUMN snapshot_version INTEGER NOT NULL DEFAULT 1 CHECK (snapshot_version IN (1, 2)),
  ADD COLUMN business_fingerprint TEXT,
  ADD COLUMN parameters_fingerprint TEXT,
  ADD COLUMN scenario_diff JSONB;

CREATE INDEX simulation_input_business_idx ON simulation_input (business_fingerprint, parameters_fingerprint);

ALTER TABLE simulation ADD COLUMN correlation_id UUID;

CREATE FUNCTION protect_simulation_input_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'photographie de simulation immuable: %', OLD.id;
END;
$$;

CREATE TRIGGER simulation_input_immutable
BEFORE UPDATE OR DELETE ON simulation_input
FOR EACH ROW EXECUTE FUNCTION protect_simulation_input_immutable();
