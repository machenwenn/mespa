# Preuve MES-020 · SNP-02

**Statut demandé** · en revue. Le rapport initial était partiel ; l'addendum MES-021 ci-dessous apporte la preuve des effets temporels qui manquait. Les preuves restent locales et sur données fictives de test ; elles ne valent ni validation métier signée, ni autorisation d'exploitation. La clôture globale de MES-020 reste subordonnée à la revue des preuves initiales et de cet addendum sur le même candidat intégré.

**Addendum MES-021** · Le point ouvert sur les effets temporels est désormais exercé sur la chaîne `SimulationInput → worker → CP-SAT` par `node --test scripts/opt-04.test.mjs` : une panne M2 déplace le segment de 9 h à 10 h et des heures supplémentaires permettent un segment continu de deux heures. Les trois scénarios passent sans test ignoré. Voir la [preuve OPT-04](MES-021-preuve.md) pour le commit et les résultats complets ; les autres limites historiques de ce rapport ne sont pas réécrites.

## Identification et environnement

- **Mission / cas** : MES-020 / SNP-02 — photographie APS construite par le serveur.
- **Commit de départ** : `cf58facfddfd91183d1b3603109d53070a2f57c3` (`main`, intégration de MES-018 et MES-019).
- **Branche** : `vibe/mes-020-photographie-aps-11d5c6`.
- **Commit testé** : tête de la PR draft ; son hash est consigné dans la description de la PR.
- **Exécution** : 2026-12-28, Node.js 22.24.0, pnpm 12.23.0, Next.js 16.5.3, PostgreSQL 17.2, Python 3.12.14, OR-Tools 9.15.6755 et PuLP 3.3.0.
- **Jeu** : MICRO, deux sections, gamme GAM-02 de quatre opérations, UUID jetables, origine `2027-01-11T07:00:00Z`, fuseau `Europe/Paris`. Graine 42, un fil ; budget de 30 s dans les tests de persistance et 5 s dans le parcours HTTP/worker.
- **Isolation** : cluster PostgreSQL jetable limité à `127.0.0.1:55432`, serveur Next limité à `127.0.0.1:3100`. Aucun tunnel, déploiement ou listener public. Le secret de connexion n'est pas consigné.
- **Préparation** : `DATABASE_URL` injecté par l'environnement et `MESPA_PYTHON=/tmp/mespa-venv/bin/python`. Les migrations `0001` à `0008` sont appliquées avant les suites d'intégration.

## Reproduction avant correction

Sur le commit de départ, après build des paquets et avec PostgreSQL et CP-SAT réels, les mesures initiales étaient de **29 tests persistance, 7 tests web et 19 tests worker réussis**. Une première exécution sans `DATABASE_URL` avait ignoré 40 tests d'intégration ; elle a été rejetée comme preuve et remplacée par les exécutions avec base réelle documentées ici.

Deux défauts ont été reproduits avant modification :

1. Un POST de création contenant un `payload` client retournait **202 au lieu de 422** et créait les lignes de simulation/job. L'assertion observée était `expected 202 to be 422 // Object.is equality`.
2. Le worker acceptait une propriété client inconnue au lieu de revalider le schéma ; l'assertion observée était `expected [Function] to throw an error`.

Les reproducteurs sont maintenant versionnés dans `apps/web/test/simulations.test.ts` et `apps/worker/test/simulation.test.ts` :

