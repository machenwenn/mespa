# MES-029 · E2E-02 · preuve technique

- **Exigence** : deux navigateurs authentifiés traversent le système réel, y compris calcul, conflit, redémarrage et interruption CP-SAT.
- **Statut** : critères obligatoires locaux et CI distante satisfaits ; revue humaine en attente et échec initial documenté comme risque résiduel non reproduit.
- **Commit de départ** : `577a7dabe5e85386cbbc38d04698d8ca48867854` (`main`).
- **Commit applicatif testé localement** : `b31aba21a6b2b18e833c7e48651f7f408186fab6`.
- **Commit E2E validé par la CI** : `f75d36c9a48ee5948673a151cfd7cf36ee708f87`, qui ajoute seulement le diagnostic du corps de prévisualisation.
- **Commit de preuve** : commit documentaire distinct portant ce rapport et les artefacts finaux ; son SHA est indiqué dans la PR. Il ne modifie ni le code applicatif ni les scénarios exécutés.
- **Mission suivante** : MES-030 non commencée.

## Environnement et préparation

| Composant | Version ou valeur |
|---|---|
| Node.js / pnpm | `v22.24.0` / `12.23.0` |
| PostgreSQL | `17.12`, instance loopback dédiée aux tests |
| Python | `/tmp/mespa-mes029-venv/bin/python` |
| OR-Tools | `9.15.6755`, processus CP-SAT réel |
| Playwright | `1.66.1`, aucune reprise (`retries: 0`) |
| Navigateurs | Chromium `161.0.8219.4`, Firefox `162.0.1` |
| Graine / origine / fuseau | `42` / `2027-01-11T00:00:00.000Z` / `Europe/Paris` |
| Migrations | `0001` à `0015` sur chaque base E2E vierge ; `0015` séparément en up/down/up |
| Manifeste ATELIER | `examples/jeux/atelier-42.manifest.json`, SHA-256 `3291bbdddbe95049725c10cbfe52b51aed3c06d67bc6c07767e6b2fc0883512b` |

L’URL d’administration PostgreSQL et les secrets éphémères sont fournis par l’environnement, jamais archivés. Next.js écoute uniquement sur `127.0.0.1` ; les navigateurs utilisent l’origine `localhost` requise par les cookies Secure. Chaque itération crée et migre une base distincte, compile le candidat, démarre un worker distinct, puis supprime la base et arrête les processus dans le cas normal.

Commandes de préparation et d’exécution, depuis la racine :

```sh
pnpm install --frozen-lockfile
/tmp/mespa-mes029-venv/bin/python -m pip install -r solver/prototype/requirements.txt
pnpm --filter @mespa/web exec playwright install --with-deps chromium firefox
export MESPA_E2E_ADMIN_DATABASE_URL='<URL_ADMIN_POSTGRESQL_LOOPBACK_NON_ARCHIVEE>'
export MESPA_PYTHON='/tmp/mespa-mes029-venv/bin/python'
pnpm test:e2e
pnpm test:e2e:atelier
```

Pour les tests unitaires et les migrations isolées :

```sh
export DATABASE_URL='<BASE_DEVELOPPEMENT_JETABLE_LOOPBACK>'
pnpm test
pnpm --filter @mespa/web test
pnpm --filter @mespa/worker test

export DATABASE_URL='<BASE_LOOPBACK_DONT_LE_NOM_FINIT_PAR__migration>'
export MESPA_MIGRATION_TEST_ALLOW_RESET=1
pnpm test:migration
unset MESPA_MIGRATION_TEST_ALLOW_RESET
```

Le nettoyage normal est effectué par `scripts/e2e-02.mjs`. Les bases `--keep-database` utilisées pendant le diagnostic sont supprimées individuellement après extraction des défauts, sans suppression globale.

