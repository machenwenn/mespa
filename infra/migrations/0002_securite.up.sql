-- 0002 : identité locale, autorisations par portée, registre minimal et audit en ajout seul (MES-005).
-- Le journal est protégé en base : aucune modification ni suppression, même pour un superutilisateur
-- applicatif ; la restauration relève de la procédure d'exploitation (docs/exploitation.md).

CREATE TABLE IF NOT EXISTS mespa_user (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  mfa_secret TEXT,
  mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  disabled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS role (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS permission (
  code TEXT PRIMARY KEY,
  label TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permission (
  role_code TEXT NOT NULL REFERENCES role (code),
  permission_code TEXT NOT NULL REFERENCES permission (code),
  PRIMARY KEY (role_code, permission_code)
);

-- Portée d'une affectation de rôle : site, section ou ressource (ADR 0010, refus par défaut).
CREATE TABLE IF NOT EXISTS scope (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('site', 'section', 'resource')),
  ref_id UUID NOT NULL,
  UNIQUE (kind, ref_id)
);

CREATE TABLE IF NOT EXISTS user_role (
  user_id UUID NOT NULL REFERENCES mespa_user (id),
  role_code TEXT NOT NULL REFERENCES role (code),
  scope_id UUID NOT NULL REFERENCES scope (id),
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  granted_by UUID REFERENCES mespa_user (id),
  PRIMARY KEY (user_id, role_code, scope_id)
);

CREATE TABLE IF NOT EXISTS audit_event (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id UUID REFERENCES mespa_user (id),
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id UUID,
  scope TEXT NOT NULL,
  correlation_id UUID NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('ok', 'refused', 'error')),
  motive TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS audit_event_occurred_at_idx ON audit_event (occurred_at);
CREATE INDEX IF NOT EXISTS audit_event_entity_idx ON audit_event (entity, entity_id);

-- Journal en ajout seul : toute modification ou suppression est refusée en base.
CREATE OR REPLACE FUNCTION audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_event est un journal en ajout seul : % interdit', TG_OP
    USING ERRCODE = 'raise_exception';
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_event_ajout_seul ON audit_event;
CREATE TRIGGER audit_event_ajout_seul
  BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_append_only();

REVOKE UPDATE, DELETE ON audit_event FROM PUBLIC;

-- Registre minimal des modules : nom stable, version, contrat et permissions (docs/architecture.md).
CREATE TABLE IF NOT EXISTS module_registry (
  name TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  contract_version INTEGER NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  permissions TEXT[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Rôles et permissions du premier jalon, dérivés des droits minimaux de docs/specs/api.md.
INSERT INTO role (code, label) VALUES
  ('admin', 'Administrateur'),
  ('ordonnanceur', 'Ordonnanceur'),
  ('superviseur', 'Superviseur'),
  ('lecteur', 'Lecteur')
ON CONFLICT (code) DO NOTHING;

INSERT INTO permission (code, label) VALUES
  ('work-order.create', 'Créer un OF'),
  ('work-order.release', 'Libérer un OF'),
  ('planning.read', 'Lire le planning'),
  ('planning.move', 'Déplacer une opération'),
  ('planning.lock', 'Poser ou retirer un verrou'),
  ('planning.history', 'Lire l’historique'),
  ('planning.restore', 'Proposer une restauration'),
  ('aps.simulate', 'Lancer une simulation'),
  ('aps.read', 'Lire une simulation'),
  ('aps.apply', 'Appliquer une simulation'),
  ('aps.discard', 'Abandonner une simulation'),
  ('admin.users', 'Administrer les comptes'),
  ('admin.audit.read', 'Lire le journal d’audit')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permission (role_code, permission_code) VALUES
  ('admin', 'work-order.create'), ('admin', 'work-order.release'),
  ('admin', 'planning.read'), ('admin', 'planning.move'), ('admin', 'planning.lock'),
  ('admin', 'planning.history'), ('admin', 'planning.restore'),
  ('admin', 'aps.simulate'), ('admin', 'aps.read'), ('admin', 'aps.apply'), ('admin', 'aps.discard'),
  ('admin', 'admin.users'), ('admin', 'admin.audit.read'),
  ('ordonnanceur', 'work-order.create'), ('ordonnanceur', 'work-order.release'),
  ('ordonnanceur', 'planning.read'), ('ordonnanceur', 'planning.move'), ('ordonnanceur', 'planning.lock'),
  ('ordonnanceur', 'planning.history'), ('ordonnanceur', 'planning.restore'),
  ('ordonnanceur', 'aps.simulate'), ('ordonnanceur', 'aps.read'), ('ordonnanceur', 'aps.apply'), ('ordonnanceur', 'aps.discard'),
  ('superviseur', 'planning.read'), ('superviseur', 'planning.history'),
  ('lecteur', 'planning.read')
ON CONFLICT DO NOTHING;
