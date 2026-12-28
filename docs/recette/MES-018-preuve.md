# Preuve MES-018 · GAM-02

**Statut demandé** · en revue. Les preuves ci-dessous sont locales et sur données fictives ; elles ne valent ni validation métier signée, ni autorisation d'exploitation.

## Identification et environnement

- **Mission / cas** : MES-018 / GAM-02 — opérations réelles et gammes figées.
- **Commit de départ** : `5d7e0f90f05c37503d1f009de4d716707b3031cc`.
- **Branche** : `vibe/MES-018-gammes-67f0b4`.
- **Commit testé** : tête de la PR, hash consigné dans sa description.
- **Exécution** : 2026-12-27, Node.js 22.24.0 (≥ 22 accepté), pnpm 12.23.0, PostgreSQL 17.12, Python 3.12.14, OR-Tools 9.15.6755 et PuLP 3.3.0.
- **Jeu** : MICRO, origine `2027-01-11T07:00:00Z` (`08:00` à Europe/Paris), UUID jetables. Pas de générateur aléatoire métier ni de graine applicable.
- **Isolation** : cluster PostgreSQL jetable limité à `127.0.0.1:55432`, bases de mise à niveau supprimées après contrôle. Aucun déploiement.

## Reproduction avant correction

Commande exécutée sur le code de départ, après installation verrouillée, build des paquets et migrations `0001` à `0006` :

```sh
DATABASE_URL=postgres://mespa:mespa@127.0.0.1:55432/mespa \
  pnpm --filter @mespa/web exec vitest run test/gammes.test.ts
```

Résultat observé : **1 test échoué**, `expected [ { …(11) } ] to have a length of 4 but got 1` à `apps/web/test/gammes.test.ts:53`. Le contexte fabriquait une opération portant l'UUID de l'OF, avec le repli de 3 600 s et le premier slot. Les quatre durées fictives de 2 h, 5 h, 1 h et 3 h n'étaient pas relues.

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après | État |
|---|---|---|---|---|
| GAM-02 séquentiel | 4 UUID distincts de l'OF, 3 liens, 39 600 s, vrais slots | 1 opération, durée de repli | 4 UUID stables, 3 liens, 39 600 s dans PostgreSQL, le contexte et la route | Réussi |
| Répétition de libération | Mêmes UUID, aucun doublon | Non couvert | Second appel `rejoue: true`, mêmes UUID | Réussi |
| Panne entre étapes 2 et 3 | OF `DRAFT`, 0 instantané, 0 opération | Libération partielle impossible à détecter | Après déclencheur de panne fictive : `DRAFT`, 0, 0 ; reprise complète ensuite | Réussi |
| Deux prédécesseurs | fins 10 h/11 h + délais 2 h/15 min → successeur à 12 h | Non représenté | `earliestStartSeconds = 43 200` ; refus domaine avant 12 h | Réussi |
| Deuxième révision | Ancien OF inchangé, nouvel OF sur nouvelle révision | Non représenté | Anciennes durée/UUID inchangés, nouvel UUID et nouvelle charge | Réussi |
| Gamme absente | Diagnostic, aucun segment d'une heure | Repli silencieux à 3 600 s | `GAMME_ABSENTE`, 0 segment, libération refusée | Réussi |
| Références actives | Même numéro sur 2 sites, doublon refusé sur un site | Index global | 2 créations inter-sites acceptées, troisième refusée par `work_order_external_ref_active_unique` | Réussi |
| Engagement et déplacement | Vraies opérations, travail non placé distinct, translation stricte | UUID factices | Engagement initial partiel puis version 2, durée 7 200 s et slot inchangés, 3 opérations non placées | Réussi |
| Historique | OF terminé consultable, étape terminée hors reste à faire | Non représenté | Projection active vide après clôture de l'OF, 3 opérations relues avec `includeCompleted` | Réussi |

### Commandes ciblées

```sh
pnpm -r --filter './packages/**' --if-present build
DATABASE_URL=postgres://mespa:mespa@127.0.0.1:55432/mespa \
  pnpm --filter @mespa/persistence test
DATABASE_URL=postgres://mespa:mespa@127.0.0.1:55432/mespa \
  pnpm --filter @mespa/web test
pnpm --filter @mespa/domain test
```

Résultats : **25/25** tests persistance, **7/7** tests web et **63/63** tests domaine. Les scénarios nouveaux sont dans `packages/persistence/test/gammes.test.ts`, `packages/domain/test/gamme.test.ts` et `apps/web/test/gammes.test.ts`.

