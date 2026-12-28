CREATE TABLE article (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES site (id),
  code TEXT NOT NULL,
  unit TEXT NOT NULL CHECK (length(btrim(unit)) > 0),
  UNIQUE (site_id, code)
);

CREATE TABLE article_revision (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id UUID NOT NULL REFERENCES article (id),
  code TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED')),
  valid_from TIMESTAMPTZ,
  valid_to TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (article_id, code, version),
  CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to > valid_from)
);

CREATE TABLE routing (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  article_revision_id UUID NOT NULL REFERENCES article_revision (id),
  code TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED')),
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (article_revision_id, code, version),
  CHECK ((status = 'PUBLISHED' AND published_at IS NOT NULL) OR (status = 'DRAFT' AND published_at IS NULL))
);

CREATE UNIQUE INDEX routing_publie_unique_sur_revision ON routing (article_revision_id) WHERE status = 'PUBLISHED';

CREATE TABLE routing_step (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  routing_id UUID NOT NULL REFERENCES routing (id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position > 0),
  quantity_reference NUMERIC NOT NULL CHECK (quantity_reference > 0),
  quantity_unit TEXT NOT NULL,
  raw_time_seconds NUMERIC NOT NULL CHECK (raw_time_seconds >= 0),
  raw_time_unit TEXT NOT NULL CHECK (raw_time_unit = 'second'),
  setup_seconds NUMERIC NOT NULL DEFAULT 0 CHECK (setup_seconds >= 0),
  startup_seconds NUMERIC NOT NULL DEFAULT 0 CHECK (startup_seconds >= 0),
  efficiency_ratio NUMERIC NOT NULL CHECK (efficiency_ratio > 0),
  efficiency_unit TEXT NOT NULL CHECK (efficiency_unit = 'ratio'),
  interruptible BOOLEAN NOT NULL,
  pause_rule TEXT NOT NULL CHECK (pause_rule IN ('AUCUNE', 'PAUSES_EXCLUES')),
  setup_key TEXT,
  UNIQUE (routing_id, code),
  UNIQUE (routing_id, position),
  UNIQUE (id, routing_id)
);

CREATE TABLE routing_step_slot (
  step_id UUID NOT NULL REFERENCES routing_step (id) ON DELETE CASCADE,
  slot_id UUID NOT NULL REFERENCES resource_slot (id),
  PRIMARY KEY (step_id, slot_id)
);

CREATE TABLE routing_step_workforce (
  step_id UUID NOT NULL REFERENCES routing_step (id) ON DELETE CASCADE,
  pool_id UUID NOT NULL REFERENCES workforce_pool (id),
  setup_count INTEGER NOT NULL CHECK (setup_count >= 0),
  startup_count INTEGER NOT NULL CHECK (startup_count >= 0),
  run_count INTEGER NOT NULL CHECK (run_count >= 0),
  PRIMARY KEY (step_id, pool_id)
);

CREATE TABLE routing_step_predecessor (
  step_id UUID NOT NULL,
  predecessor_step_id UUID NOT NULL,
  routing_id UUID NOT NULL,
  delay_seconds INTEGER NOT NULL CHECK (delay_seconds >= 0),
  delay_unit TEXT NOT NULL CHECK (delay_unit = 'second'),
  PRIMARY KEY (step_id, predecessor_step_id),
  FOREIGN KEY (step_id, routing_id) REFERENCES routing_step (id, routing_id) ON DELETE CASCADE,
  FOREIGN KEY (predecessor_step_id, routing_id) REFERENCES routing_step (id, routing_id),
  CHECK (step_id <> predecessor_step_id)
);

CREATE INDEX routing_step_predecessor_idx ON routing_step_predecessor (predecessor_step_id, step_id);

ALTER TABLE work_order ADD COLUMN article_revision_id UUID REFERENCES article_revision (id);
ALTER TABLE work_order ADD COLUMN routing_id UUID REFERENCES routing (id);
ALTER TABLE work_order_snapshot ADD COLUMN article_revision_id UUID REFERENCES article_revision (id);
ALTER TABLE work_order_snapshot ADD COLUMN routing_id UUID REFERENCES routing (id);
ALTER TABLE work_order_snapshot ADD COLUMN sealed BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX work_order_snapshot_of_unique ON work_order_snapshot (work_order_id);

