-- 0004 : planning manuel, verrous, versionnage, reçus de commande et outbox (MES-011).
-- Projection active séparée de l'historique (docs/architecture.md) ; les chevauchements
-- sur la projection active sont interdits en base par contrainte d'exclusion (TX-01).
-- Les segments référencent des opérations dont la table arrive avec le module gammes :
-- la clé étrangère operation_id sera ajoutée à ce jalon (ADR 0024).

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Versions du planning d'une section (REQ-HIST-001) : parent, portée, source, acteur, motif.
CREATE TABLE IF NOT EXISTS plan_version (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  version INTEGER NOT NULL,
  parent_version_id UUID REFERENCES plan_version (id),
  source TEXT NOT NULL CHECK (source IN ('manual', 'aps')),
  actor_id UUID REFERENCES mespa_user (id),
  motive TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (section_id, version)
);

-- Segments historisés de chaque version (une version conserve ses segments, jamais réécrite).
CREATE TABLE IF NOT EXISTS plan_segment (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES plan_version (id) ON DELETE CASCADE,
  operation_id UUID NOT NULL,
  slot_id UUID NOT NULL REFERENCES resource_slot (id),
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  CHECK (end_at > start_at),
  UNIQUE (version_id, operation_id, slot_id, start_at)
);

-- Modifications avant / après portées par une version (REQ-HIST-001).
CREATE TABLE IF NOT EXISTS plan_change (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id UUID NOT NULL REFERENCES plan_version (id) ON DELETE CASCADE,
  operation_id UUID NOT NULL,
  before_segments JSONB NOT NULL,
  after_segments JSONB NOT NULL
);

-- Projection active du planning engagé : séparée des versions historiques.
-- Unicité de (opération, slot, début) et exclusion de tout chevauchement par slot.
CREATE TABLE IF NOT EXISTS plan_segment_active (
  section_id UUID NOT NULL REFERENCES section (id),
  version_id UUID NOT NULL REFERENCES plan_version (id),
  operation_id UUID NOT NULL,
  slot_id UUID NOT NULL REFERENCES resource_slot (id),
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  CHECK (end_at > start_at),
  PRIMARY KEY (section_id, operation_id, slot_id, start_at)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'plan_segment_active_sans_chevauchement') THEN
    ALTER TABLE plan_segment_active
      ADD CONSTRAINT plan_segment_active_sans_chevauchement
      EXCLUDE USING gist (slot_id WITH =, tstzrange(start_at, end_at, '[)') WITH &&);
  END IF;
END;
$$;

-- Verrous manuels (REQ-GANTT-004) : auteur, horodatage, motif, périmètre et version.
-- Le périmètre est l'enveloppe des segments de l'opération au moment de la pose.
CREATE TABLE IF NOT EXISTS manual_lock (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id UUID NOT NULL REFERENCES section (id),
  operation_id UUID NOT NULL,
  slot_id UUID REFERENCES resource_slot (id),
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  author_id UUID NOT NULL REFERENCES mespa_user (id),
  motive TEXT NOT NULL,
  plan_version_id UUID NOT NULL REFERENCES plan_version (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at TIMESTAMPTZ,
  removed_by UUID REFERENCES mespa_user (id),
  removal_motive TEXT,
  CHECK (end_at > start_at),
  CHECK ((removed_at IS NULL AND removal_motive IS NULL) OR (removed_at IS NOT NULL AND removal_motive IS NOT NULL))
);

-- Un seul verrou actif par opération.
CREATE UNIQUE INDEX IF NOT EXISTS manual_lock_actif_unique
  ON manual_lock (operation_id) WHERE removed_at IS NULL;

-- Reçus de commande : la clé d'idempotence est liée à l'acteur, à la commande
-- et au contenu canonique (docs/specs/api.md). Un rejeu identique restitue le résultat.
CREATE TABLE IF NOT EXISTS command_receipt (
  actor_id UUID NOT NULL REFERENCES mespa_user (id),
  key TEXT NOT NULL,
  command TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_id, key)
);

-- Outbox transactionnelle des événements SSE (REQ-SSE-001) : identifiant durable
-- ordonné par flux, type et version de contrat. Émise dans la même transaction
-- que l'écriture qu'elle annonce ; aucun événement ne valide une écriture.
CREATE TABLE IF NOT EXISTS outbox_message (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  section_id UUID NOT NULL REFERENCES section (id),
  event_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS outbox_message_section_idx ON outbox_message (section_id, id);
