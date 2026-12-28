DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_role ur JOIN scope s ON s.id = ur.scope_id WHERE s.kind = 'global') THEN
    RAISE EXCEPTION 'retour 0013 refusé : des affectations globales existent';
  END IF;
  IF EXISTS (SELECT 1 FROM resource_slot GROUP BY resource_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'retour 0013 refusé : plusieurs slots empêchent l’ancienne contrainte unique';
  END IF;
  IF EXISTS (
    SELECT 1 FROM routing_step_group rsg
    JOIN routing_step rs ON rs.id = rsg.step_id
    JOIN routing g ON g.id = rs.routing_id
    WHERE g.status = 'DRAFT'
  ) THEN
    RAISE EXCEPTION 'retour 0013 refusé : des brouillons utilisent des groupes d’alternatives';
  END IF;
  IF EXISTS (SELECT 1 FROM work_order_progress WHERE remaining_origin IS NOT NULL OR computed_remaining_seconds IS NOT NULL) THEN
    RAISE EXCEPTION 'retour 0013 refusé : des avancements utilisent les nouvelles preuves de reste';
  END IF;
END;
$$;

INSERT INTO role_permission (role_code, permission_code) VALUES
  ('admin', 'planning.move'), ('admin', 'planning.lock'), ('admin', 'planning.restore'),
  ('admin', 'aps.apply'), ('admin', 'aps.discard')
ON CONFLICT DO NOTHING;

DELETE FROM role_permission WHERE permission_code IN (
  'admin.organization.read', 'admin.organization.write',
  'admin.calendar.read', 'admin.calendar.write',
  'admin.workforce.read', 'admin.workforce.write',
  'admin.routing.read', 'admin.routing.write',
  'work-order.read', 'work-order.progress'
);
DELETE FROM permission WHERE code IN (
  'admin.organization.read', 'admin.organization.write',
  'admin.calendar.read', 'admin.calendar.write',
  'admin.workforce.read', 'admin.workforce.write',
  'admin.routing.read', 'admin.routing.write',
  'work-order.read', 'work-order.progress'
);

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

DROP TABLE routing_step_group;
DROP FUNCTION validate_routing_group_site();
ALTER TABLE routing_step ALTER COLUMN setup_seconds SET DEFAULT 0;
ALTER TABLE routing_step ALTER COLUMN startup_seconds SET DEFAULT 0;
ALTER TABLE work_order_progress DROP COLUMN computed_remaining_seconds, DROP COLUMN remaining_origin;
ALTER TABLE work_order_operation_state DROP COLUMN lock_version;
ALTER TABLE work_order DROP COLUMN updated_at, DROP COLUMN lock_version;
ALTER TABLE routing DROP COLUMN updated_at, DROP COLUMN lock_version;
ALTER TABLE article_revision DROP COLUMN lock_version;
ALTER TABLE workforce_pool DROP COLUMN disabled_at, DROP COLUMN lock_version;
ALTER TABLE calendar_assignment DROP CONSTRAINT calendar_assignment_pool_sans_chevauchement;
ALTER TABLE calendar_assignment DROP CONSTRAINT calendar_assignment_resource_sans_chevauchement;
ALTER TABLE calendar_assignment DROP COLUMN lock_version;
ALTER TABLE calendar DROP COLUMN disabled_at, DROP COLUMN lock_version;
DROP TABLE resource_group_slot;
DROP TABLE resource_group;
DROP FUNCTION validate_resource_group_slot_section();
ALTER TABLE resource_slot DROP CONSTRAINT resource_slot_resource_id_label_key;
ALTER TABLE resource_slot DROP COLUMN disabled_at, DROP COLUMN lock_version;
ALTER TABLE resource_slot ADD CONSTRAINT resource_slot_resource_id_key UNIQUE (resource_id);
ALTER TABLE resource DROP CONSTRAINT resource_validite;
ALTER TABLE resource DROP COLUMN updated_at, DROP COLUMN valid_to, DROP COLUMN valid_from, DROP COLUMN disabled_at, DROP COLUMN lock_version;
ALTER TABLE section DROP COLUMN updated_at, DROP COLUMN disabled_at, DROP COLUMN lock_version;
ALTER TABLE site DROP COLUMN created_at, DROP COLUMN disabled_at, DROP COLUMN lock_version;
DROP TABLE auth_session;
ALTER TABLE mespa_user DROP COLUMN lock_version;
DELETE FROM scope WHERE kind = 'global';
ALTER TABLE scope DROP CONSTRAINT scope_kind_check;
ALTER TABLE scope ADD CONSTRAINT scope_kind_check CHECK (kind IN ('site', 'section', 'resource'));