CREATE TABLE operation_identity (
  id UUID PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('STANDARD', 'LEGACY')),
  section_id UUID REFERENCES section (id),
  work_order_id UUID REFERENCES work_order (id),
  diagnostic TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (kind = 'STANDARD' AND section_id IS NOT NULL AND work_order_id IS NOT NULL AND diagnostic IS NULL)
    OR (kind = 'LEGACY' AND diagnostic IS NOT NULL)
  )
);

CREATE INDEX operation_identity_section_idx ON operation_identity (section_id, work_order_id);
CREATE INDEX operation_identity_of_idx ON operation_identity (work_order_id, id);

CREATE TABLE work_order_operation (
  operation_id UUID PRIMARY KEY REFERENCES operation_identity (id),
  snapshot_id UUID NOT NULL REFERENCES work_order_snapshot (id),
  work_order_id UUID NOT NULL REFERENCES work_order (id),
  routing_step_id UUID NOT NULL REFERENCES routing_step (id),
  code TEXT NOT NULL,
  position INTEGER NOT NULL,
  quantity NUMERIC NOT NULL CHECK (quantity > 0),
  quantity_reference NUMERIC NOT NULL CHECK (quantity_reference > 0),
  quantity_unit TEXT NOT NULL,
  raw_time_seconds NUMERIC NOT NULL CHECK (raw_time_seconds >= 0),
  raw_time_unit TEXT NOT NULL CHECK (raw_time_unit = 'second'),
  setup_seconds NUMERIC NOT NULL CHECK (setup_seconds >= 0),
  startup_seconds NUMERIC NOT NULL CHECK (startup_seconds >= 0),
  efficiency_ratio NUMERIC NOT NULL CHECK (efficiency_ratio > 0),
  efficiency_unit TEXT NOT NULL CHECK (efficiency_unit = 'ratio'),
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
  interruptible BOOLEAN NOT NULL,
  pause_rule TEXT NOT NULL CHECK (pause_rule IN ('AUCUNE', 'PAUSES_EXCLUES')),
  setup_key TEXT,
  version_calcul TEXT NOT NULL,
  UNIQUE (operation_id, snapshot_id),
  UNIQUE (snapshot_id, routing_step_id),
  UNIQUE (snapshot_id, position)
);

CREATE INDEX work_order_operation_of_idx ON work_order_operation (work_order_id, position);
CREATE INDEX work_order_operation_snapshot_idx ON work_order_operation (snapshot_id, position);

CREATE TABLE work_order_operation_state (
  operation_id UUID PRIMARY KEY REFERENCES work_order_operation (operation_id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'IN_PROGRESS', 'COMPLETED')),
  remaining_seconds INTEGER CHECK (remaining_seconds IS NULL OR remaining_seconds >= 0),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((state = 'PENDING' AND started_at IS NULL AND completed_at IS NULL) OR state <> 'PENDING'),
  CHECK ((state = 'COMPLETED' AND completed_at IS NOT NULL) OR state <> 'COMPLETED')
);

CREATE TABLE work_order_operation_slot (
  operation_id UUID NOT NULL REFERENCES work_order_operation (operation_id) ON DELETE CASCADE,
  slot_id UUID NOT NULL REFERENCES resource_slot (id),
  PRIMARY KEY (operation_id, slot_id)
);

CREATE INDEX work_order_operation_slot_idx ON work_order_operation_slot (slot_id, operation_id);

CREATE TABLE work_order_operation_workforce (
  operation_id UUID NOT NULL REFERENCES work_order_operation (operation_id) ON DELETE CASCADE,
  pool_id UUID NOT NULL REFERENCES workforce_pool (id),
  setup_count INTEGER NOT NULL CHECK (setup_count >= 0),
  startup_count INTEGER NOT NULL CHECK (startup_count >= 0),
  run_count INTEGER NOT NULL CHECK (run_count >= 0),
  PRIMARY KEY (operation_id, pool_id)
);