```sh
corepack pnpm --filter @mespa/web exec vitest run test/simulations.test.ts
corepack pnpm --filter @mespa/worker exec vitest run test/simulation.test.ts
```

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après | État |
|---|---|---|---|---|
| `payload` interdit | 422 et zéro simulation, job ou reçu | 202 et création | 422 ; compteurs identiques avant/après | Réussi |
| Schéma worker strict | Propriété inconnue refusée | Acceptée par assertion de type | `ErreurSimulationInput` ; cas corrompu persisté échoué sans résultat | Réussi |
| GAM-02 dans la photographie | 4 UUID, 3 liens, 39 600 s, effectif et 1 engagement externe utile | Opérations clientes ou minimales | 4 identités figées, `7_200 + 18_000 + 3_600 + 10_800 = 39_600` s, 3 liens, groupe réel et 1 engagement partagé | Réussi |
| Ordre SQL et libellé | Même empreinte métier et paramètres si les données pertinentes sont identiques | Non garanti | Tableaux inversés : même empreinte ; libellé seul : même révision, nouvel `inputId` | Réussi |
| Idempotence | Réponse initiale exacte puis 409 si le contenu change | Non garanti | Mêmes identifiants/correlation/révision au rejeu ; contenu différent : `IDEMPOTENCY_CONFLICT` | Réussi |
| Maintenance concurrente | État entièrement avant ou après, jamais mélangé | Non couvert | Lecture REPEATABLE READ bloquée puis reprise : exception absente dans l'instantané avant, présente après ; empreinte différente | Réussi |
| Panne avant création du job | Aucun orphelin d'input, simulation, job, reçu ou audit | Non couvert | Trigger de panne sur `job` : tous les compteurs reviennent à leur valeur initiale | Réussi |
| Deux variantes | Diff auditable, aucune mutation maître, conditions réévaluées | Hypothèses libres | Deux soumissions avec diffs ; exception et urgence maîtres inchangées ; relecture refusée tant que les conditions ne sont pas effectives | Partiel, voir limite CP-SAT |
| Urgence typée | Poids appliqué à l'OF ciblé seulement | Premier job générique ou métadonnée seule | Poids 5 sur l'OF ciblé, poids 1 sur l'autre OF ; photographie source non mutée | Réussi au niveau du cas solveur |
| Panne et heures supplémentaires typées | Effet temporel ciblé dans les affectations CP-SAT | Transformation générique non branchée | Capture, diff, persistance et revalidation prouvés initialement ; effets sur les fenêtres et segments démontrés par l'addendum MES-021 | Complété par MES-021 |
| Borne externe | Date inconnue diagnostiquée, puis date réelle + délai sans substitution | Non représenté | `PREDECESSOR_NOT_SCHEDULABLE`, `earliestStart` inchangé ; après `completedAt` réel, borne = `completedAt + 600 s` | Réussi |
| Ancien format | Lecture v1 possible, exécution/application v2 exigée | Assertion aveugle | Prédecesseur v1 consolidé avec la date du vrai prédécesseur ; `snapshot-version-stale` sinon | Réussi |
| Preview client | `segmentsProposes` refusé | Corps libre accepté | 422 ; les segments sont relus dans le résultat persisté vérifié | Réussi |
| HTTP → worker réel | POST 202, job persisté lu par le worker, CP-SAT réel et rejeu exact | Pas de parcours strict | 1 affectation de l'opération figée, durée 3 600 s, `verified: true`, rejeu HTTP identique | Réussi |
| Migration 0008 vierge | Up, down puis up, colonnes complètes | Base locale modifiée manuellement | Base neuve créée puis supprimée : 0001–0008 appliqués, `urgency_weight` présent, absent après down, présent après réapplication | Réussi |

## Commandes et résultats ciblés

Les commandes suivantes ont été exécutées depuis la racine avec `DATABASE_URL` et `MESPA_PYTHON` positionnés :

```sh
corepack pnpm --filter @mespa/contracts test
corepack pnpm --filter @mespa/persistence test
corepack pnpm --filter @mespa/web test
corepack pnpm --filter @mespa/worker test
node --test scripts/snp-02.test.mjs
cd solver/prototype && /tmp/mespa-venv/bin/python -m unittest discover -s tests
```

Résultats observés :

- contrats : **21/21** ;
- persistance : **34/34**, dont 5 scénarios SNP-02 sur PostgreSQL ;
- web : **9/9**, dont 2 scénarios de création/consommation ;
- worker : **21/21**, dont 9 projections de photographie et le solveur réel ;
- adaptateur solveur dans la suite commune : **10/10** ;
- `node --test scripts/snp-02.test.mjs` : **1/1**, sous-test HTTP/worker de 3 224 ms, durée Node totale 8 431 ms ;
- tests Python : **11/11** en 0,638 s.

Le scénario E2E vérifie notamment que `simulation_input.id`, `SimulationInput.inputId` et la réponse 202 portent le même UUID, que l'opération persistée est celle de la gamme et que sa charge est 3 600 s. Il n'utilise aucune durée, ressource ou date de substitution dans le parcours applicatif.

## Migration vierge et retour arrière

Une base distincte `mespa_mes020_fresh` a été créée avec `pg`, puis le runner réel a été appelé dans cet ordre :

```sh
node scripts/migrate.mjs up
node scripts/migrate.mjs down
node scripts/migrate.mjs up
node scripts/migrate.mjs status
```

