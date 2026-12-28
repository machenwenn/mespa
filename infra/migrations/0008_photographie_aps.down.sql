DROP TRIGGER simulation_input_immutable ON simulation_input;
DROP FUNCTION protect_simulation_input_immutable();

ALTER TABLE simulation DROP COLUMN correlation_id;
DROP INDEX simulation_input_business_idx;
ALTER TABLE simulation_input
  DROP COLUMN scenario_diff,
  DROP COLUMN parameters_fingerprint,
  DROP COLUMN business_fingerprint,
  DROP COLUMN snapshot_version;

CREATE OR REPLACE FUNCTION validate_operation_workforce_section() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  operation_section_id UUID;
  pool_section_id UUID;
BEGIN
  SELECT i.section_id INTO operation_section_id FROM operation_identity i WHERE i.id = NEW.operation_id;
  SELECT wp.section_id INTO pool_section_id FROM workforce_pool wp WHERE wp.id = NEW.pool_id;
  IF operation_section_id IS NULL OR pool_section_id IS NULL OR pool_section_id <> operation_section_id THEN
    RAISE EXCEPTION 'groupe % hors de la section de l operasyon %', NEW.pool_id, NEW.operation_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TABLE workforce_pool_section;
DROP TABLE operation_external_bound;

ALTER TABLE work_order_progress
  DROP CONSTRAINT work_order_progress_fenetres_valides,
  DROP CONSTRAINT work_order_progress_phases_valides,
  DROP COLUMN open_windows,
  DROP COLUMN work_started_at,
  DROP COLUMN occupancy_certain,
  DROP COLUMN occupied,
  DROP COLUMN completed_phases;

DROP TABLE setup_rule;
DROP TABLE quantity_conversion;
ALTER TABLE work_order_operation_predecessor DROP COLUMN max_delay_seconds;
ALTER TABLE routing_step_predecessor DROP COLUMN max_delay_seconds;
ALTER TABLE work_order
  DROP CONSTRAINT work_order_urgence_coherente,
  DROP COLUMN urgency_valid_until,
  DROP COLUMN urgency_weight,
  DROP COLUMN urgency_author_id,
  DROP COLUMN urgency_motive,
  DROP COLUMN urgency_declared;
DROP TABLE scheduling_profile;