CREATE TABLE work_order_operation_predecessor (
  operation_id UUID NOT NULL,
  predecessor_operation_id UUID NOT NULL,
  snapshot_id UUID NOT NULL,
  delay_seconds INTEGER NOT NULL CHECK (delay_seconds >= 0),
  delay_unit TEXT NOT NULL CHECK (delay_unit = 'second'),
  PRIMARY KEY (operation_id, predecessor_operation_id),
  FOREIGN KEY (operation_id, snapshot_id) REFERENCES work_order_operation (operation_id, snapshot_id),
  FOREIGN KEY (predecessor_operation_id, snapshot_id) REFERENCES work_order_operation (operation_id, snapshot_id),
  CHECK (operation_id <> predecessor_operation_id)
);

CREATE INDEX work_order_operation_predecessor_idx ON work_order_operation_predecessor (predecessor_operation_id, operation_id);
CREATE INDEX work_order_operation_predecessor_snapshot_idx ON work_order_operation_predecessor (snapshot_id, operation_id);

ALTER TABLE work_order_external_ref ADD COLUMN site_id UUID REFERENCES site (id);
UPDATE work_order_external_ref e
SET site_id = s.site_id
FROM work_order w
JOIN section s ON s.id = w.section_id
WHERE w.id = e.work_order_id;
ALTER TABLE work_order_external_ref ALTER COLUMN site_id SET NOT NULL;
DROP INDEX work_order_external_ref_active_unique;
CREATE UNIQUE INDEX work_order_external_ref_active_unique
  ON work_order_external_ref (site_id, source, number, COALESCE(sequence, ''))
  WHERE active;
CREATE INDEX work_order_external_ref_history_idx ON work_order_external_ref (work_order_id, observed_at, id);

ALTER TABLE work_order_progress ADD COLUMN operation_id UUID REFERENCES operation_identity (id);
CREATE INDEX work_order_progress_operation_idx ON work_order_progress (operation_id, at, id);

INSERT INTO operation_identity (id, kind, section_id, work_order_id, diagnostic)
SELECT
  sources.operation_id,
  'LEGACY',
  COALESCE(
    (SELECT a.section_id FROM plan_segment_active a WHERE a.operation_id = sources.operation_id LIMIT 1),
    (SELECT pv.section_id FROM plan_segment ps JOIN plan_version pv ON pv.id = ps.version_id WHERE ps.operation_id = sources.operation_id LIMIT 1),
    (SELECT l.section_id FROM manual_lock l WHERE l.operation_id = sources.operation_id LIMIT 1),
    (SELECT w.section_id FROM work_order w WHERE w.id = sources.operation_id)
  ),
  CASE WHEN EXISTS (SELECT 1 FROM work_order w WHERE w.id = sources.operation_id) THEN sources.operation_id ELSE NULL END,
  CASE
    WHEN EXISTS (SELECT 1 FROM work_order w WHERE w.id = sources.operation_id)
      THEN 'ANCIENNE_OPERATION_IDENTIQUE_A_OF_A_REGULARISER'
    ELSE 'ANCIENNE_OPERATION_SANS_CORRESPONDANCE_PROUVEE_A_REGULARISER'
  END
FROM (
  SELECT operation_id FROM plan_segment
  UNION SELECT operation_id FROM plan_segment_active
  UNION SELECT operation_id FROM plan_change
  UNION SELECT operation_id FROM manual_lock
) sources
ON CONFLICT (id) DO NOTHING;

ALTER TABLE plan_segment
  ADD CONSTRAINT plan_segment_operation_fk FOREIGN KEY (operation_id) REFERENCES operation_identity (id);
ALTER TABLE plan_segment_active
  ADD CONSTRAINT plan_segment_active_operation_fk FOREIGN KEY (operation_id) REFERENCES operation_identity (id);
ALTER TABLE plan_change
  ADD CONSTRAINT plan_change_operation_fk FOREIGN KEY (operation_id) REFERENCES operation_identity (id);
ALTER TABLE manual_lock
  ADD CONSTRAINT manual_lock_operation_fk FOREIGN KEY (operation_id) REFERENCES operation_identity (id);