Observé : migrations `0001_heartbeat` à `0008_photographie_aps` appliquées ; cinq colonnes `urgency_*` présentes dont `urgency_weight numeric` ; après `down`, `urgency_weight` absente ; après le second `up`, `0008_photographie_aps` et `urgency_weight numeric` de nouveau présents. La base de recette a été supprimée dans le bloc de nettoyage.

## Contrôles communs

```sh
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test
corepack pnpm build
node scripts/check.mjs
node --test scripts/recette.test.mjs
node --test scripts/snp-02.test.mjs
git diff --check
```

Résultats observés :

- **191 tests Vitest réussis** : application 20, contrats 21, domaine 76, persistance 34, solveur 10, web 9 et worker 21 ;
- **9/9 tests Node** dans `pnpm test`, **5/5** dans `scripts/recette.test.mjs` et **1/1** dans le scénario SNP-02 ;
- **0 test ignoré** dans les résumés de cette exécution avec base réelle ;
- typecheck, ESLint, build de tous les paquets et build Next.js de production réussis ;
- contrôles documentaires : **53 documents, 241 liens locaux, 31 tâches et 39 cas vérifiés** ;
- `git diff --check` réussi.

## Contrat, fixture minimale et champs empreintés

- Contrat strict et OpenAPI : `packages/contracts/src/http.ts`, `packages/contracts/src/aps.ts`, `packages/contracts/src/openapi.ts` et `packages/contracts/test/openapi.test.ts`.
- Photographie fictive minimale versionnée uniquement pour les tests : `entreeSimulation` dans `apps/worker/test/jobs.test.ts` et `entreeCharge` dans `apps/worker/test/simulation.test.ts`. Le cas de quantité nulle est injecté seulement pour prouver le refus du worker sur une ligne volontairement corrompue.
- Empreinte métier : version de snapshot, révision source, sélection, date de référence, fuseau, horizon, sections, OF, opérations, conversions, ressources, calendriers, groupes, verrous, versions de plan, segments actifs, engagements et bornes externes, réglages et diagnostics. Elle exclut hypothèses, corrélation, `inputId` et création du job.
- Empreinte de paramètres : graine, fils, budget, objectif ordonné, hypothèses ordonnées, parent et moteur.
- Empreinte de stockage : `inputId`, corrélation, diff de scénario et les deux empreintes précédentes.
- Canonisation : clés d'objets triées, ensembles triés par identifiant/sérialisation stable, dates normalisées en UTC ; ordre de `priorities`, `levels`, `hypotheses` et `changes` préservé.

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées

Construction serveur stricte depuis PostgreSQL et les gammes figées ; lecture REPEATABLE READ avec reprises bornées ; photographie v2 immuable ; trois empreintes ; création atomique et idempotente ; worker avec validation du schéma ; preview depuis le résultat persisté ; revalidation sur le même `PoolClient` ; engagements externes limités à la consommation de capacité ; migration réversible ; tests de non-régression et parcours HTTP/worker réel.

### Non vérifiées

- Comparaison chiffrée de deux plans de variantes sur le profil ATELIER ; les effets unitaires `breakdown` et `overtime` sont prouvés par l'addendum MES-021.
- Engagement industriel complet de bout en bout, qui appartient à MES-025, et vérification indépendante complète de toutes les contraintes, qui appartient à MES-024.
- CI distant de la PR et recette sur le profil ATELIER/VOLUME ; aucune mesure de performance industrielle n'est revendiquée.

### Restant à réaliser

Intégrer les capacités par phase de MES-022 et les arbitrages de MES-023, puis comparer deux variantes sur le profil ATELIER. Faire relire les preuves initiales et l'addendum MES-021 sur le même candidat intégré et exécuter sa CI. Aucune mission suivante n'a été commencée dans cette branche.

## Conclusion

L'essai initial prouve l'autorité serveur, la cohérence PostgreSQL, l'immuabilité, les empreintes, l'atomicité, les refus sans mutation et le parcours HTTP → worker → CP-SAT sur le cas de base. L'addendum MES-021 prouve séparément les effets temporels unitaires des deux variantes sur la même chaîne. **MES-020 reste en revue** jusqu'à la validation de cet ensemble sur le candidat intégré ; cette documentation ne la marque pas vérifiée unilatéralement.
