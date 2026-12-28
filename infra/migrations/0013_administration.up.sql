ALTER TABLE scope DROP CONSTRAINT scope_kind_check;
ALTER TABLE scope ADD CONSTRAINT scope_kind_check CHECK (kind IN ('global', 'site', 'section', 'resource'));
INSERT INTO scope (kind, ref_id) VALUES ('global', '00000000-0000-0000-0000-000000000000')
ON CONFLICT (kind, ref_id) DO NOTHING;

ALTER TABLE mespa_user ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);

CREATE TABLE auth_session (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES mespa_user (id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('session', 'mfa-pending')),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX auth_session_user_idx ON auth_session (user_id, created_at DESC);
CREATE INDEX auth_session_expiration_idx ON auth_session (expires_at) WHERE revoked_at IS NULL;

ALTER TABLE site ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE site ADD COLUMN disabled_at TIMESTAMPTZ;
ALTER TABLE site ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE section ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE section ADD COLUMN disabled_at TIMESTAMPTZ;
ALTER TABLE section ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE resource ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE resource ADD COLUMN disabled_at TIMESTAMPTZ;
ALTER TABLE resource ADD COLUMN valid_from TIMESTAMPTZ;
ALTER TABLE resource ADD COLUMN valid_to TIMESTAMPTZ;
ALTER TABLE resource ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE resource ADD CONSTRAINT resource_validite CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to > valid_from);

ALTER TABLE resource_slot DROP CONSTRAINT resource_slot_resource_id_key;
ALTER TABLE resource_slot ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE resource_slot ADD COLUMN disabled_at TIMESTAMPTZ;
ALTER TABLE resource_slot ADD CONSTRAINT resource_slot_resource_id_label_key UNIQUE (resource_id, label);

CREATE TABLE resource_group (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  code TEXT NOT NULL,
  lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0),
  disabled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (section_id, code)
);

CREATE TABLE resource_group_slot (
  group_id UUID NOT NULL REFERENCES resource_group (id) ON DELETE CASCADE,
  slot_id UUID NOT NULL REFERENCES resource_slot (id),
  PRIMARY KEY (group_id, slot_id)
);

CREATE INDEX resource_group_slot_slot_idx ON resource_group_slot (slot_id, group_id);

CREATE TABLE routing_step_group (
  step_id UUID NOT NULL REFERENCES routing_step (id) ON DELETE CASCADE,
  group_id UUID NOT NULL REFERENCES resource_group (id),
  PRIMARY KEY (step_id, group_id)
);

CREATE INDEX routing_step_group_group_idx ON routing_step_group (group_id, step_id);

CREATE FUNCTION validate_resource_group_slot_section() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  group_section_id UUID;
  slot_section_id UUID;
BEGIN
  SELECT section_id INTO group_section_id FROM resource_group WHERE id = NEW.group_id;
  SELECT r.section_id INTO slot_section_id
  FROM resource_slot sl JOIN resource r ON r.id = sl.resource_id WHERE sl.id = NEW.slot_id;
  IF group_section_id IS NULL OR slot_section_id IS NULL OR group_section_id <> slot_section_id THEN
    RAISE EXCEPTION 'slot étranger au groupe ou inexistant: %', NEW.slot_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER resource_group_slot_section
BEFORE INSERT OR UPDATE ON resource_group_slot
FOR EACH ROW EXECUTE FUNCTION validate_resource_group_slot_section();

CREATE FUNCTION validate_routing_group_site() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  group_site_id UUID;
  routing_site_id UUID;
BEGIN
  SELECT sec.site_id INTO group_site_id
  FROM resource_group rg JOIN section sec ON sec.id = rg.section_id WHERE rg.id = NEW.group_id;
  SELECT a.site_id INTO routing_site_id
  FROM routing_step rs
  JOIN routing g ON g.id = rs.routing_id
  JOIN article_revision ar ON ar.id = g.article_revision_id
  JOIN article a ON a.id = ar.article_id
  WHERE rs.id = NEW.step_id;
  IF group_site_id IS NULL OR routing_site_id IS NULL OR group_site_id <> routing_site_id THEN
    RAISE EXCEPTION 'groupe étranger à la gamme ou inexistant: %', NEW.group_id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER routing_step_group_site