CREATE INDEX plan_segment_operation_idx ON plan_segment (operation_id, version_id, start_at);
CREATE INDEX plan_segment_active_operation_idx ON plan_segment_active (operation_id, section_id, start_at);
CREATE INDEX manual_lock_operation_history_idx ON manual_lock (operation_id, created_at, id);

CREATE VIEW legacy_operation_inventory AS
SELECT
  i.id AS operation_id,
  i.work_order_id,
  i.section_id,
  i.diagnostic,
  (
    SELECT count(*) FROM (
      SELECT 1 FROM plan_segment ps WHERE ps.operation_id = i.id
      UNION ALL SELECT 1 FROM plan_segment_active psa WHERE psa.operation_id = i.id
      UNION ALL SELECT 1 FROM plan_change pc WHERE pc.operation_id = i.id
      UNION ALL SELECT 1 FROM manual_lock ml WHERE ml.operation_id = i.id
    ) references_legacy
  ) AS reference_count
FROM operation_identity i
WHERE i.kind = 'LEGACY';

CREATE FUNCTION protect_published_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'PUBLISHED' THEN
    RAISE EXCEPTION 'version publiée immuable: %', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER article_revision_published_immutable
BEFORE UPDATE OR DELETE ON article_revision
FOR EACH ROW EXECUTE FUNCTION protect_published_version();

CREATE TRIGGER routing_published_immutable
BEFORE UPDATE OR DELETE ON routing
FOR EACH ROW EXECUTE FUNCTION protect_published_version();

CREATE FUNCTION protect_published_routing_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_routing_id UUID;
  target_step_id UUID;
  current_status TEXT;
BEGIN
  IF TG_TABLE_NAME = 'routing_step' THEN
    IF TG_OP = 'DELETE' THEN target_routing_id := OLD.routing_id; ELSE target_routing_id := NEW.routing_id; END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN target_step_id := OLD.step_id; ELSE target_step_id := NEW.step_id; END IF;
    SELECT rs.routing_id INTO target_routing_id FROM routing_step rs WHERE rs.id = target_step_id;
  END IF;
  SELECT g.status INTO current_status FROM routing g WHERE g.id = target_routing_id;
  IF current_status = 'PUBLISHED' THEN
    RAISE EXCEPTION 'gamme publiée immuable: %', target_routing_id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER routing_step_published_immutable
BEFORE INSERT OR UPDATE OR DELETE ON routing_step
FOR EACH ROW EXECUTE FUNCTION protect_published_routing_child();
CREATE TRIGGER routing_step_slot_published_immutable
BEFORE INSERT OR UPDATE OR DELETE ON routing_step_slot
FOR EACH ROW EXECUTE FUNCTION protect_published_routing_child();
CREATE TRIGGER routing_step_workforce_published_immutable
BEFORE INSERT OR UPDATE OR DELETE ON routing_step_workforce
FOR EACH ROW EXECUTE FUNCTION protect_published_routing_child();
CREATE TRIGGER routing_step_predecessor_published_immutable
BEFORE INSERT OR UPDATE OR DELETE ON routing_step_predecessor
FOR EACH ROW EXECUTE FUNCTION protect_published_routing_child();

CREATE FUNCTION validate_routing_slot_site() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  slot_site_id UUID;
  routing_site_id UUID;
BEGIN
  SELECT sec.site_id INTO slot_site_id
  FROM resource_slot rs
  JOIN resource r ON r.id = rs.resource_id
  JOIN section sec ON sec.id = r.section_id
  WHERE rs.id = NEW.slot_id;
  SELECT a.site_id INTO routing_site_id
  FROM routing_step rs
  JOIN routing g ON g.id = rs.routing_id
  JOIN article_revision ar ON ar.id = g.article_revision_id
  JOIN article a ON a.id = ar.article_id
  WHERE rs.id = NEW.step_id;
  IF slot_site_id IS NULL OR routing_site_id IS NULL OR slot_site_id <> routing_site_id THEN
    RAISE EXCEPTION 'slot étranger à la gamme ou inexistant: %', NEW.slot_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER routing_step_slot_site
BEFORE INSERT OR UPDATE ON routing_step_slot
FOR EACH ROW EXECUTE FUNCTION validate_routing_slot_site();