## Défauts reproduits et résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après | État | Preuve |
|---|---|---|---|---|---|
| Commande E2E racine | Une commande reproductible existe | `Command "test:e2e" not found` | Trois MICRO puis un ATELIER exécutés par les commandes racine | Corrigé et testé | [Runbook](../exploitation/e2e-02-runbook.md) |
| Création de section | Le profil APS version 1 existe dans la même transaction | Profils initiaux absents | `section.create` retourne `sectionId` et `profileId`, préparation UI réelle acceptée | Corrigé et testé | [Test administration](../../packages/persistence/test/administration.test.ts) |
| Partage d’effectif | Une commande transactionnelle, auditée et idempotente partage le groupe | `TypeError: partagerEffectifAdmin is not a function` | `workforce.share` exposé dans les 20 variantes OpenAPI et exercé par le parcours | Corrigé et testé | [Contrat](../../packages/contracts/src/administration.ts) |
| Historique worker terminal | Le job et le résultat restent reliés au worker après effacement du bail | `lease_worker_id` terminal `null` | `job.last_worker_id` et `simulation_result.worker_id` égaux au worker E2E | Corrigé et testé | [Mesures MICRO](MES-029-rapports/micro-1.json) |
| Réglage après changement de voisin | La base métier est distinguée du réglage observé figé | Mauvaise base utilisée pour une réservation | `baseSetupSeconds` propagé et validé par Node, domaine et Python | Corrigé et testé | [Test industriel](../../solver/adapter/test/industriel.test.ts) |
| Phases web | Charge intacte et phases restantes ne sont pas confondues | `SEGMENT_INVALIDE`, durée `3600` contre charge `3660` | Test dédié base/restant vert et parcours ATELIER sans cette violation | Corrigé et testé | [Test contexte](../../apps/web/lib/contexte.test.ts) |
| Recherche lexicographique ATELIER | Une solution complète réelle est conservée sans valeur inventée | `UNKNOWN`, puis `OBJECTIVE_MISMATCH` sur passes terminales | Hints réinjectés après chaque passe prouvée ; 250 + 250 opérations, statut `FEASIBLE`, contrôle original `ACCEPTED` | Corrigé et testé | [Mesures ATELIER](MES-029-rapports/atelier-1.json) |
| Migrations historiques | Chaque suite monte puis descend sa propre version | Les anciens `up` appliquent 0015 et les `down` annulent la mauvaise version | Cible `up [version]` ; 15 tests de migration réussis, zéro ignoré | Corrigé et testé | [Test MES-029](../../scripts/mes-029-migration.test.mjs) |
| Manifeste ATELIER et GEN-01 | Chaque générateur vérifie seulement ses propres fichiers | Le manifeste ATELIER est pris pour un jeu GEN-01 | Exclusion des `*.manifest.json`, test ATELIER dédié vert | Corrigé et testé | [Test statique](../../scripts/e2e-02.test.mjs) |

## Parcours E2E-02 observé

Les mesures MICRO ci-dessous sont communes aux trois exécutions ; les valeurs de versions et d’identifiants sont propres à chaque base. Le rapport ATELIER exécute les mêmes douze étapes avec le volume complet, puis le scénario d’interruption séparé.

| Étape | Assertion externe | Observé MICRO | Observé ATELIER | État |
|---|---|---|---|---|
| 1 | Administration réelle et engagement interdit sans `aps.apply` | Preview `200`, apply `403`, plan inchangé | Idem, rôle lecteur partagé limité à la lecture A | Testé |
| 2 | GAM-02 et libération par les services/UI | 4 opérations, `39 600 s`, vrais slots relus | Idem dans le volume de 100 OF | Testé |
| 3 | Gantt dans Chromium et Firefox | Capacité `8/5/2`, maintenance et non-placé visibles | 2 sections, 12 machines, 100 OF, 500 opérations, 5 maintenances et 15 verrous initiaux relus | Testé |
| 4 | Simulation, job, processus et preuve liés | Worker distinct, résultat `ACCEPTED` | Idem avec CP-SAT réel | Testé |
| 5 | Variante panne et comparaison | Indicateurs et explication visibles, version active intacte | Idem | Testé |
| 6 | Déplacement, verrou et SSE | Version incrémentée, B mis à jour sans rechargement | Idem hors gel, verrou persisté | Testé |
| 7 | Ancien scénario obsolète | `409`, aucune nouvelle version | `409`, version inchangée | Testé |
| 8 | Sélection refusée puis application partielle | Refus sans mutation, un seul apply, OF exclu inchangé | Idem | Testé |
| 9 | Rejeu idempotent et reconnexion SSE | Même reçu, nombre de versions invariant, rattrapage sans reload | Idem | Testé |
| 10 | Redémarrage web et worker | Versions, verrous, résultats et heartbeats conservés ; PIDs changent | Idem | Testé |
| 11 | Restauration prévisualisée puis confirmée | Nouvelle version, historique conservé | Idem | Testé |
| 12 | Lecteur et seconde section | Écritures et lectures hors portée `403`, isolation sans opération étrangère | Idem | Testé |
| Stabilité | Interruption pendant un vrai job CP-SAT | Redémarrages web/worker et reprise sans double effet | PID Python observé avant SIGKILL, tentative 1 → 2, 250 + 250 opérations, résultat unique, plan inchangé | Testé |

