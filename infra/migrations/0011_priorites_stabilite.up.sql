ALTER TABLE scheduling_profile
  ADD COLUMN parent_profile_id UUID REFERENCES scheduling_profile (id),
  ADD COLUMN published_by UUID REFERENCES mespa_user (id),
  ADD COLUMN published_at TIMESTAMPTZ,
  ADD COLUMN publication_reason TEXT;

CREATE FUNCTION validate_scheduling_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.limited_until_seconds <= NEW.frozen_until_seconds THEN
    RAISE EXCEPTION 'bornes de stabilité strictement ordonnées requises';
  END IF;
  IF jsonb_typeof(NEW.priorities) <> 'array' OR jsonb_array_length(NEW.priorities) <> 6 THEN
    RAISE EXCEPTION 'six critères de priorité requis';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.priorities) criterion
    WHERE criterion->>'code' IS NULL
       OR criterion->>'rank' IS NULL
       OR jsonb_typeof(criterion->'weight') <> 'number'
       OR (criterion->>'weight')::numeric <> trunc((criterion->>'weight')::numeric)
       OR (criterion->>'weight')::numeric < 0
       OR (criterion->>'weight')::numeric > 100
       OR jsonb_typeof(criterion->'enabled') <> 'boolean'
  ) THEN
    RAISE EXCEPTION 'critère, poids entier borné ou activation invalide';
  END IF;
  IF (SELECT count(DISTINCT criterion->>'code') FROM jsonb_array_elements(NEW.priorities) criterion) <> 6
     OR (SELECT count(DISTINCT (criterion->>'rank')::integer) FROM jsonb_array_elements(NEW.priorities) criterion) <> 6
     OR (SELECT count(*) FROM jsonb_array_elements(NEW.priorities) criterion WHERE (criterion->>'rank')::integer BETWEEN 1 AND 6) <> 6 THEN
    RAISE EXCEPTION 'critères ou rangs dupliqués';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.priorities) criterion
    WHERE (criterion->>'rank')::integer = 1 AND criterion->>'code' = 'started'
      AND (criterion->>'enabled')::boolean AND (criterion->>'weight')::numeric = 0
  ) OR NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.priorities) criterion
    WHERE (criterion->>'rank')::integer = 2 AND criterion->>'code' = 'locked'
      AND (criterion->>'enabled')::boolean AND (criterion->>'weight')::numeric = 0
  ) THEN
    RAISE EXCEPTION 'les rangs 1 et 2 doivent protéger les encours et verrous';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(NEW.priorities) criterion
      WHERE (criterion->>'rank')::integer >= 3
        AND criterion->>'code' IN ('urgency', 'latenessRisk', 'dueDate', 'seniority')) <> 4 THEN
    RAISE EXCEPTION 'quatre critères métier requis aux rangs 3 à 6';
  END IF;
  IF jsonb_typeof(NEW.objective->'levels') <> 'array' OR jsonb_array_length(NEW.objective->'levels') <> 5 THEN
    RAISE EXCEPTION 'cinq niveaux d’objectif requis';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.objective->'levels') level
    WHERE level->>'name' IS NULL
       OR jsonb_typeof(level->'weight') <> 'number'
       OR (level->>'weight')::numeric <> trunc((level->>'weight')::numeric)
       OR (level->>'weight')::numeric <= 0
       OR (level->>'weight')::numeric > 1000
  ) THEN
    RAISE EXCEPTION 'poids d’objectif entier borné requis';
  END IF;
  IF (SELECT jsonb_agg(level.value->>'name' ORDER BY position)
      FROM jsonb_array_elements(NEW.objective->'levels') WITH ORDINALITY AS level(value, position)
     ) <> '["incompleteOrders", "weightedTardiness", "limitedMoves", "setupCost", "makespan"]'::jsonb THEN
    RAISE EXCEPTION 'objectifs dupliqués ou ordre lexicographique invalide';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER scheduling_profile_validate
BEFORE INSERT ON scheduling_profile
FOR EACH ROW EXECUTE FUNCTION validate_scheduling_profile();

CREATE FUNCTION protect_scheduling_profile_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'profil de ordonnancement immuable: %', OLD.id;
END;
$$;

CREATE TRIGGER scheduling_profile_immutable
BEFORE UPDATE OR DELETE ON scheduling_profile
FOR EACH ROW EXECUTE FUNCTION protect_scheduling_profile_immutable();

INSERT INTO permission (code, label) VALUES
  ('aps.profile.read', 'Lire les profils de ordonnancement'),
  ('aps.profile.publish', 'Publier une version de profil de ordonnancement')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permission (role_code, permission_code) VALUES
  ('admin', 'aps.profile.read'), ('admin', 'aps.profile.publish'),
  ('ordonnanceur', 'aps.profile.read'),
  ('superviseur', 'aps.profile.read'),
  ('lecteur', 'aps.profile.read')
ON CONFLICT DO NOTHING;
