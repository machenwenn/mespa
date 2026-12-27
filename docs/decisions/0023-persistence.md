# 0023 · Référentiels et OF sur PostgreSQL (MES-010)

- **Date** : 2026-12-27
- **Statut** : Acté pour le premier jalon
- **Lié à** : [plan](../plan.md) MES-010, [architecture](../architecture.md), [metier](../specs/metier.md) REQ-OF/PRO/CAL, cas OF-01, PRO-01, CAL-01

## Problème observable

MES-006 a défini le domaine pur ; MES-005 la sécurité. Il faut maintenant persister les
référentiels (site, sections, ressources/slots, effectifs, calendriers) et les OF (création,
référence externe, libération figée, avancement, clôture) sur PostgreSQL réel, avec les
contraintes d'unicité et de transactionalomi exigées par la spécification.

## Options évaluées

| Critère | SQL direct via `pg` + migrations (retenu) | ORM (Drizzle) |
|---|---|---|
| Contrôle des contraintes (index partiels, EXCLUDE) | total, relu en revue | génération à vérifier |
| Coût d'adoption | nul, pg déjà présent | dépendance et génération de schémas |
| Lisibilité des migrations réversibles | SQL explicite up/down | fichiers générés |

## Décision

**`packages/persistence` avec `pg` et migrations SQL explicites** (`0003_referentiels_of`)
: site/section/ressource/slot (un slot par ressource), pools d'effectifs avec plages,
calendriers avec exceptions en `timestamptz`, OF avec états contrôlés par le domaine,
références externes avec index partiel unique sur les références actives
`(source, number, coalesce(sequence,'')) WHERE active`, instantané de libération figé,
avancement avec motif. La libération et la clôture sont des transactions courtes
(`FOR UPDATE` + transition vérifiée par le domaine). La réutilisation d'un numéro après
clôture désactive l'ancienne référence (deux historiques conservés).

## Conséquences

- CI : job `persistence` (service postgres, migrations up, tests du paquet avec
  `DATABASE_URL`) ; localement les tests sont ignorés sans `DATABASE_URL`.
- Le domaine reste indépendant : aucune table n'est lue depuis `packages/domain`.

## Compatibilité

Migration réversible (`0003…down.sql`). Les modules planning (MES-011) écriront seuls
les engagements.

## Retour arrière

Supprimer la branche, `packages/persistence` et la migration 0003 (`migrate.mjs down`).

## Preuves mesurées

- `DATABASE_URL=… pnpm --filter @mespa/persistence test` : 3 tests au vert sur
  PostgreSQL 17 — OF-01 (libération figée, transition illégale refusée, doublon actif
  refusé, réutilisation après clôture, 3 historiques), PRO-01 (reste 3 600 s à 8 h
  persisté avec motif), CAL-01 (exceptions en timestamptz relues en UTC, capacité
  8 h calculée via le domaine, effectifs 2 puis 3 par plage).

## Condition de révision

Revenir à un ORM si le volume de SQL relationnel devient prédominant ; ajouter
`btree_gist` et la contrainte d'exclusion des chevauchements avec MES-011 (planning).
