# @mespa/persistence — adaptateurs PostgreSQL (MES-010, MES-018 et MES-020)

Propriétaire explicite des tables de référentiels et d'OF. SQL via `pg`, migrations
réversibles dans `infra/migrations`, transactions courtes. Le domaine ne lit jamais ces
tables directement.

## Contenu

| Module | Tables |
|---|---|
| `src/db.ts` | pool, `enTransaction` (BEGIN/COMMIT/ROLLBACK) |
| `src/referentiels.ts` | site, section, resource, resource_slot, workforce_pool, staffing_window, calendar, calendar_exception |
| `src/gammes.ts` | article, article_revision, routing, routing_step, alternatives, besoins et précédences publiés |
| `src/of.ts` | work_order, références actives uniques par site, instantané scellé, operation_identity, opérations figées, état vivant et avancement |
| `src/simulations.ts` | photographies immuables, simulations, jobs, baux, fencing et résultats persistés |
| `src/photographie.ts` | construction SNP-02 v2, empreintes, soumission atomique et relecture dans le client de la transaction |
| `src/engagement.ts` | preview depuis le résultat vérifié, recomposition et revalidation avant engagement |

## Preuves (sur PostgreSQL réel, `DATABASE_URL` requis)

- OF-01 : libération figée, transition illégale refusée, doublon de référence active
  refusé, réutilisation du numéro après clôture (historiques distincts).
- PRO-01 : avancement persisté avec motif, reste à 8 h = 3 600 s.
- CAL-01 : exceptions en `timestamptz` relues en UTC, capacité calculée via le domaine,
  effectifs par plage.

- GAM-02 : publication immuable, libération idempotente et atomique, 4 UUID et 39 600 s,
  précédences multiples, révision suivante, références par site et historique hérité diagnostiqué.

- SNP-02 : photographie construite depuis GAM-02, 4 opérations et 39 600 s, engagements externes utiles, lecture REPEATABLE READ avant/après maintenance, rejeu exact, rollback sans orphelin, variantes sans mutation maître et migration 0008 vierge avec retour arrière.

CI : job `persistence` (service postgres + `node scripts/migrate.mjs up`).
Voir [ADR 0023](../../docs/decisions/0023-persistence.md), [ADR 0033](../../docs/decisions/0033-gammes-operations.md), [ADR 0034](../../docs/decisions/0034-photographie-aps.md), la [preuve GAM-02](../../docs/recette/MES-018-preuve.md) et la [preuve SNP-02](../../docs/recette/MES-020-preuve.md).

La création applicative passe uniquement par `soumettreSimulationServeur`. La transaction REPEATABLE READ est répétée au plus trois fois sur erreur de sérialisation et le solveur reste hors transaction. La preview et l'application relisent l'état pertinent avec le même `PoolClient`. Les effets temporels des variantes dans le CP-SAT simplifié restent une limite explicitée dans l'ADR 0034 ; ils ne sont pas déclarés prouvés ici.
