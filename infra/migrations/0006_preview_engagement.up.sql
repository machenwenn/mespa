-- 0006 : prévisualisation et engagement transactionnel des simulations (MES-013).
-- Jetons de prévisualisation liés à la version du plan et à l'empreinte d'entrée ;
-- application partielle par OF entier dans une seule transaction (REQ-GANTT-005).

-- Jeton de prévisualisation : lie la sélection exacte d'OF, la version du plan
-- et le résultat de la prévisualisation. Consommé par l'application (REQ-GANTT-005.3).
CREATE TABLE IF NOT EXISTS simulation_preview (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  simulation_id UUID NOT NULL REFERENCES simulation (id),
  token TEXT NOT NULL UNIQUE,
  work_order_ids JSONB NOT NULL,
  plan_version_id UUID NOT NULL REFERENCES plan_version (id),
  plan_version_number INTEGER NOT NULL,
  input_fingerprint TEXT NOT NULL,
  summary JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  consumed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS simulation_preview_simulation_idx
  ON simulation_preview (simulation_id, created_at DESC);

-- OF appliqués par une simulation : trace exacte de la sélection confirmée (REQ-GANTT-005.6).
CREATE TABLE IF NOT EXISTS simulation_applied_order (
  simulation_id UUID NOT NULL REFERENCES simulation (id),
  work_order_id UUID NOT NULL,
  plan_version_id UUID NOT NULL REFERENCES plan_version (id),
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (simulation_id, work_order_id)
);
