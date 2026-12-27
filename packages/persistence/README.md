# @mespa/persistence — adaptateurs PostgreSQL (MES-010)

Propriétaire explicite des tables de référentiels et d'OF. SQL via `pg`, migrations
réversibles dans `infra/migrations`, transactions courtes. Le domaine ne lit jamais ces
tables directement.

## Contenu

| Module | Tables |
|---|---|
| `src/db.ts` | pool, `enTransaction` (BEGIN/COMMIT/ROLLBACK) |
| `src/referentiels.ts` | site, section, resource, resource_slot, workforce_pool, staffing_window, calendar, calendar_exception |
| `src/of.ts` | work_order, work_order_external_ref (index partiel unique actives), work_order_snapshot, work_order_progress |

## Preuves (sur PostgreSQL réel, `DATABASE_URL` requis)

- OF-01 : libération figée, transition illégale refusée, doublon de référence active
  refusé, réutilisation du numéro après clôture (historiques distincts).
- PRO-01 : avancement persisté avec motif, reste à 8 h = 3 600 s.
- CAL-01 : exceptions en `timestamptz` relues en UTC, capacité calculée via le domaine,
  effectifs par plage.

CI : job `persistence` (service postgres + `node scripts/migrate.mjs up`).
Voir [ADR 0023](../../docs/decisions/0023-persistence.md).