CREATE FUNCTION validate_routing_workforce_site() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pool_site_id UUID;
  routing_site_id UUID;
BEGIN
  SELECT sec.site_id INTO pool_site_id
  FROM workforce_pool wp JOIN section sec ON sec.id = wp.section_id
  WHERE wp.id = NEW.pool_id;
  SELECT a.site_id INTO routing_site_id
  FROM routing_step rs
  JOIN routing g ON g.id = rs.routing_id
  JOIN article_revision ar ON ar.id = g.article_revision_id
  JOIN article a ON a.id = ar.article_id
  WHERE rs.id = NEW.step_id;
  IF pool_site_id IS NULL OR routing_site_id IS NULL OR pool_site_id <> routing_site_id THEN
    RAISE EXCEPTION 'groupe étranger à la gamme ou inexistant: %', NEW.pool_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER routing_step_workforce_site
BEFORE INSERT OR UPDATE ON routing_step_workforce
FOR EACH ROW EXECUTE FUNCTION validate_routing_workforce_site();

CREATE FUNCTION protect_frozen_operation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'work_order_snapshot' AND TG_OP = 'UPDATE'
    AND NOT OLD.sealed AND NEW.sealed
    AND (to_jsonb(NEW) - 'sealed') = (to_jsonb(OLD) - 'sealed') THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'work_order_operation' THEN
    RAISE EXCEPTION 'instantané d’opération immuable: %', OLD.operation_id;
  END IF;
  RAISE EXCEPTION 'instantané de libération immuable: %', OLD.id;
END;
$$;

CREATE TRIGGER work_order_snapshot_immutable
BEFORE UPDATE OR DELETE ON work_order_snapshot
FOR EACH ROW EXECUTE FUNCTION protect_frozen_operation();
CREATE TRIGGER work_order_operation_immutable
BEFORE UPDATE OR DELETE ON work_order_operation
FOR EACH ROW EXECUTE FUNCTION protect_frozen_operation();

CREATE FUNCTION validate_operation_slot_section() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  operation_section_id UUID;
  slot_section_id UUID;
BEGIN
  SELECT i.section_id INTO operation_section_id FROM operation_identity i WHERE i.id = NEW.operation_id;
  SELECT r.section_id INTO slot_section_id
  FROM resource_slot rs JOIN resource r ON r.id = rs.resource_id
  WHERE rs.id = NEW.slot_id;
  IF operation_section_id IS NULL OR slot_section_id IS NULL OR operation_section_id <> slot_section_id THEN
    RAISE EXCEPTION 'slot % hors de la section de l’opération %', NEW.slot_id, NEW.operation_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER work_order_operation_slot_section
BEFORE INSERT OR UPDATE ON work_order_operation_slot
FOR EACH ROW EXECUTE FUNCTION validate_operation_slot_section();

CREATE FUNCTION validate_operation_workforce_section() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  operation_section_id UUID;
  pool_section_id UUID;
BEGIN
  SELECT i.section_id INTO operation_section_id FROM operation_identity i WHERE i.id = NEW.operation_id;
  SELECT wp.section_id INTO pool_section_id FROM workforce_pool wp WHERE wp.id = NEW.pool_id;
  IF operation_section_id IS NULL OR pool_section_id IS NULL OR operation_section_id <> pool_section_id THEN
    RAISE EXCEPTION 'groupe % hors de la section de l’opération %', NEW.pool_id, NEW.operation_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER work_order_operation_workforce_section
BEFORE INSERT OR UPDATE ON work_order_operation_workforce
FOR EACH ROW EXECUTE FUNCTION validate_operation_workforce_section();

CREATE FUNCTION validate_routing_publication() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  revision_status TEXT;
  article_unit TEXT;