### Extrait expurgé de la route de plan

La réponse réelle est validée par `PlanProjection.parse`. Les UUID et champs techniques sans intérêt pour la preuve sont omis dans cet extrait :

```json
{
  "schemaVersion": 1,
  "version": 0,
  "segments": [],
  "operations": [
    { "operationId": "<uuid-1>", "orderId": "<uuid-of>", "code": "OP-10", "remainingSeconds": 7200, "placed": false },
    { "operationId": "<uuid-2>", "orderId": "<uuid-of>", "code": "OP-20", "remainingSeconds": 18000, "placed": false },
    { "operationId": "<uuid-3>", "orderId": "<uuid-of>", "code": "OP-30", "remainingSeconds": 3600, "placed": false },
    { "operationId": "<uuid-4>", "orderId": "<uuid-of>", "code": "OP-40", "remainingSeconds": 10800, "placed": false }
  ],
  "unplaced": [
    { "operationId": "<uuid-1>", "orderId": "<uuid-of>", "reasons": [{ "code": "NOT_PLACED", "detail": "opération complète sans segment engagé" }] },
    { "operationId": "<uuid-2>", "orderId": "<uuid-of>", "reasons": [{ "code": "NOT_PLACED", "detail": "opération complète sans segment engagé" }] },
    { "operationId": "<uuid-3>", "orderId": "<uuid-of>", "reasons": [{ "code": "NOT_PLACED", "detail": "opération complète sans segment engagé" }] },
    { "operationId": "<uuid-4>", "orderId": "<uuid-of>", "reasons": [{ "code": "NOT_PLACED", "detail": "opération complète sans segment engagé" }] }
  ],
  "diagnostics": [],
  "totalRemainingSeconds": 39600
}
```

## Schéma des relations

```mermaid
erDiagram
  ARTICLE ||--o{ ARTICLE_REVISION : "révise"
  ARTICLE_REVISION ||--o| ROUTING : "publie"
  ROUTING ||--|{ ROUTING_STEP : "contient"
  ROUTING_STEP ||--o{ ROUTING_STEP_SLOT : "alternatives"
  ROUTING_STEP ||--o{ ROUTING_STEP_WORKFORCE : "besoins"
  ROUTING_STEP ||--o{ ROUTING_STEP_PREDECESSOR : "prédécesseurs"
  WORK_ORDER ||--o| WORK_ORDER_SNAPSHOT : "libère"
  WORK_ORDER_SNAPSHOT ||--|{ WORK_ORDER_OPERATION : "fige"
  OPERATION_IDENTITY ||--o| WORK_ORDER_OPERATION : "détail standard"
  WORK_ORDER_OPERATION ||--o{ WORK_ORDER_OPERATION_SLOT : "slots figés"
  WORK_ORDER_OPERATION ||--o{ WORK_ORDER_OPERATION_WORKFORCE : "phases figées"
  WORK_ORDER_OPERATION ||--o{ WORK_ORDER_OPERATION_PREDECESSOR : "liens UUID"
  WORK_ORDER_OPERATION ||--o| WORK_ORDER_OPERATION_STATE : "état vivant"
  OPERATION_IDENTITY ||--o{ PLAN_SEGMENT : "référence"
  OPERATION_IDENTITY ||--o{ PLAN_SEGMENT_ACTIVE : "référence"
  OPERATION_IDENTITY ||--o{ MANUAL_LOCK : "référence"
```

Les tables `ROUTING_*` définissent le référentiel publié. Les tables `WORK_ORDER_OPERATION_*` en figent une copie à la libération ; seul `WORK_ORDER_OPERATION_STATE` reste vivant. `OPERATION_IDENTITY` accepte aussi les lignes `LEGACY` sans détail afin de préserver les anciens segments sans inventer de gamme.

## Installation vierge et mise à niveau

Le jeu [`0006-legacy-gam-02.sql`](../../packages/persistence/test/fixtures/0006-legacy-gam-02.sql) contient uniquement des données fictives. Il est appliqué après les migrations `0001` à `0006`, puis comparé après `0007` :