BEFORE INSERT OR UPDATE ON routing_step_group
FOR EACH ROW EXECUTE FUNCTION validate_routing_group_site();
CREATE TRIGGER routing_step_group_published_immutable
BEFORE INSERT OR UPDATE OR DELETE ON routing_step_group
FOR EACH ROW EXECUTE FUNCTION protect_published_routing_child();

ALTER TABLE routing_step ALTER COLUMN setup_seconds DROP DEFAULT;
ALTER TABLE routing_step ALTER COLUMN startup_seconds DROP DEFAULT;

CREATE OR REPLACE FUNCTION validate_routing_publication() RETURNS trigger LANGUAGE plpgsql AS $$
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
      WHERE rs.routing_id = NEW.id
        AND NOT EXISTS (SELECT 1 FROM routing_step_slot rss WHERE rss.step_id = rs.id)
        AND NOT EXISTS (
          SELECT 1 FROM routing_step_group rsg
          JOIN resource_group_slot rgs ON rgs.group_id = rsg.group_id
          WHERE rsg.step_id = rs.id
        )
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

ALTER TABLE calendar ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE calendar ADD COLUMN disabled_at TIMESTAMPTZ;
ALTER TABLE calendar_assignment ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE calendar_assignment ADD CONSTRAINT calendar_assignment_resource_sans_chevauchement
  EXCLUDE USING gist (resource_id WITH =, tstzrange(from_at, to_at, '[)') WITH &&)
  WHERE (resource_id IS NOT NULL);
ALTER TABLE calendar_assignment ADD CONSTRAINT calendar_assignment_pool_sans_chevauchement
  EXCLUDE USING gist (pool_id WITH =, tstzrange(from_at, to_at, '[)') WITH &&)
  WHERE (pool_id IS NOT NULL);
ALTER TABLE workforce_pool ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE workforce_pool ADD COLUMN disabled_at TIMESTAMPTZ;

ALTER TABLE article_revision ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE routing ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE routing ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE work_order ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE work_order ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE work_order_operation_state ADD COLUMN lock_version INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0);
ALTER TABLE work_order_progress ADD COLUMN remaining_origin TEXT;
ALTER TABLE work_order_progress ADD COLUMN computed_remaining_seconds INTEGER CHECK (computed_remaining_seconds IS NULL OR computed_remaining_seconds >= 0);

INSERT INTO permission (code, label) VALUES
  ('admin.organization.read', 'Lire l’organisation et les ressources'),
  ('admin.organization.write', 'Configurer l’organisation et les ressources'),
  ('admin.calendar.read', 'Lire les horaires et les équipes'),
  ('admin.calendar.write', 'Configurer les horaires et les exceptions'),
  ('admin.workforce.read', 'Lire les effectifs'),
  ('admin.workforce.write', 'Configurer les effectifs'),
  ('admin.routing.read', 'Lire les articles et les gammes'),
  ('admin.routing.write', 'Saisir et publier les articles et les gammes'),
  ('work-order.read', 'Lire les OF et leur charge'),
  ('work-order.progress', 'Saisir et corriger l’avancement')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permission (role_code, permission_code) VALUES
  ('admin', 'admin.organization.read'), ('admin', 'admin.organization.write'),
  ('admin', 'admin.calendar.read'), ('admin', 'admin.calendar.write'),
  ('admin', 'admin.workforce.read'), ('admin', 'admin.workforce.write'),
  ('admin', 'admin.routing.read'), ('admin', 'admin.routing.write'),
  ('admin', 'work-order.read'), ('admin', 'work-order.progress'),
  ('ordonnanceur', 'admin.organization.read'), ('ordonnanceur', 'admin.calendar.read'),
  ('ordonnanceur', 'admin.workforce.read'), ('ordonnanceur', 'admin.routing.read'),
  ('ordonnanceur', 'work-order.read'),
  ('superviseur', 'admin.organization.read'), ('superviseur', 'admin.calendar.read'),
  ('superviseur', 'admin.workforce.read'), ('superviseur', 'admin.routing.read'),
  ('superviseur', 'work-order.read'), ('superviseur', 'work-order.progress'),
  ('lecteur', 'admin.organization.read'), ('lecteur', 'admin.calendar.read'),
  ('lecteur', 'admin.workforce.read'), ('lecteur', 'admin.routing.read'),
  ('lecteur', 'work-order.read')
ON CONFLICT DO NOTHING;

DELETE FROM role_permission
WHERE role_code = 'admin'
  AND permission_code IN ('planning.move', 'planning.lock', 'planning.restore', 'aps.apply', 'aps.discard');
