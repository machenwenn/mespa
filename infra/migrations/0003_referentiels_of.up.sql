-- 0003 : référentiels (site, sections, ressources, effectifs, calendriers) et OF avec libération et avancement (MES-010).
-- Stockage timestamptz, échanges ISO 8601 avec décalage. Un slot appartient à une seule ressource.

CREATE TABLE IF NOT EXISTS site (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  timezone TEXT NOT NULL DEFAULT 'Europe/Paris'
);

CREATE TABLE IF NOT EXISTS section (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES site (id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  UNIQUE (site_id, code)
);

CREATE TABLE IF NOT EXISTS resource (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  code TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'machine' CHECK (kind IN ('machine', 'poste')),
  UNIQUE (section_id, code)
);

-- Un slot appartient à une seule ressource ; un groupe d'alternatives n'ajoute aucune capacité.
CREATE TABLE IF NOT EXISTS resource_slot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL UNIQUE REFERENCES resource (id) ON DELETE CASCADE,
  label TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workforce_pool (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  code TEXT NOT NULL,
  UNIQUE (section_id, code)
);

-- Effectif entier disponible par plage (ADR 0017).
CREATE TABLE IF NOT EXISTS staffing_window (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pool_id UUID NOT NULL REFERENCES workforce_pool (id) ON DELETE CASCADE,
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  headcount INTEGER NOT NULL CHECK (headcount >= 0),
  CHECK (end_at > start_at)
);

CREATE TABLE IF NOT EXISTS calendar (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id UUID NOT NULL REFERENCES site (id),
  label TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_cycle (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id UUID NOT NULL REFERENCES calendar (id) ON DELETE CASCADE,
  label TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_shift (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id UUID NOT NULL REFERENCES calendar_cycle (id) ON DELETE CASCADE,
  days_of_week INTEGER[] NOT NULL,
  start_local TEXT NOT NULL,
  end_local TEXT NOT NULL
);

-- Les exceptions datées priment sur le cycle ; union des fermetures/maintenances.
CREATE TABLE IF NOT EXISTS calendar_exception (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id UUID NOT NULL REFERENCES calendar (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('closure', 'maintenance')),
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  label TEXT NOT NULL,
  CHECK (end_at > start_at)
);

CREATE TABLE IF NOT EXISTS calendar_assignment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id UUID NOT NULL REFERENCES calendar (id) ON DELETE CASCADE,
  resource_id UUID REFERENCES resource (id),
  pool_id UUID REFERENCES workforce_pool (id),
  cycle_id UUID NOT NULL REFERENCES calendar_cycle (id),
  from_at TIMESTAMPTZ NOT NULL,
  to_at TIMESTAMPTZ NOT NULL,
  CHECK (to_at > from_at)
);

-- Ordres de fabrication : états du parcours manuel (REQ-OF-002).
CREATE TABLE IF NOT EXISTS work_order (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  state TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (state IN ('DRAFT', 'RELEASED', 'IN_PROGRESS', 'COMPLETED', 'CLOSED', 'ARCHIVED', 'IMPORTED')),
  quantity NUMERIC NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL,
  due_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);

-- Référence externe : unicité des références actives par (source, numéro, séquence) et par site.
CREATE TABLE IF NOT EXISTS work_order_external_ref (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id UUID NOT NULL REFERENCES work_order (id),
  source TEXT NOT NULL,
  number TEXT NOT NULL,
  sequence TEXT,
  observed_at TIMESTAMPTZ NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE UNIQUE INDEX IF NOT EXISTS work_order_external_ref_active_unique
  ON work_order_external_ref (source, number, COALESCE(sequence, ''))
  WHERE active;

-- Instantané de libération : la gamme figée ne réécrit jamais (REQ-OF-003).
CREATE TABLE IF NOT EXISTS work_order_snapshot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id UUID NOT NULL REFERENCES work_order (id),
  gamme_revision TEXT NOT NULL,
  gamme_version INTEGER NOT NULL,
  quantity NUMERIC NOT NULL,
  unit TEXT NOT NULL,
  version_calcul TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Avancement saisi (REQ-PROG-001) : reste à faire prioritaire, motif obligatoire.
CREATE TABLE IF NOT EXISTS work_order_progress (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  work_order_id UUID NOT NULL REFERENCES work_order (id),
  quantity_conforme NUMERIC NOT NULL,
  reste_a_faire INTEGER,
  at TIMESTAMPTZ NOT NULL,
  motive TEXT NOT NULL
);