| Mesure | Avant `0007` | Après `0007` |
|---|---:|---:|
| Segments historiques | 2 | 2 |
| UUID d'opération distincts | 2 | 2 identités `LEGACY` |
| Correspondances prouvées avec un OF | 1 | 1, diagnostiquée à régulariser |
| Correspondances ambiguës | 1 | 1, diagnostiquée à régulariser |
| Opérations de gamme fabriquées | 0 | 0 |
| Instantanés historiques | 1 | 1, sans opération inventée |
| Clés étrangères de planning validées | 0 | 4 |

Commandes de structure utilisées avec `psql` sur une base jetable (le jeu est maintenant versionné) :

```sh
psql "$DATABASE_URL" -f packages/persistence/test/fixtures/0006-legacy-gam-02.sql
psql "$DATABASE_URL" -c "SELECT count(*) FROM plan_segment"
psql "$DATABASE_URL" -f infra/migrations/0007_gammes_operations.up.sql
psql "$DATABASE_URL" -c "SELECT * FROM legacy_operation_inventory"
psql "$DATABASE_URL" -c "SELECT conname, convalidated FROM pg_constraint WHERE conname LIKE '%operation_fk'"
```

Sur une autre base vierge, `node scripts/migrate.mjs up`, `node scripts/migrate.mjs down` puis `node scripts/migrate.mjs up` ont réussi ; `db:status` présente `0007_gammes_operations` comme appliquée. Les deux bases de recette ont été supprimées.

## Contrôles communs

Exécutés avec `DATABASE_URL` vers le cluster jetable, `MESPA_PYTHON=/tmp/mespa-mes018-venv/bin/python` et `NEXT_TELEMETRY_DISABLED=1` :

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
node scripts/check.mjs
node --test scripts/recette.test.mjs
git diff --check
```

Résultats observés : **148 tests Vitest réussis** (application 20, contrats 15, domaine 63, persistance 25, solveur 8, web 7, worker 10), **9 tests Node réussis** dans `pnpm test`, 5/5 dans la recette ciblée Node, build Next.js et worker réussis, contrôles documentaires réussis (50 documents, 234 liens locaux, 31 tâches et 39 cas) et `git diff --check` réussi. **0 test ignoré** dans cette exécution ; CP-SAT a été réellement appelé.

## Risques, limites et retour arrière

- Les lignes `LEGACY` ambiguës restent à régulariser manuellement. Leur inventaire et leurs segments sont conservés, mais aucune correspondance de gamme n'est déduite.
- Le `down` recrée l'ancien index global de références. S'il existe maintenant le même numéro actif sur plusieurs sites, ce retour arrière est refusé par PostgreSQL : il faut régulariser les références sans supprimer leur historique.
- Le vérificateur actuel projette le besoin `run` dans son ancienne vue agrégée. La distinction de capacité par phase est attendue dans MES-022 ; les trois besoins sont néanmoins figés et exposés dans `workforcePhases`.
- Le calcul du reste à faire à partir des quantités et des phases appartient à MES-019. MES-018 utilise uniquement la charge figée et le reste explicitement persisté.
- La photographie APS serveur est MES-020, les zones de stabilité configurables MES-023, l'administration navigateur MES-026 et le parcours à deux navigateurs MES-029. Ils ne sont pas déclarés couverts ici.
- Retour applicatif : suspendre les nouveaux engagements affectés et conserver le dernier plan validé. Ne pas réactiver l'ancien repli d'une heure.

## Revue croisée MES-019

La PR draft [`#18`](https://github.com/machenwenn/mespa/pull/18), tête `5197cbdf2dfbfc5b5c77504b309a2ee9a855d55a`, a été lue sans être modifiée ni intégrée. Son wrapper `calculerCharge` conserve le contrat utilisé par `chargeEtapeGamme` et ses unités sont facultatives. `git merge-tree --write-tree HEAD FETCH_HEAD` fusionne automatiquement le code et les tests communs ; seuls `docs/decisions/README.md` et `packages/domain/README.md` présentent des conflits de sections adjacentes à résoudre lors de l'intégration. L'ADR de MES-018 est numéroté **0033** pour éviter la collision avec l'ADR 0032 de MES-019. Une recette commune reste requise après fusion.

## Conclusion et suite

L'essai prouve le parcours relationnel, transactionnel, web et API sur le cas GAM-02 et ses refus associés. Il ne prouve ni l'optimisation APS complète, ni l'exploitation sur site. La mission reste **en revue** jusqu'à validation métier et intégration. MES-019 peut avancer en parallèle ; MES-020 et MES-026 attendent l'intégration commune de MES-018 et MES-019.