# 0024 · Planning manuel, verrous, versionnage, audit et outbox (MES-011)

- **Date** : 2026-12-27
- **Statut** : Acté pour le premier jalon
- **Lié à** : [plan](../plan.md) MES-011, [architecture](../architecture.md), [planning](../specs/planning.md) REQ-GANTT-003/004/005 et REQ-HIST-001, [api](../specs/api.md) REQ-SSE-001, cas GNT-01, TX-01, HIS-01

## Problème observable

MES-010 a persisté référentiels et OF ; MES-008 a livré le vérificateur indépendant,
les zones de stabilité et la translation stricte. Il manque le module planning :
déplacer une opération engagée par translation stricte, poser et retirer des verrous,
versionner chaque engagement, auditer et émettre les événements de sortie — le tout
avec contrôles de droits, de version et d'invariants côté serveur, dans une seule
transaction, et avec la garantie qu'une seule réservation réussit sur un créneau
disputé par deux sessions.

## Options évaluées

| Critère | Projection active + contrainte EXCLUDE (retenu) | Trigger de contrôle | Isolation SERIALIZABLE seule |
|---|---|---|---|
| Garantie anti-chevauchement même hors protocole | oui, en base (gist) | oui mais logique applicative | non (prédit seulement les lectures) |
| Coût d'écriture | index gist à maintenir | trigger à relire | retries à gérer |
| Lisibilité en revue | contrainte SQL explicite | code PL/pgSQL | rien à relire |
| Historisation par version | table dédiée append-only | identique | identique |

## Décision

**Migration `0004_planning` + commandes transactionnelles dans `packages/persistence`
et fonctions pures dans `packages/domain`** :

- `plan_version` (parent, source `manual`/`aps`, acteur, motif, horodatage, unicité
  `(section_id, version)`), `plan_segment` (segments historisés par version, jamais
  réécrits) et `plan_change` (modifications avant/après par opération) :
  REQ-HIST-001.
- `plan_segment_active` : projection active séparée de l'historique, avec contrainte
  d'exclusion `EXCLUDE USING gist (slot_id WITH =, tstzrange(start_at, end_at, '[)')
  WITH &&)` (`btree_gist`) : tout chevauchement est interdit en base, même sur un
  créneau vide et même hors protocole applicatif (TX-01).
- `manual_lock` : auteur, horodatage, motif, périmètre (enveloppe des segments),
  version de pose ; un seul verrou actif par opération (index partiel) ; retrait
  motivé avec `removed_at`/`removed_by`/`removal_motive`.
- `command_receipt` : clé d'idempotence liée à l'acteur, à la commande et à
  l'empreinte du contenu canonique (SHA-256, `packages/contracts`). Rejeu identique
  restitué (re-contrôlé après acquisition des verrous), même clé avec contenu
  différent refusée (`IDEMPOTENCY_CONFLICT`).
- `outbox_message` : événements SSE émis dans la même transaction que l'écriture
  (REQ-SSE-001), identifiant durable ordonné, type et version de contrat ; lectures
  `lireEvenementsNonPublies` / `marquerEvenementsPublies` pour le futur diffuseur.
- Protocole de commande (déplacement, pose/retrait de verrou, engagement initial) :
  reçu d'idempotence → droits (`authorize` de `packages/application`, refus par
  défaut, portée section avec parenté site) → verrous `FOR UPDATE` dans un ordre
  stable (section puis dernière version) → contrôle de version (`VERSION_STALE`) →
  relecture de l'état engagé et des exceptions datées chevauchantes (jointure
  slot → ressource → affectation → exception) → commande du domaine
  (`commanderDeplacement` : translation stricte puis revalidation complète par
  `verifierPlan`) → nouvelle version, historisation, projection active, verrou
  optionnel dans la même transaction → audit → outbox → reçu. Au premier conflit,
  tout est annulé ; la trace du refus est écrite hors de la transaction annulée.
- Le gel conserve les engagements antérieurs : la revalidation écarte les violations
  `FROZEN_WINDOW` portant sur des segments inchangés (REQ-GANTT-004) ; l'affectation
  initiale explicite et confirmée est seule autorisée en zone gelée.
- Erreurs stables alignées sur le contrat : `NOT_FOUND`, `FORBIDDEN`,
  `VERSION_STALE`, `IDEMPOTENCY_CONFLICT`, `CONFLICT`, `INVALID_CONTENT` ;
  traduction des SQLSTATE `23P01` (exclusion), `40001` (sérialisation),
  `40P01` (interblocage), `23505` (unicité).

## Conséquences

- `packages/persistence` dépend désormais de `@mespa/application` (ports et
  autorisations) et `@mespa/contracts` (empreintes) ; le domaine reste pur.
- `plan_segment.operation_id` n'a pas encore de clé étrangère : la table des
  opérations arrive avec le module gammes ; la FK sera ajoutée à ce jalon.
- Tous les chemins d'écriture futurs (application de simulation MES-013, changements
  de calendrier et de personnel) doivent prendre les mêmes verrous de section ;
  la validation d'une maintenance contre le plan engagé reste à la charge du module
  calendriers (risque résidu documenté).
- Un verrou référence la version courante sans créer de nouvelle version ; seul un
  déplacement (ou une application future) incrémente la version.
- CI : le job `persistence` couvre désormais GNT-01, TX-01 et HIS-01 en plus de
  OF-01, PRO-01 et CAL-01.

## Compatibilité

Migration réversible (`0004…down.sql`, vérifiée up/down/up). Aucune table existante
modifiée ; l'extension `btree_gist` est conservée au retour arrière (partagée).
L'action d'audit `plan.committed` s'ajoute à la liste existante sans la modifier.

## Retour arrière

`node scripts/migrate.mjs down` (supprime les tables du module planning), puis
supprimer la branche et les fichiers `packages/domain/src/planning.ts`,
`packages/persistence/src/planning.ts` et leurs tests.

## Preuves mesurées

- `pnpm --filter @mespa/domain test` : 49 tests au vert dont 13 nouveaux
  (GNT-01 commande, gel, verrous, effets agrégés, précédence, HIS-01 pure).
- `DATABASE_URL=… pnpm --filter @mespa/persistence test` : 12 tests au vert sur
  PostgreSQL 17 — GNT-01 (déplacement versionné, rejeu idempotent, conflit de clé,
  version périmée, refus intégral sur collision avec trace d'audit, droits refusés,
  outbox published), verrous (pose, périmètre, retrait audité, verrou dans la même
  transaction qu'un déplacement), TX-01 (deux sessions sur créneau vide : une seule
  réservation ; exclusion gist hors protocole ; deux slots un opérateur ;
  maintenance concurrente relue en transaction), HIS-01 (chaîne de versions relue
  avec avant/après, restauration proposée puis refusée sur maintenance apparue).
- `node scripts/migrate.mjs up/down/up` : migration 0004 réversible.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`,
  `node scripts/check.mjs`, `node --test scripts/recette.test.mjs`,
  `node --test scripts/sec-01.test.mjs` (avec 0004 appliquée) : tous au vert.

## Condition de révision

Revoir le protocole si les écritures concurrentes multi-sections sur des groupes
partagés exigent un ordre de verrouillage global ; ajouter la clé étrangère
`operation_id` avec le module gammes ; brancher le diffuseur SSE sur l'outbox (MES-014).
