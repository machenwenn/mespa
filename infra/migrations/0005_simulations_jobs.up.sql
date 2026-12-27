-- 0005 : simulations (brouillons, cycle de vie) et jobs persistants du worker (MES-012).
-- Bail (lease) avec expiration pour reprise sur incident ; fencing par jeton de bail.
-- L'emplointe de l'entrée fige la photographie ; tout changement la rend STALE (SIM-01).

-- Photographie d'entrée immuable et empreintée (REQ-APS-001).
CREATE TABLE IF NOT EXISTS simulation_input (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Simulation : brouillon rattaché à une section et à un auteur, cycle DRAFT → APPLIED | DISCARDED | STALE.
CREATE TABLE IF NOT EXISTS simulation (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  author_id UUID,
  input_id UUID NOT NULL REFERENCES simulation_input (id),
  cycle TEXT NOT NULL DEFAULT 'DRAFT'
    CHECK (cycle IN ('DRAFT', 'APPLIED', 'DISCARDED', 'STALE')),
  parent_simulation_id UUID REFERENCES simulation (id),
  label TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS simulation_section_idx ON simulation (section_id, created_at DESC);

-- Job persistant : file d'attente, bail avec expiration, tentatives, annulation.
CREATE TABLE IF NOT EXISTS job (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  simulation_id UUID NOT NULL REFERENCES simulation (id),
  kind TEXT NOT NULL DEFAULT 'simulate' CHECK (kind IN ('simulate')),
  state TEXT NOT NULL DEFAULT 'QUEUED'
    CHECK (state IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  -- Bail : le worker titulaire doit renouveler avant expiration ; le jeton croît à chaque reprise.
  lease_token BIGINT,
  lease_worker_id TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS job_queue_idx ON job (state, created_at) WHERE state IN ('QUEUED', 'RUNNING');

-- Résultat de simulation : sortie du solveur revérifiée par le domaine, une seule par job.
CREATE TABLE IF NOT EXISTS simulation_result (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL UNIQUE REFERENCES job (id),
  simulation_id UUID NOT NULL REFERENCES simulation (id),
  solver_status TEXT NOT NULL
    CHECK (solver_status IN ('OPTIMAL', 'FEASIBLE', 'INFEASIBLE', 'UNKNOWN')),
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