BEGIN
  IF NEW.status = 'PUBLISHED' AND OLD.status <> 'PUBLISHED' THEN
    SELECT ar.status, a.unit INTO revision_status, article_unit
    FROM article_revision ar JOIN article a ON a.id = ar.article_id
    WHERE ar.id = NEW.article_revision_id;
    IF revision_status <> 'PUBLISHED' THEN
      RAISE EXCEPTION 'la révision article doit être publiée avant la gamme %', NEW.id;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM routing_step rs WHERE rs.routing_id = NEW.id) THEN
      RAISE EXCEPTION 'gamme vide interdite: %', NEW.id;
    END IF;
    IF EXISTS (
      SELECT rs.id FROM routing_step rs
      LEFT JOIN routing_step_slot rss ON rss.step_id = rs.id
      WHERE rs.routing_id = NEW.id
      GROUP BY rs.id HAVING count(rss.slot_id) = 0
    ) THEN
      RAISE EXCEPTION 'étape sans slot dans la gamme %', NEW.id;
    END IF;
    IF EXISTS (
      SELECT 1 FROM routing_step rs WHERE rs.routing_id = NEW.id AND rs.quantity_unit <> article_unit
    ) THEN
      RAISE EXCEPTION 'unité inconnue dans la gamme %', NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER routing_publication_validation
BEFORE UPDATE OF status ON routing
FOR EACH ROW EXECUTE FUNCTION validate_routing_publication();

CREATE FUNCTION validate_routing_predecessor_acyclic() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.predecessor_step_id
      UNION
      SELECT link.predecessor_step_id
      FROM routing_step_predecessor link JOIN ancestors a ON link.step_id = a.id
    )
    SELECT 1 FROM ancestors WHERE id = NEW.step_id
  ) THEN
    RAISE EXCEPTION 'cycle de précédence refusé entre % et %', NEW.step_id, NEW.predecessor_step_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER routing_predecessor_acyclic
BEFORE INSERT OR UPDATE ON routing_step_predecessor
FOR EACH ROW EXECUTE FUNCTION validate_routing_predecessor_acyclic();

CREATE FUNCTION validate_operation_predecessor_acyclic() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    WITH RECURSIVE ancestors(id) AS (
      SELECT NEW.predecessor_operation_id
      UNION
      SELECT link.predecessor_operation_id
      FROM work_order_operation_predecessor link JOIN ancestors a ON link.operation_id = a.id
    )
    SELECT 1 FROM ancestors WHERE id = NEW.operation_id
  ) THEN
    RAISE EXCEPTION 'cycle de précédence refusé entre % et %', NEW.operation_id, NEW.predecessor_operation_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER operation_predecessor_acyclic
BEFORE INSERT OR UPDATE ON work_order_operation_predecessor
FOR EACH ROW EXECUTE FUNCTION validate_operation_predecessor_acyclic();

CREATE FUNCTION protect_standard_operation_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind = 'STANDARD' THEN
    RAISE EXCEPTION 'identité d’opération standard immuable: %', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER operation_identity_standard_immutable
BEFORE UPDATE OR DELETE ON operation_identity
FOR EACH ROW EXECUTE FUNCTION protect_standard_operation_identity();

CREATE FUNCTION protect_frozen_operation_child() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target_operation_id UUID;
  snapshot_sealed BOOLEAN;
BEGIN
  IF TG_OP = 'DELETE' THEN target_operation_id := OLD.operation_id; ELSE target_operation_id := NEW.operation_id; END IF;
  SELECT s.sealed INTO snapshot_sealed
  FROM work_order_operation o JOIN work_order_snapshot s ON s.id = o.snapshot_id
  WHERE o.operation_id = target_operation_id;
  IF snapshot_sealed THEN
    RAISE EXCEPTION 'enfant d’opération figée immuable: %', target_operation_id;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER operation_slot_frozen
BEFORE INSERT OR UPDATE OR DELETE ON work_order_operation_slot
FOR EACH ROW EXECUTE FUNCTION protect_frozen_operation_child();
CREATE TRIGGER operation_workforce_frozen
BEFORE INSERT OR UPDATE OR DELETE ON work_order_operation_workforce
FOR EACH ROW EXECUTE FUNCTION protect_frozen_operation_child();
CREATE TRIGGER operation_predecessor_frozen
BEFORE INSERT OR UPDATE OR DELETE ON work_order_operation_predecessor
FOR EACH ROW EXECUTE FUNCTION protect_frozen_operation_child();