**Limites de statut solveur** : les calculs ATELIER complets aboutissent à une solution complète `FEASIBLE`, pas à une certification d’optimalité globale. Une passe terminale peut rester `UNKNOWN` avec `value: null` ; la meilleure solution précédente est conservée conformément à l’ADR 0037. Aucun statut `OPTIMAL` n’est déduit de cette interruption.

## Exécutions et artefacts finaux

| Profil | Résultat | Tests ignorés | Liens |
|---|---|---:|---|
| MICRO itération 1 | 1 test Playwright réussi en 56,81 s, 15 groupes de contrôles | 0 | [JUnit](MES-029-rapports/micro-1.xml) · [mesures](MES-029-rapports/micro-1.json) · [log](MES-029-rapports/micro-1.log) |
| MICRO itération 2 | 1 test Playwright réussi en 55,65 s, 15 groupes de contrôles | 0 | [JUnit](MES-029-rapports/micro-2.xml) · [mesures](MES-029-rapports/micro-2.json) · [log](MES-029-rapports/micro-2.log) |
| MICRO itération 3 | 1 test Playwright réussi en 56,74 s, 15 groupes de contrôles | 0 | [JUnit](MES-029-rapports/micro-3.xml) · [mesures](MES-029-rapports/micro-3.json) · [log](MES-029-rapports/micro-3.log) |
| ATELIER | 1 test Playwright réussi en 315,37 s, 16 groupes, 500 opérations et reprise unique | 0 | [JUnit](MES-029-rapports/atelier-1.xml) · [mesures](MES-029-rapports/atelier-1.json) · [log](MES-029-rapports/atelier-1.log) |
| Résumés | SHA `b31aba21a6b2b18e833c7e48651f7f408186fab6` confirmé dans tous les fichiers | — | [MICRO](MES-029-rapports/summary-micro.json) · [ATELIER](MES-029-rapports/summary-atelier.json) |

Les JSON contiennent 15 groupes de contrôles MICRO et 16 groupes ATELIER, avec les identifiants de job, worker, processus et navigateurs. Les logs sont expurgés des secrets, cookies et URL de connexion. Les captures d’échec sous `apps/web/test-results/` ne sont pas commitées comme preuves de succès.

## CI distante

Les deux premières exécutions (`52512837742` et `52512910235`) ont échoué sur une prévisualisation ATELIER `409` attendue à `200`. Le commit `f75d36c9a48ee5948673a151cfd7cf36ee708f87` conserve désormais le corps problem+json dans le diagnostic du test, sans changer le statut attendu ni les contrôles métier.

Les deux exécutions suivantes sont toutes vertes :

