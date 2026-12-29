# MES-031 · REC-02 · preuve technique

- **Exigence** : consolider les preuves MES-018 à MES-030 sur un candidat distinct et préparer, sans la signer, la décision d’un essai parallèle.
- **Statut** : **REC-02 suspendu**. PERF-02 est échoué et incomplet dans l’historique MES-030 et sa campagne n’est pas rejouée sur le candidat. OPS-02 réussit localement sur le candidat, mais son exécution physique n’a pas de job CI dédié et les mesures du site restent absentes.
- **Commit de départ** : `fec5b7aef490a2a7f88750bd321416b5e72b26f2` (`origin/main`, fusion MES-030).
- **Commit testé** : `e06b8c343863cab4783b1c20f93f16a2eec3300c`.
- **Version intégrée** : non fusionnée au moment de cette preuve ; branche `vibe/mes-031-rec-02-e810a7`. Les commits intermédiaires `fd3293d` et `bff0396` sont des diagnostics, pas le candidat retenu.
- **Commit de preuve** : commit documentaire distinct portant ce rapport et les artefacts expurgés ; son SHA est indiqué dans la PR.
- **Date d’exécution** : 2026-12-29, heures UTC dans les rapports et les runs CI.
- **Run CI candidat** : [52598087008 — succès](https://github.com/machenwenn/mespa/actions/runs/52598087008) ; [cadrage 52598087023 — succès](https://github.com/machenwenn/mespa/actions/runs/52598087023).
- **Décision PIL-01** : **en attente**. **Production : hors périmètre.**

La [matrice REC-02](bilans/REC-02-traceabilite.md) et son [manifeste d’exécutions](bilans/rec-02-executions.json) distinguent les preuves historiques, les exécutions du candidat et les écarts bloquants. La règle de classement est actée dans l’[ADR 0046](../decisions/0046-classification-rec-02.md).

## Environnement et préparation

| Composant | Exécution locale | CI GitHub |
|---|---|---|
| Node.js / pnpm | `v22.24.0` / `12.23.0` | `v24.24.0` / pnpm verrouillé |
| PostgreSQL | `17.12 (Debian 17.12-0+deb13u1)`, instances loopback jetables | PostgreSQL 17 Alpine épinglé par digest |
| Python / OR-Tools | `3.12.16` / `9.15.6755` | `python3` / `9.15.6755` |
| Navigateurs E2E | Chromium `161.0.8219.4`, Firefox `162.0.1` | mêmes versions consignées dans les rapports |
| Migrations | `0001` à `0016_mesures_performance` | identique ; up/down/up et mises à niveau rejouées |
| Graine / fuseau | `42` / `Europe/Paris` | identique |
| Origines synthétiques | `2027-01-11T00:00:00.000Z` et `2027-01-12T00:00:00.000Z` | identique |

Aucune migration n’est ajoutée par MES-031 : la mission consolide les consommateurs et les preuves, sans changement de schéma démontré. Les données sont synthétiques. Les secrets et URLs authentifiées sont injectés depuis `/tmp/mespa-ops02-env` en mode `600`, jamais affichés ni versionnés. Les bases créées pour les contrôles locaux sont supprimées ; les rapports E2E conservent leurs noms de bases jetables et leurs horodatages.

## Défauts reproduits et corrections

| Défaut | Observé avant | Correction et observé après | Preuve |
|---|---|---|---|
| Traçabilité REC-02 non défensive | 12 échecs sur les nouveaux tests : doublons et ids inconnus acceptés, champs vides, premier hash pris pour le commit testé, PERF-02 classé `défavorable`, responsables/critères absents | Rejet des doublons/ids inconnus, champs non vides et résultat observable requis, extraction seulement de `Commit testé`, classes de défaut explicites et écarts avec responsable/critère | [Tests](../../scripts/rec-02-traceability.test.mjs) · [18/18 REC-02](bilans/rec-02/ci/unit.tap) |
| Révocation prouvée seulement sur la version du rôle | Le test HTTP vérifiait `user.role.revoke` et le 412, mais pas le refus de l’ancienne session ni l’audit associé | Assertion 401, absence de création du site et contrôle du payload d’audit ; fichier ciblé 6/6 puis web 60/60 | [Test HTTP](../../apps/web/test/administration-http.test.ts) · [job persistence/web](https://github.com/machenwenn/mespa/actions/runs/52598087008/job/162756552381) |
| Télémétrie Next dépendante de l’environnement appelant | `dev`, `build` et `start` lansaient Next directement ; sans variable positionnée à l’avance, le défaut documenté n’était pas garanti | Lanceur Node qui positionne `1` si la variable est absente ou vide et préserve un choix explicite ; test 1/1 et build avec variable absente réussis | [Lanceur](../../apps/web/next.mjs) · [Test](../../apps/web/test/telemetry.test.mjs) |
| Worker compilé absent sur un runner neuf | Les nouveaux tests importent `apps/worker/dist` alors que le build initial du `pnpm test` racine ne couvrait que packages et solveur | Worker ajouté à la phase de build ; job socle sur checkout neuf réussi | [package.json](../../package.json) · [job socle](https://github.com/machenwenn/mespa/actions/runs/52598087008/job/162756552162) |

Une première exécution locale de `pnpm test` sur base vierge a échoué avec `relation "site" does not exist` parce que la préparation omettait `node scripts/migrate.mjs up`. Après ajout de cette étape, identique à la CI, la suite complète passe. Cet échec de préparation n’est pas compté comme une régression applicative.

## Commandes et résultats

Les URLs de bases et secrets sont remplacés ci-dessous par des espaces réservés ; ils ont été injectés hors Git dans les commandes réelles.

### Contrôles communs sur `e06b8c3`

```sh
corepack pnpm lint
corepack pnpm typecheck
env -u NEXT_TELEMETRY_DISABLED corepack pnpm build

DATABASE_URL='<BASE_JETABLE_LOOPBACK>' \
node scripts/migrate.mjs up
DATABASE_URL='<BASE_JETABLE_LOOPBACK>' \
MESPA_PYTHON='/tmp/mespa-mes030-venv/bin/python' \
MESPA_SESSION_SECRET='<SECRET_JETABLE_HORS_GIT>' \
MESPA_TEST_COMMIT='e06b8c343863cab4783b1c20f93f16a2eec3300c' \
NEXT_TELEMETRY_DISABLED=1 \
corepack pnpm test

DATABASE_URL='<BASE_MIGRATION_JETABLE>' \
MESPA_MIGRATION_TEST_ALLOW_RESET=1 \
MESPA_TEST_COMMIT='e06b8c343863cab4783b1c20f93f16a2eec3300c' \
corepack pnpm test:migration

cd solver/prototype
/tmp/mespa-mes030-venv/bin/python -m unittest discover -s tests
```

| Contrôle | Résultat observable |
|---|---|
| `corepack pnpm lint` | Réussi |
| `corepack pnpm typecheck` | Réussi dans tous les paquets |
| `env -u NEXT_TELEMETRY_DISABLED corepack pnpm build` | Réussi, Next compilé avec la variable absente |
| `corepack pnpm test` après migration | **490/490**, zéro ignoré : contrats 22, application 27, domaine 154, persistance 50, adaptateur 57, web 60, worker 64, scripts 56 |
| `corepack pnpm test:migration` | **19/19**, zéro ignoré, dont 0016 en up/down/up avec payload ancien préservé et `metrics: {}` |
| Python `unittest discover -s tests` | **40/40**, zéro ignoré |
| `node --test scripts/recette.test.mjs` | **5/5**, zéro ignoré |

### Nouveaux scénarios REC-02

Exécution locale des deux journées :

```sh
MESPA_PYTHON='/tmp/mespa-mes030-venv/bin/python' \
MESPA_TEST_COMMIT='e06b8c343863cab4783b1c20f93f16a2eec3300c' \
node scripts/rec-02.mjs --report-dir /tmp/mes031-e06-local
```

Étapes du [job REC-02 CI 162756552569](https://github.com/machenwenn/mespa/actions/runs/52598087008/job/162756552569) :

```sh
pnpm --filter @mespa/worker... build
pnpm test:rec02:unit | tee recette-artifacts/rec02/unit.tap
createdb -h localhost -U mespa mespa_recovery
node scripts/migrate.mjs up
node --test scripts/recovery.test.mjs | tee recette-artifacts/rec02/recovery.tap
node scripts/migrate.mjs up
node --test scripts/snp-02.test.mjs | tee recette-artifacts/rec02/snp-02.tap
node scripts/rec-02.mjs --report-dir recette-artifacts/rec02 | tee recette-artifacts/rec02/rec-02.log
```

| Cas | Résultat | Artefact |
|---|---|---|
| Unitaires REC-02 et traçabilité | **18/18**, zéro ignoré | [TAP CI](bilans/rec-02/ci/unit.tap) |
| Récupération locale approuvée | **5/5**, zéro ignoré : refus sans approbation, refus non loopback, révocation, audit et cible absente | [TAP CI](bilans/rec-02/ci/recovery.tap) |
| SNP-02 HTTP → worker → CP-SAT | **1/1**, zéro ignoré : 202, photographie v2, `verified=true`, rejeu identique | [TAP CI](bilans/rec-02/ci/snp-02.tap) |
| Deux journées, exécution locale | `réussi`, deux plans comparables `OPTIMAL`/`ACCEPTED`, aucune violation | [Rapport local](bilans/rec-02/local/rec-02-journees-e06b8c343863.json) |
| Deux journées, exécution CI | `réussi`, mêmes assertions métier | [Rapport CI](bilans/rec-02/ci/rec-02-journees-e06b8c343863.json) |

### Installation neuve, mise à niveau et navigateurs

Commandes du [job E2E-02 CI 162756552351](https://github.com/machenwenn/mespa/actions/runs/52598087008/job/162756552351) :

```sh
pnpm test:e2e
pnpm test:e2e:atelier
```

Exécution MICRO locale complémentaire :

```sh
unset NEXT_TELEMETRY_DISABLED
MESPA_E2E_ADMIN_DATABASE_URL='<URL_ADMIN_LOOPBACK_HORS_GIT>' \
MESPA_PYTHON='/tmp/mespa-mes030-venv/bin/python' \
MESPA_TEST_COMMIT='e06b8c343863cab4783b1c20f93f16a2eec3300c' \
node scripts/e2e-02.mjs --profile MICRO --report-dir /tmp/mes031-e06-e2e-micro
```

- CI MICRO : **3/3** (`838c0f6022d8-1`, `af59a20a92e5-2`, `a786aba6d0f4-3`).
- MICRO local : **3/3** (`424cc7cba994-1`, `0debd3c24a21-2`, `d490756cee39-3`), chacune sur une base neuve migrée puis supprimée.
- CI ATELIER : **1/1** (`137512c22138-1`), de 19:41:29,482 à 19:44:54,525 UTC.
- Chromium `161.0.8219.4` et Firefox `162.0.1`, `skipped: 0` dans les quatre rapports CI.
- ATELIER conserve 2 sections, 12 machines, 100 OF, 500 opérations, 10 urgences, 5 maintenances, 15 verrous et 500 segments. Le calcul réel est `ACCEPTED`.
- Les refus admin/lecteur/inter-section sont 403 et les conflits 409, avec snapshots inchangés. La reconnexion SSE aboutit sans rechargement manuel.
- L’interruption CP-SAT termine deux jobs de 250 opérations en tentative 2, `FEASIBLE`, avec résultat unique et versions de plan inchangées.
- La restauration crée la version 4 depuis la version 2 avec historique préservé.

Rapports : [index CI](bilans/rec-02/e2e/ci/summary-e2e.json) · [ATELIER CI](bilans/rec-02/e2e/ci/atelier-1.json) · [index MICRO local](bilans/rec-02/e2e/local/summary-micro.json). La mise à niveau depuis la dernière référence est couverte par les **19/19** tests de migration du [job 162756551843](https://github.com/machenwenn/mespa/actions/runs/52598087008/job/162756551843).

## Deux journées synthétiques référence contre CP-SAT

Chaque journée contient 3 OF et 5 opérations, avec la même entrée pour la référence et le plan optimisé. La graine est 42, les segments actifs et versions de plan initiaux sont vides et `engagementExecuted` reste `false`. Les deux plans ont 5 segments, sont complets et vérifiés sans `hardViolations` ; CP-SAT rend `OPTIMAL` et le contrôleur `ACCEPTED`.

Les durées ci-dessous sont des **secondes**, dans l’ordre des OF A, B, C du générateur. « Déplacés » compte les opérations changées ; les ajouts/retraits de segments sont tous nuls et chaque OF porte une explication optimisée.

| Jour | OF | Fin référence | Fin optimisé | Delta livraison | Retard référence → optimisé | Déplacés | Ajouts / retraits |
|---|---|---:|---:|---:|---:|---:|---:|
| 1 · panne, absence, urgence A | A `d10b84fa` | 49 200 | 49 200 | 0 | 0 → 0 | 0 | 0 / 0 |
| 1 | B `64aa4f71` | 51 000 | 51 000 | 0 | 0 → 0 | 0 | 0 / 0 |
| 1 | C `64b324b8` | 28 800 | 28 800 | 0 | 0 → 0 | 0 | 0 / 0 |
| 2 · absence, urgence B, changements de série | A `6822e50c` | 54 600 | 38 700 | -15 900 | 4 200 → 0 | 2 | 0 / 0 |
| 2 | B `38779f7c` | 27 300 | 27 300 | 0 | 0 → 0 | 0 | 0 / 0 |
| 2 | C `efa69513` | 30 900 | 30 900 | 0 | 0 → 0 | 0 | 0 / 0 |

Sur le jour 2, le delta global de retard cumulé est `-4 200 s`, avec 2 opérations déplacées en zone libre et `31 800 s` de décalage absolu ; le delta de réglage est nul. Ces valeurs décrivent seulement le cas synthétique. `manualInterventions` reste `null` et son statut `non exécuté`, `industrialGainDeclared` est `false` et `pilotDecision` est `en attente`. **Aucun gain industriel n’est déduit de ces journées.**

## Sécurité, rôles, audit et télémétrie

- SEC-01 : **4/4** au [job 162756552427](https://github.com/machenwenn/mespa/actions/runs/52598087008/job/162756552427), zéro ignoré ; rôles, refus par défaut et audit en ajout seul sur PostgreSQL réel.
- Web : **60/60** au job persistence/web, zéro ignoré. Le nouveau contrôle prouve que l’ancienne session reçoit 401 après `user.role.revoke`, qu’aucun site n’est créé et que l’audit conserve rôle, portée et motif.
- Récupération : **5/5** au job REC-02, avec approbation explicite, base loopback confirmée, sessions révoquées, MFA à réenrôler et secrets absents des sorties.
- Le test du [lanceur Next](../../apps/web/next.mjs) vérifie la valeur `1` lorsque la variable est absente ou vide et la conservation d’un choix explicite. Le build racine et le build web ont aussi réussi avec la variable absente.
- Les artefacts versionnés ont été scannés contre les variables sensibles injectées : aucun mot de passe, secret, jeton, cookie ou identifiant sensible détecté. Les URLs OPS-02 sont limitées au loopback et ne contiennent aucun identifiant de connexion.

Cette preuve porte sur la configuration appliquée avant le processus Next et sur des données synthétiques. Une observation réseau et une revue des données sur le site restent des prérequis d’exploitation, non remplacés par ce test.

## PERF-02 · écart bloquant conservé

La campagne n’a **pas** été rejouée sur `e06b8c3`. La [preuve MES-030](MES-030-preuve.md) reste historique : mesures sur `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`, antérieures aux corrections de référence et d’amorce. Elle conserve notamment des calculs `calculate-1000` à `0/20`, des lectures CALCUL hors cible, des dépassements de geste local et de concurrence, ainsi que des cellules VUE/VOLUME et des métriques file/modèle/recherche/vérification/heuristique non démontrées.

La matrice marque donc PERF-02 **`non exécuté` sur le candidat**, sans transformer les anciens échecs en succès ni les présenter comme une nouvelle mesure. L’objectif de service non démontré et la preuve absente maintiennent REC-02 **`suspendu`**, conformément à MES-031 et à l’ADR 0046.

## OPS-02 · reprise locale réussie, preuves complémentaires ouvertes

Commande exécutée avec les approbations et la topologie injectées depuis le fichier protégé :

```sh
set -a
. /tmp/mespa-ops02-env
set +a
MESPA_TEST_COMMIT='e06b8c343863cab4783b1c20f93f16a2eec3300c' \
MESPA_OPS02_CLEANUP=1 \
node scripts/ops-02.mjs --mode physical --report-dir /tmp/mes031-e06-ops02
sudo -n pg_ctlcluster 17 main start
```

Le [rapport physique](bilans/rec-02/ops02-physical-e06b8c343863.json), créé à 19:39:59,699 UTC, observe :

| Contrôle | Résultat |
|---|---|
| Verdict local | `réussi`, `reasons: []` |
| RPO / RTO | **0,405 s / 7,724 s**, cibles locales `≤300 s` / `≤14 400 s` |
| WAL | Couverture `00000001000000000000008B` et marqueur `00000001000000000000008C` distincts et archivés ; XID `62478` récupéré |
| Instantanés | Identiques, `differences: []` |
| Worker et bail | Job `c3cc9c08-5e25-4754-a54f-4b973e6e8ec7` `SUCCEEDED`, tentative 2, `last_error: null`, aucun double effet |
| Lecture et déplacement worker arrêté | Version 11 et 8 segments préservés ; déplacement abouti en version 12 |
| Retour applicatif local | Artefact `44208f4`, résultat `OPTIMAL`, version 12, 8 segments, historique préservé |
| Base arrêtée | Mutation refusée ; versions, segments, reçus, résultats, événements et audits inchangés |
| Nettoyage | `backupPublished: false` |

Ces mesures sont locales, pas des engagements de service du site. Le workflow n’a pas de job OPS-02 physique : la matrice conserve donc `ciRun: null` et ne lui attribue pas le run REC-02. E2E-02 prouve la reconnexion fonctionnelle, mais **les délais de notification et le retour répété à l’outil existant sur le site ne sont pas mesurés**. OPS-02 reste ainsi un écart de dossier même si son scénario local est réussi.

## Runs CI et tests ignorés

| Job du run 52598087008 | Résultat |
|---|---|
| Socle `162756552162` | Succès : lint, types, tests et build |
| Migrations `162756551843` | Succès, 19/19, zéro ignoré |
| Sécurité `162756552427` | Succès, 4/4, zéro ignoré |
| Solveur `162756552365` | Succès : adaptateur 57/57, Python 40/40, OPT-04 3/3 |
| Persistence/web `162756552381` | Succès : 50/50 et 60/60 |
| Worker `162756552293` | Succès : 64/64 |
| REC-02 `162756552569` | Succès : 18/18, 5/5, 1/1 et deux journées |
| E2E-02 `162756552351` | Succès : MICRO 3/3 et ATELIER 1/1, `skipped: 0` |
| Compose `162756552219` | Succès |

Le job socle n’a pas de `DATABASE_URL` et ignore respectivement 42 tests persistance, 23 adaptateur, 47 web et 39 worker. Ces ignorés ne sont pas comptés comme des réussites : les jobs dédiés avec PostgreSQL et le `pnpm test` local migré rejouent ces chemins avec les comptes ci-dessus et zéro ignoré. Aucun test critique n’est laissé ignoré dans les exécutions retenues pour la matrice.

## Contrôles documentaires finaux

- `node scripts/check.mjs` : **95 documents, 592 liens locaux, 31 tâches et 39 cas vérifiés**.
- `git diff --check` : réussi ; tous les artefacts JSON du bilan sont parsés avec `jq -e` et le scan des variables sensibles ne détecte aucun secret.
- `node scripts/rec-02-traceability.mjs --commit e06b8c343863cab4783b1c20f93f16a2eec3300c` : code **2 attendu**, verdict `suspendu`, écarts exacts `PERF-02` et `OPS-02`.

## Risques résiduels et tâches correctives ordonnées

1. **APS/performance** : analyser les timeouts `calculate-1000`, les lectures et les gestes locaux/concurrents sans réduire calendriers, alternatives, effectifs, contraintes ou budgets. **Critère de sortie** : familles affectées et E2E rejouées sur un nouveau candidat, avec causes et mesures brutes.
2. **Responsable performance + exploitation** : exécuter toute la matrice PERF-02 sur le candidat et le matériel de référence, y compris VUE/VOLUME, concurrence, file, modèle, recherche, vérification, heuristique et comparaison à référence identique. **Critère de sortie** : cellules critiques complètes, seuils tenus ou décision humaine documentée ; aucune ancienne mesure substituée.
3. **Exploitation + sécurité** : ajouter un run CI identifié pour OPS-02 physique ou fournir un run équivalent sur le candidat, mesurer les délais de notification et répéter le retour à l’outil existant en isolation. **Critère de sortie** : identifiant CI, délais dans les cibles approuvées, historique intact et aucun double effet.
4. **Commanditaire + responsables du site** : fournir matériel, réseau, personnes formées, astreinte, observation réseau et preuve de disponibilité de l’outil de référence, conservées hors dépôt. **Critère de sortie** : revue humaine datée ; l’agent ne signe pas à leur place.
5. **Recetteur lot 2** : après les corrections, régénérer la matrice sur le nouveau SHA et ne proposer la revue humaine que si tous les écarts critiques sont clos. **Critère de sortie** : aucune ligne `non exécuté`, preuve incomplète ou objectif ouvert sans décision.

## Décision préparée

| Dimension | État |
|---|---|
| Aptitude technique | **suspendu** |
| Prérequis matériel et personnes du site | **en attente** |
| Décision de démarrer PIL-01 | **en attente** |
| Bascule de production | **hors périmètre** |

Les guides [ordonnanceur](../exploitation/rec-02-ordonnanceur.md), [superviseur](../exploitation/rec-02-superviseur.md) et [exploitation](../exploitation/rec-02-exploitation.md) définissent la prise en main, les incidents, les conditions d’arrêt et la conservation de l’outil de référence. Ils n’autorisent aucune écriture de production.

**Conclusion.** Le candidat `e06b8c3` est vert sur les contrôles communs, les contre-exemples, la sécurité, l’installation neuve, la mise à niveau, E2E-02 MICRO/ATELIER, les deux journées REC-02 et la reprise OPS-02 locale. Ces réussites ne ferment ni PERF-02 ni les preuves CI/site d’OPS-02. **REC-02 reste suspendu et PIL-01 reste une décision humaine en attente.**
