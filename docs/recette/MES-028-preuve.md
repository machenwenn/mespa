# Preuve de recette — MES-028 / CMP-02

- Mission : [MES-028 — Scénarios, explications et restauration](../missions/MES-028.md)
- Cas de recette : CMP-02 dans [lot 2](./lot-2.md#cmp-02)
- Branche : `vibe/mes-028-scenarios-4a6544`
- Version de départ : `c44b49d` (`main`)
- Commit du code et des tests : `b4fead196ed820c6e6311c683c8e8d75348bcd9d`
- Preuve : commit distinct `docs(MES-028): ajouter la preuve CMP-02`, postérieur au commit de code ; l'identifiant exact est dans l'historique Git de la branche.
- État : **en revue technique locale**. Les contrôles locaux obligatoires sont satisfaits ; la revue humaine, la validation métier, la CI distante et l'exploitation ne sont pas déclarées réalisées.

## 1. Résultat pour l'utilisateur

Un planificateur peut paramétrer un scénario sur des données persistées, suivre son job réel, comparer les scénarios et versions comparables, consulter les indicateurs et explications signés, prévisualiser puis appliquer un scénario entier ou son reliquat. Une restauration confirmée crée une nouvelle version sans effacer l'historique ; une restauration incompatible est refusée sans mutation. Un lecteur peut comparer mais ne peut ni simuler, ni publier, ni appliquer, ni restaurer.

Les résultats `UNKNOWN`, `INFEASIBLE` et ceux refusés par le contrôleur restent des diagnostics : ils ne produisent ni classement, ni faux Gantt vide, ni indicateurs inventés. `FEASIBLE` accepté est comparable et prévisualisable ; son application reste une décision utilisateur distincte.

## 2. Environnement et isolation

| Élément | Valeur |
|---|---|
| Node / pnpm | `v22.24.0` / `12.23.0` |
| Next / Playwright / Chromium | `16.5.3` / `1.66.1` / `161.0.8219.4` |
| PostgreSQL | `17.12`, instance jetable sur `127.0.0.1:55428` |
| Solveurs réels | OR-Tools CP-SAT `9.15.6755`, PuLP `3.3.0` via `/tmp/mespa-mes028-venv/bin/python` |
| Graine des jeux de test | `42` |
| Profil navigateur | seuils par défaut `86400 / 259200 s` ; version publiée `2` avec `43200 / 172800 s` |
| Budgets | budget mural réel ; budgets déterministes `0.001 s` (FEASIBLE) et `0.000001 s` (UNKNOWN) ; `60 s` pour OPTIMAL et OPTIMAL refusé |
| Réseau | listeners Next limités à `127.0.0.1:53028` (CMP-02) et `127.0.0.1:53026` (GNT-02), navigateur sur `localhost` |

Aucune exposition publique, aucun tunnel, aucun déploiement et aucune donnée de production. Les identifiants jetables et secrets de session sont restés hors du dépôt et des captures. Docker Compose n'était pas disponible dans le bac à sable ; PostgreSQL, les migrations et les solveurs ont été exécutés directement en local.

Base générale : `mespa_mes028_final_commit`, migrée à neuf jusqu'à `0014_scenarios_lecture`. Bases navigateur : `mespa_mes028_browser` et `mespa_mes028_gnt_browser`. Base de migration : `mespa_mes028_migration`.

## 3. Défauts reproduits puis corrigés

| Défaut initial | Reproductions / conséquence | Correction et résultat après |
|---|---|---|
| Oracles métier absents | Échecs de résolution de `ofSansEcheance`, `operationsDeplaceesParZone` et `../src/comparaison.js` dans les tests écrits avant l'implémentation | Fonctions du domaine ajoutées ; 141 tests domaine passent, y compris les cas nuls, multi-segments et deltas signés |
| Routes de scénarios absentes du contrat | Les tests OpenAPI ne trouvaient pas les routes de scénarios | Contrats, serveur, persistance et consommateur Next alignés ; tests contrats et build Next passent |
| Phases `null` dans l'historique | Rejet Zod de l'historique puis restauration legacy refusée à tort | Phases nulles omises à la sérialisation ; dérivation strictement limitée à une opération mono-segment dont la somme des phases réelles égale la durée ; 409 conservé sinon |
| Budget déterministe perdu | `deterministicTimeBudget` disparaissait à la construction ou à la relecture d'une photographie | Budget conservé dans les deux sens ; les statuts FEASIBLE/UNKNOWN sont obtenus par le vrai solveur |
| Résultat non exploitable traité comme comparaison vide | `UNKNOWN` pouvait alimenter un faux classement/Gantt | Seuls `OPTIMAL`/`FEASIBLE` avec décision `ACCEPTED` alimentent comparaison et classement ; diagnostics et 409 de prévisualisation pour les autres cas |
| Horizon initial du fixture navigateur | 409 `OF avec des segments hors horizon` pour des segments à 80–82 h avec horizon 48 h | **Correction du jeu de test**, horizon porté à 200 h ; ce n'était pas un défaut applicatif |
| Maintenance initialisée sur un mauvais intervalle | Le fixture supposait 80–81 h alors que le solveur persistait 48–49 h | **Correction du jeu de test** : intervalle lu depuis `parallelSegment.start/end` persisté ; plus d'intervalle codé en dur |

Les fixtures INFEASIBLE et contrôleur refusé ont également été corrigées après observation du vrai solveur : calendriers tous fermés ne rendent pas le placement partiel infeasible, et une panne sur opération verrouillée produit un FEASIBLE refusé par le contrôleur. Le cas INFEASIBLE final combine opération verrouillée et capacité de main-d'œuvre réelle réduite à zéro par calendrier fermé créé puis affecté par les fonctions d'administration.

## 4. Commandes et résultats finaux

Toutes ces commandes ont été exécutées sur `b4fead196ed820c6e6311c683c8e8d75348bcd9d`.

| Contrôle | Commande | Résultat observé |
|---|---|---|
| Analyse statique | `pnpm lint` | Réussi |
| Types | `pnpm typecheck` | Réussi pour tous les packages |
| Tests unitaires/intégration | `pnpm test` | **410 tests Vitest + 9 tests Node réussis, 0 ignoré** |
| Construction | `pnpm build` | Réussi, routes Next comprises |
| Minimum web MES-028 | `pnpm --filter @mespa/web test` | **13 fichiers, 58/58** |
| Minimum domaine MES-028 | `pnpm --filter @mespa/domain test` | **15 fichiers, 141/141** |
| Minimum persistance MES-028 | `pnpm --filter @mespa/persistence test` | **11 fichiers, 48/48** |
| Navigateur CMP-02 | `pnpm --filter @mespa/web exec playwright test cmp-02.spec.ts --workers=1` | **2/2 en 55,2 s** : scénario principal 23,4 s, statuts réels 29,7 s |
| Non-régression GNT-02 | `pnpm --filter @mespa/web exec playwright test gantt.spec.ts --workers=1` | **2/2 en 1,0 min** : fonctionnel 11,8 s, 5 000 segments/200 ressources 49,0 s |
| Migration aller/retour | `node --test scripts/mes-028-migration.test.mjs` | **4/4, 0 ignoré** |
| Cohérence documentaire | `node scripts/check.mjs` | **69 documents, 425 liens locaux, 31 tâches et 39 cas vérifiés** |
| Oracles communs de recette | `node --test scripts/recette.test.mjs` | **5/5, 0 ignoré** |
| Espaces et conflits de diff | `git diff --check` puis `git diff --cached --check` | Réussi ; contrôle répété après indexation des preuves |

Répartition des 410 tests Vitest : application 22, contrats 27, domaine 141, persistance 48, adaptateur solveur 53, web 58, worker 61. Le total Node inclut notamment les 4 tests de migration ; aucune suite n'a été ignorée pour obtenir ces résultats.

Les mesures structurées du navigateur sont dans [MES-028-mesures.json](./MES-028-mesures.json). Elles portent le commit `b4fead196ed820c6e6311c683c8e8d75348bcd9d` et `progress: null` lorsqu'aucun avancement réel n'existe.

## 5. Oracles métier obligatoires

| Oracle | Résultat attendu | Résultat observé | Preuve |
|---|---|---|---|
| Retard cumulé | 30 min de retard sur deux opérations | **30 min**, sans double compte des segments | Tests domaine/indicateurs dans `pnpm test` et `pnpm --filter @mespa/domain test` |
| Retard maximal | Maximum des retards, pas leur somme | **30 min** | Même suite domaine |
| OF incomplet | Un OF incomplet compté une fois | **1 OF incomplet** | Même suite domaine |
| OF sans échéance | Distinction explicite du cas sans échéance | **1 OF sans échéance**, ratio nul/non applicable distingué de zéro | `ofSansEcheance`, tests domaine |
| Déplacement par zone | Deux segments d'une même opération déplacés de 10 min | **1 opération**, **600 s**, et non 2 opérations | `operationsDeplaceesParZone`, tests domaine |
| Deltas signés | Avance/retard et variation de charge signés | Deltas détaillés positifs/négatifs, charge et setup conservés | `indicateurs.ts`, `comparaison.ts`, tests domaine/application |

## 6. Parcours réels et critères CMP-02

| Cas | Résultat attendu | Résultat observé | Preuve |
|---|---|---|---|
| États de job | Lecture des états persistés réels | `QUEUED`, `RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED` couverts ; RUNNING lu par la vraie route pendant un appel CP-SAT réel bloqué par une barrière de test | Tests application/web/worker ; CMP-02 2/2 |
| OPTIMAL accepté | Résultat exploitable | `OPTIMAL / SUCCEEDED / ACCEPTED` | [mesures](./MES-028-mesures.json), CMP-02 |
| FEASIBLE accepté | Comparaison et prévisualisation possibles | `FEASIBLE / SUCCEEDED / ACCEPTED`, comparaison affichée, prévisualisation HTTP 200, confirmation activée ; le test ne l'applique pas | [06-feasible.png](./MES-028-captures/06-feasible.png), mesures, CMP-02 |
| UNKNOWN | Diagnostic sans classement | `UNKNOWN / FAILED / REJECTED`, classement désactivé, prévisualisation 409 | [07-unknown.png](./MES-028-captures/07-unknown.png), mesures |
| INFEASIBLE | Diagnostic sans mutation | `INFEASIBLE / FAILED / REJECTED`, classement désactivé, prévisualisation 409 | [08-infeasible.png](./MES-028-captures/08-infeasible.png), mesures |
| OPTIMAL refusé par le contrôleur | Refus explicite, aucun résultat inventé | `OPTIMAL / FAILED / REJECTED`, diagnostic et prévisualisation 409 | Mesures, tests de statuts réels |
| Synchronisation des Gantt | Mêmes largeurs et position de défilement | Largeurs synchronisées `[28800, 28800, 28800]`, `scrollLeft: 500` ; filtre `OF-CMP-02-A`, référence source finale `OF-CMP-02-B` | [02-comparaison.png](./MES-028-captures/02-comparaison.png), mesures |
| Application partielle | Nouvelle version réelle sur les segments choisis | Version de plan `2` créée sur deux slots ; autre variante `STALE` | [03-application.png](./MES-028-captures/03-application.png), mesures |
| Reliquat puis abandon | Reliquat lié réel puis annulation sans nouvelle version | Reliquat `DISCARDED`, job assertionné `CANCELLED`, version de plan toujours `2` | CMP-02, mesures |
| Restauration confirmée | Nouvelle version, historique préservé | Restauration de la version `1` → version `3`, versions intermédiaires conservées | Mesures, CMP-02 |
| Restauration après maintenance | Refus sans mutation | HTTP **409**, historique toujours 3 versions, version courante 3, 2 segments actifs sur 1 slot | [04-restauration-refus.png](./MES-028-captures/04-restauration-refus.png), mesures |
| Hypothèse de capacité non réalisée | Refus sans mutation | HTTP **409**, plan toujours version `3` | Mesures, CMP-02 |
| Legacy multi-segments sans phases | Refus explicite | HTTP **409 `PHASE_DURATION_MISMATCH`**, aucune nouvelle version ni jeton de restauration | Tests de persistance/application |
| Droits lecteur | Comparaison autorisée, actions interdites | Comparaison réussie ; simuler, appliquer et restaurer désactivés côté interface et refusés côté serveur | [05-lecteur.png](./MES-028-captures/05-lecteur.png), tests web/application |
| Migration 0013 → 0014 → down → up | Droits additifs et réversibles | **4/4** : compte préservé, perte puis restauration exactes de `aps.read` et `planning.history`, aucun autre droit retiré | `scripts/mes-028-migration.test.mjs` |
| Non-régression GNT-02 | Gantt existant et gros volume toujours utilisables | **2/2**, dont 5 000 segments / 200 ressources | `gantt.spec.ts` ; artefacts MES-027 régénérés puis restaurés hors commit |

## 7. Captures

1. [Paramétrage réel](./MES-028-captures/01-parametrage.png)
2. [Comparaison et Gantt synchronisés](./MES-028-captures/02-comparaison.png)
3. [Application partielle](./MES-028-captures/03-application.png)
4. [Restauration refusée](./MES-028-captures/04-restauration-refus.png)
5. [Droits du lecteur](./MES-028-captures/05-lecteur.png)
6. [Scénario FEASIBLE accepté](./MES-028-captures/06-feasible.png)
7. [Scénario UNKNOWN](./MES-028-captures/07-unknown.png)
8. [Scénario INFEASIBLE](./MES-028-captures/08-infeasible.png)

## 8. Fonctionnalités implémentées et testées

- Domaines de scénarios, comparabilité métier, indicateurs détaillés et explications signées.
- Persistance, lectures keyset, options réelles, historique enrichi et migration réversible 0014.
- Création 202, polling des jobs actifs seulement, retry lié, abandon, comparaison et persistance de l'URL.
- Prévisualisation/application d'un scénario entier ou du reliquat, invalidation des brouillons et aperçus obsolètes, audit et événement `simulation.stale`.
- Restauration confirmée avec nouvelle version et refus non mutant des cas incompatibles.
- Contrôle des droits lecteur et adaptation des consommateurs Web/API/worker.
- ADR [0042](../decisions/0042-scenarios-comparaison.md), spécifications API/APS/planning, plan et lot de recette mis à jour.

## 9. Non vérifié

- CI distante GitHub et revue par un pair : non exécutées à la rédaction de cette preuve locale.
- Validation métier par un utilisateur habilité : non réalisée.
- Second navigateur et parcours MES-029 : non réalisés ; MES-029 n'a pas été commencée.
- Audit complet lecteur d'écran/WCAG : non réalisé ; les captures Chromium ne le démontrent pas.
- Site industriel réel, volumes de production et exploitation : non validés.
- Docker Compose : non vérifié car indisponible ; cela ne remplace pas les contrôles PostgreSQL/CP-SAT réels effectivement exécutés.

## 10. Restant à réaliser et retour arrière

La mission n'est pas déclarée terminée unilatéralement : il reste la revue humaine/métier, la CI distante et les validations d'exploitation ci-dessus. La prochaine mission reste bloquée tant que les critères obligatoires de revue ne sont pas levés.

Retour arrière applicatif : revert du commit de code `b4fead196ed820c6e6311c683c8e8d75348bcd9d` sur une branche de correctif, après sauvegarde. Retour arrière de schéma : exécuter le down `0014_scenarios_lecture.down.sql` seulement après avoir retiré les consommateurs 0014 ; il retire uniquement les deux grants ajoutés à `lecteur`. Les versions de plan et l'historique métier ne doivent pas être supprimés pour revenir en arrière.

Risques résiduels : comportement à valider sur des données et volumes industriels réels, accessibilité à auditer avec les outils et utilisateurs concernés, et résultats de la CI distante encore inconnus.
