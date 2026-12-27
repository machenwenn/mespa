# 0025 · Worker persistant et simulations (MES-012)

- **Date** : 2026-12-27
- **Statut** : Acté pour le premier jalon
- **Lié à** : [plan](../plan.md) MES-012, [spécification APS](../specs/aps.md) REQ-APS-001/006, [recette](../recette/README.md) JOB-01, SIM-01, ADR 0022, ADR 0023, ADR 0024

## Problème observable

MES-009 a livrée l'adaptateur du solveur ; MES-010 les référentiels et OF sur
PostgreSQL. MES-012 doit rendre le worker **persistant** : les jobs de simulation
survivent à un arrêt, un bail expiré est repris par un autre worker, une écriture
tardive est refusée (fencing), et deux brouillons simultanés détectent tout
changement de donnée pertinente (SIM-01) sans mutation des engagements.

## Options évaluées

| Critère | Bail PostgreSQL + fencing par jeton (retenu) | File externe (Redis, RabbitMQ) | Poll sans bail |
|---|---|---|---|
| Reprise sur incident | oui, bail expiré repensable | oui mais infrastructure supplémentaire | non, perte du job en cours |
| Fencing (écriture tardive refusée) | oui, jeton croissant + `FOR UPDATE` | difficile sans transaction partagée | non |
| Dépendances | aucune (pg déjà présent) | nouveau service à exploiter | aucune |
| Cohérence avec l'existant | migrations SQL réversibles (ADR 0023) | rupture d'architecture | concurrence non contrôlée |

## Décision

**Migration `0005_simulations_jobs`** : quatre tables — `simulation_input`
(photographie immuable empreintée, réutilisée par empreinte identique),
`simulation` (brouillon avec cycle `DRAFT → APPLIED | DISCARDED | STALE`),
`job` (file d'attente avec bail à expiration, jeton croissant, tentatives,
annulation) et `simulation_result` (sortie solveur, unicité par `job_id`).

**Bail et fencing** (`packages/persistence/src/simulations.ts`) :
`acquerirBailJob` prend un job `QUEUED` ou reprend un `RUNNING` dont le bail a
expiré (`FOR UPDATE SKIP LOCKED`) ; le jeton croît à chaque acquisition.
`persisterResultatJob` revérifie sous verrou (`FOR UPDATE`) que le bail
appartient toujours au titulaire avec le bon jeton avant d'écrire — toute
écriture tardive est refusée (`stale`), toute écriture sur job annulé est
refusée (`cancelled`).

**Worker** (`apps/worker/src/jobs.ts`) : `traiterProchainJob` acquiert le bail,
vérifie que le brouillon est toujours `DRAFT`, renouvelle le bail pendant le
calcul (tiers de la durée), exécute le solveur via l'adaptateur MES-009, puis
persiste sous fencing. `detecterChangementPertinent` compare l'empreinte
courante à celle figée : si elle diffère, le brouillon passe à `STALE` et son
job est annulé (SIM-01). `abandonnerSimulation` passe le brouillon à `DISCARDED`
sans aucune mutation des engagements.

## Conséquences

- CI : job `worker` (service postgres, migrations up, tests du worker avec
  `DATABASE_URL`) ; localement les tests sont ignorés sans `DATABASE_URL`.
- Le domaine reste indépendant : aucune table n'est lue depuis `packages/domain`.
- `@mespa/solver-adapter` expose désormais `main`/`types`/`exports` pour être
  consommé par le worker.

## Compatibilité

Migration réversible (`0005…down.sql`). Les modules planning (MES-011) et
engagement (MES-013) consommeront ces tables ; aucune ne modifie les tables
existantes.

## Retour arrière

Supprimer la branche, `apps/worker/src/jobs.ts`, `apps/worker/src/simulation.ts`,
`packages/persistence/src/simulations.ts` et la migration 0005
(`migrate.mjs down`).

## Preuves mesurées

- `DATABASE_URL=… pnpm --filter @mespa/worker test` : 10 tests au vert sur
  PostgreSQL 17 — JOB-01 (acquisition, renouvellement, reprise sur bail expiré
  avec jeton supérieur, refus d'écriture tardive, annulation refusant toute
  écriture, unicité du résultat sous concurrence) ; SIM-01 (détection de
  changement par empreinte, deux brouillons indépendants, abandon sans mutation,
  refus de double abandon).
- `pnpm lint`, `pnpm typecheck`, `pnpm build`, `node scripts/check.mjs`,
  `node --test scripts/recette.test.mjs` : tous au vert.

## Condition de révision

Réouvrir si le volume de jobsConcurrent dépasse ce que PostgreSQL peut absorber
sans file dédiée, ou si le renouvellement de bail pendant le calcul doit être
externalisé (heartbeats SSE, MES-014).