- [Workflow push `52514135123`](https://github.com/machenwenn/mespa/actions/runs/52514135123) sur `f75d36c9a48ee5948673a151cfd7cf36ee708f87` : [job E2E-02](https://github.com/machenwenn/mespa/actions/runs/52514135123/job/162466957977), 3/3 MICRO et 1/1 ATELIER, 15 puis 16 groupes, zéro ignoré ;
- [Workflow pull request `52514142191`](https://github.com/machenwenn/mespa/actions/runs/52514142191) sur le commit de fusion `e2f32c9ac7f6af97d10b24d192e57f95a8076c98` : [job E2E-02](https://github.com/machenwenn/mespa/actions/runs/52514142191/job/162466980427), mêmes résultats.

Tous les autres jobs de ces deux workflows passent également. **Limite de preuve** : le `409` initial ne s’est pas reproduit après l’ajout du diagnostic ; aucune cause racine n’est affirmée et toute récurrence devra être analysée avec le nouveau corps d’erreur. Ce point est un risque de reproductibilité résiduel, pas une réussite masquée par un retry : les workflows ci-dessus sont des exécutions distinctes sur le commit diagnostiqué.

## Contrôles complémentaires

| Commande sur `b31aba21a6b2b18e833c7e48651f7f408186fab6` | Résultat final |
|---|---|
| `pnpm lint` | Réussi |
| `pnpm typecheck` | Réussi |
| `DATABASE_URL=... MESPA_PYTHON=... pnpm test` | 428 tests réussis, zéro ignoré |
| `pnpm build` | Réussi, y compris Next.js compilé |
| `node scripts/check.mjs` | 72 documents, 460 liens locaux, 31 missions et 39 cas vérifiés |
| `node --test scripts/recette.test.mjs` | 5 tests réussis, zéro ignoré |
| `pnpm --filter @mespa/web test` | 59 tests réussis, zéro ignoré |
| `pnpm --filter @mespa/worker test` | 63 tests réussis, zéro ignoré |
| `pnpm test:migration` | 15 tests réussis, zéro ignoré |
| `python -m unittest discover -s tests` depuis `solver/prototype` | 37 tests réussis, zéro ignoré |
| `node --test scripts/e2e-02.test.mjs` | 3 tests réussis, zéro ignoré |
| `git diff --check` et `git diff --cached --check` | Réussis avant le commit de preuve ; rejoués sur son index |
| Workflows GitHub `52514135123` et `52514142191` | Tous les jobs réussis, y compris 3/3 MICRO et 1/1 ATELIER, zéro ignoré |

Droits et non-mutation : les refus administrateur, lecteur et inter-section sont accompagnés d’une comparaison de snapshot. Idempotence : le rejeu d’apply restitue le même reçu sans nouvelle version. Concurrence et reprise : les verrous, versions, résultats, baux et heartbeats sont relus après redémarrage et après SIGKILL. Audit et événements : les commandes d’administration et les transitions SSE sont exercées par les consommateurs réels.

## Fonctionnalités implémentées

- Lanceur E2E reproductible, bases PostgreSQL jetables, secrets hors dépôt, ports loopback dynamiques, Next.js compilé, worker distinct et deux moteurs authentifiés.
- Douze étapes E2E, trois MICRO sur bases vierges, ATELIER séparé de 100 OF / 500 opérations et interruption observable du processus Python.
- Manifeste ATELIER déterministe, job CI dédié, JUnit, mesures JSON, résumés et logs expurgés.
- Migration 0015 et histoire worker terminale, ciblage des migrations historiques.
- Initialisation du profil de section, commande `workforce.share`, formulaire de partage et clé initiale de réglage dans la console.
- Correction des réglages de voisin, du contexte de phases web, du glissement annulé, des hints/objectifs CP-SAT et du contrôle d’une passe terminale interrompue.
- ADR 0043, runbook, spécifications et présente preuve.

## Non vérifié et restant à réaliser

- **Revue humaine** : elle reste à obtenir avant la clôture de la mission.
- **Échec initial non reproduit** : le `409` des deux premiers workflows n’a pas de cause racine établie ; le diagnostic enrichi est conservé pour toute récurrence.
- **Exploitation** : aucun déploiement, test de production, validation métier ou décision d’exploitation n’est réalisé.
- **Optimalité mathématique** : non certifiée ; les solutions ATELIER retenues sont `FEASIBLE` et physiquement vérifiées.
- **Endurance** : trois MICRO et un ATELIER prouvent la reproductibilité demandée, pas une campagne de longue durée.
- **Suite** : revue humaine à obtenir et risque du `409` initial à surveiller ; MES-030 reste à faire et n’a pas été commencée.

## Conclusion

**Critères obligatoires locaux satisfaits sur `b31aba21a6b2b18e833c7e48651f7f408186fab6` et CI distante verte sur `f75d36c9a48ee5948673a151cfd7cf36ee708f87`.** Les douze étapes, les trois MICRO vierges, l’ATELIER 100 OF / 500 opérations, l’interruption CP-SAT avec reprise unique, les migrations et les contrôles communs ont été exécutés sans test critique ignoré. Les workflows `52514135123` et `52514142191` confirment ces parcours sur GitHub. Restent la revue humaine, toute décision d’exploitation et l’analyse de toute récurrence du `409` initial non reproduit. MES-030 n’a pas été commencée.
