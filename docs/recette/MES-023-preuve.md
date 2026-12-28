# MES-023 · Preuve PRI-02 — Priorités, stabilité et objectifs explicables

**Statut demandé** · en revue technique. Les critères PRI-02 du cas MICRO sont implémentés et exécutés avec CP-SAT, PostgreSQL et les routes Next réelles. La mission n'est **pas déclarée terminée unilatéralement** : la CI du candidat intégré, la revue humaine et la calibration atelier restent à obtenir. Ces preuves ne valent ni validation métier signée, ni mesure ATELIER/CALCUL/VOLUME, ni autorisation d'exploitation. Aucune mission suivante n'a été commencée.

## Identification et environnement

- **Mission / cas / exigence** : [MES-023](../missions/MES-023.md) / PRI-02 — les urgences respectent les protections et chaque compromis est quantifiable.
- **Commit de départ** : `eb9b12b1b0bb6af18b81209c6f2bc241b31f20b1` (`main`, intégration de MES-022).
- **Branche** : `vibe/mes-023-priorites-ef2637`.
- **Commit de code testé** : `2b268fa0aa952c471f46f2927c19776dd80c8216`. Les commandes ci-dessous ont été exécutées sur son arbre de code ; seul ce rapport et ses index documentaires sont modifiés ensuite.
- **Commit de preuve** : ce fichier est livré dans un commit documentaire distinct ; la tête finale et le lien de CI sont consignés dans la description de la PR.
- **Version intégrée / CI distante** : non disponible au moment de la recette locale. Le lien de CI devra être ajouté à la PR après exécution.
- **Exécution** : 2026-12-28, Node.js 22.24.0, pnpm 12.23.0, Next.js 16.5.3, PostgreSQL 17.12, Python 3.12.14 et OR-Tools 9.15.6755.
- **Jeu** : MICRO avec oracles manuels et UUID fictifs. Origine `2027-01-11T08:00:00Z` pour le solveur, `2027-01-11T07:00:00Z` pour les fixtures PostgreSQL, fuseau UTC, graine 42, un fil, budget global de 10 s et budgets déterministes explicites pour les interruptions.
- **Isolation** : cluster PostgreSQL jetable sur `127.0.0.1:55432`, base `mespa`, environnement Python `/tmp/mespa-mes023-venv`. Le scénario SNP-02 utilise uniquement une boucle locale Next. Aucun tunnel, listener public, déploiement ou secret n'est utilisé.

## Préparation, reproduction et nettoyage isolé

```sh
corepack pnpm install --frozen-lockfile
python3 -m venv /tmp/mespa-mes023-venv
/tmp/mespa-mes023-venv/bin/pip install -r solver/prototype/requirements.txt
/usr/lib/postgresql/17/bin/pg_ctl -D /tmp/mespa-mes023-pg \
  -o '-h 127.0.0.1 -p 55432 -k /tmp' start
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa node scripts/migrate.mjs up
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa node scripts/migrate.mjs status
corepack pnpm -r --filter './packages/**' --if-present build
```

Les migrations `0001` à `0011` sont appliquées. Les commandes de test utilisent :

```sh
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa
MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python
NEXT_TELEMETRY_DISABLED=1
```

Le nettoyage isolé exécuté après les contrôles, avec arrêt confirmé par `pg_ctl`, est :

```sh
/usr/lib/postgresql/17/bin/pg_ctl -D /tmp/mespa-mes023-pg stop
```

### Défauts reproduits avant correction

Sur le code de départ, avec les scénarios ajoutés sans les corrections applicatives :

- **Python** : le cas à un slot plaçait `B-ANCIEN=true` et `A-URGENT=false` ; la sortie ne contenait ni `objective` ni `levelReached`.
- **Worker** : le segment commençant à 23:59:59 recevait `fixedRequired=false` au lieu de `true`, et l'OF à urgence expirée n'avait aucune projection `orders` explicable.
- **Domaine** : le poids uniforme historique ne permettait pas d'inverser indépendamment urgence et ancienneté. Les valeurs attendues après correction sont 5125/1225, pas 5/1.
- **Objectifs** : une première version de recette additionnait le score de priorité au nombre d'OF incomplets et affichait `1225` pour un seul OF. Le niveau est désormais un compte non pondéré et affiche `1` ; le score reste utilisé pour le retard pondéré et les explications.

Ces constats proviennent d'exécutions avant/après, pas uniquement de la lecture du code.

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après | État | Preuve reproductible |
|---|---|---|---|---|---|
| Deux profils inversés | L’urgent puis l’ancien gagne selon le profil, avec version et explication | B-ANCIEN placé, pas d’objectifs | Profil 1 : urgent 5125 rang 1 placé ; profil 2 : ancien 5125 rang 1 placé ; autres scores 1225 | Réussi | [`scripts/pri-02.test.mjs`](../../scripts/pri-02.test.mjs), test 1 |
| Urgence expirée | Expirée documentée mais inactive, ancien premier | OF absent des explications | `declared:true`, `active:false`, `expired:true`, ancien placé | Réussi | Même script, test 2 ; [`pri-02.test.ts`](../../packages/domain/test/pri-02.test.ts) |
| Bornes 24/72 h | 86399 gelée, 86400 limitée, 259199 limitée, 259200 libre | Segment à 86399 non fixe | Quatre classes et segment traversant 86300–90000 conservés ; nouvelle affectation commence à 86400 | Réussi | Même script, test 3 ; tests Python et domaine |
| Bornes 12/48 h | 43199 gelée, 43200 limitée, 172799 limitée, 172800 libre | Non recetté | Mêmes transitions et références conservées | Réussi | Même script, test 3 ; `test_seuils_12_h_48_h` |
| Entrée dans le gel | Translation refusée, engagement antérieur inchangé | Contrôle delta incomplet | `FROZEN_WINDOW` ; affectation initiale explicite distincte conservée | Réussi | [`planning.test.ts`](../../packages/domain/test/planning.test.ts), HOR-01 ; vérificateur PRI-02 |
| Encours et verrou | Aucun déplacement par une urgence | Préférence possible | Encours/verrou à 0–3600, urgent à 3600 ; après départ web, `LOCK_CONFLICT` et segment inchangé | Réussi | Script PRI-02 test 4 ; [`gammes.test.ts`](../../apps/web/test/gammes.test.ts) |
| Verrou en maintenance | Conflit dur sans déverrouiller ni effacer | Reservation potentiellement perdue | `LOCK_CONFLICT`, réservation 0–3600 conservée, plan incomplet | Réussi | Script PRI-02 test 4 |
| Stabilité à retard égal | Préférer le plan stable et chiffrer un changement de slot | Pénalité absente | Plan stable conservé ; changement de slot coûte `1 + 10 + 0 = 11` | Réussi | [`priorities.test.ts`](../../solver/adapter/test/priorities.test.ts) ; tests Python |
| Interruption avec solution | Meilleure solution vérifiée sans optimalité globale | Statut global trompeur | 7 segments, premières passes `OPTIMAL`, dernière `FEASIBLE`, global `FEASIBLE`, borne présente | Réussi | Adaptateur PRI-02 et `test_interruption_avec_solution…` |
| Interruption sans solution | `UNKNOWN`, niveau 0, aucune valeur inventée | Valeurs artificielles possibles | Aucun segment, `levelReached=0`, toutes les valeurs nulles | Réussi | Mêmes suites |
| Reproductibilité | Deux exécutions identiques sur le métier | Non démontré pour PRI-02 | Segments, états et objectifs identiques ; rejeu du script sans mutation de l’entrée | Réussi | Script PRI-02 test 1 ; test Python dédié ; OPT-02 historique |
| Publication PostgreSQL | Version parentée, immuable, audit, rejeu et base obsolète | Pas de service de publication | Version 2, rejeu identique, `VERSION_STALE`, triggers update/delete, un audit ; brouillon et empreinte inchangés | Réussi | [`profils.test.ts`](../../packages/persistence/test/profils.test.ts) |
| Concurrence et droits | Une seule version, refus sans mutation | Non démontré | Une publication réussit sur deux, une est rejetée ; ordonnanceur HTTP 403 sans nouvelle ligne | Réussi | Tests persistence et [`simulations.test.ts`](../../apps/web/test/simulations.test.ts) |
| Aperçu HTTP de deux OF réels | Inverser le gagnant sans écrire | Pas de route | 200 avec profil 1 puis candidat inversé, `profileId:null`, aucun `simulation_input` ajouté ; corps >64 Kio refusé 422 | Réussi | Test web PRI-02 et service persistence |
| Migration 0011 | `down/up` sur base avec données | Colonnes, droits et triggers absents | 14 profils, 3 entrées, 3 simulations conservés ; permissions `2 → 0 → 2`, triggers `2 → 0 → 2` | Réussi | Commandes de migration ci-dessous |
| Anciens parcours | Pas de régression OPT/HUM/SNP/GAM | Socle historique | OPT-04 3/3, HUM-02 1/1, SNP-02 1/1, suite commune 249 Vitest + 9 Node | Réussi | Scripts et contrôles communs ci-dessous |

**Aucun cas PRI-02 n'est ignoré dans les exécutions finales.** Des exécutions préliminaires sans `DATABASE_URL` ont ignoré des tests PostgreSQL ; elles ne sont pas comptées comme preuve.

## Deux profils fictifs et arbitrage chiffré

Les définitions sont construites par `initialSchedulingProfile('PROFIL-PRI-02')`, persistées dans le test PostgreSQL et reproduites dans le MICRO solveur. Pour isoler l'arbitrage sur un slot unique, ces deux fixtures MICRO utilisent `frozenUntilSeconds=0` et `limitedUntilSeconds=1`. Le profil initial métier 24/72 h est validé séparément dans les contrats et dans tous les cas de bornes.

| Élément | Profil 1, version 1 | Profil 2, version 2 |
|---|---|---|
| Rang 3 | `urgency`, poids 10, activé | `seniority`, poids 10, activé |
| Rang 4 | `latenessRisk`, poids 5, activé | `latenessRisk`, poids 5, activé |
| Rang 5 | `dueDate`, poids 2, activé | `dueDate`, poids 2, activé |
| Rang 6 | `seniority`, poids 1, activé | `urgency`, poids 1, activé |
| Rangs 1/2 | `started`/`locked`, poids 0, toujours activés | Identiques |
| Objectifs | Cinq niveaux, poids 1, ordre métier fixe | Identiques |

Les deux OF ont une opération de 3600 s, un seul slot et un horizon de 3600 s. L'OF urgent est créé à la référence avec une urgence valide ; l'autre est créé 86400 s plus tôt. Les deux échéances sont à 3600 s.

| Profil | OF | Score | Rang départ | Rang optimisé | Placé | Écart à la référence |
|---|---|---:|---:|---:|---|---:|
| 1 | Urgent | 5125 | 1 | 1 | oui | 0 s |
| 1 | Ancien | 1225 | 2 | 2 | non | non calculable |
| 2 | Ancien | 5125 | 1 | 1 | oui | 0 s |
| 2 | Urgent | 1225 | 2 | 2 | non | non calculable |

Pour chaque profil, les passes d'OF incomplets valent `[0, 1]` : zéro dans la classe gagnante (`urgency` puis `seniority`) et un dans `latenessRisk`. Les valeurs et références des autres niveaux sont : retard pondéré `0/0 s`, mouvements limités `0/0`, réglages `0/0 s`, makespan `3600/3600 s`. Les indicateurs finaux comptent un OF incomplet, zéro seconde de retard et un makespan de 3600 s.

**Gain par rapport à la référence** : `0` OF complet supplémentaire et `0` seconde de retard évitée à chaque niveau dans ce MICRO, car `value == referenceValue`. La référence déterministe est déjà optimale sur ce cas ; aucun gain n'est inventé. Le cas de changement de slot démontre séparément une pénalité de 11, et les cas d'interruption démontrent la différence entre solution réalisable et preuve globale.

## Commandes et résultats ciblés

Depuis la racine, avec les variables d'environnement ci-dessus :

```sh
corepack pnpm --filter @mespa/domain test
corepack pnpm --filter @mespa/contracts test
MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python corepack pnpm --filter @mespa/solver-adapter test
cd solver/prototype && /tmp/mespa-mes023-venv/bin/python -m unittest discover -s tests
cd ../..
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python corepack pnpm --filter @mespa/worker test
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa corepack pnpm --filter @mespa/persistence exec vitest run test/profils.test.ts
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa corepack pnpm --filter @mespa/web exec vitest run test/simulations.test.ts test/gammes.test.ts
MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python node --test scripts/pri-02.test.mjs
node --test scripts/opt-04.test.mjs
MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python node --test scripts/hum-02.test.mjs
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python node --test scripts/snp-02.test.mjs
```

Résultats observés sur l'arbre de code testé :

- application **20/20**, contrats **26/26**, domaine **93/93** dont PRI-02 **7/7**, persistence **43/43** dont profils **4/4** ;
- adaptateur **26/26** dont PRI-02 **5/5**, web **11/11**, worker **30/30** avec PostgreSQL et CP-SAT réels ;
- Python **35/35**, `OK`, dont les scénarios PRI-02 et leurs sous-cas ;
- scénario intégré PRI-02 **4/4**, OPT-04 **3/3**, HUM-02 **1/1**, SNP-02 **1/1**, tous sans test ignoré ;
- suite commune `pnpm test` : **249 tests Vitest** et **9/9 tests Node**, aucun skip affiché.

## Contrôles communs

```sh
corepack pnpm lint
corepack pnpm typecheck
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python NEXT_TELEMETRY_DISABLED=1 corepack pnpm test
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa MESPA_PYTHON=/tmp/mespa-mes023-venv/bin/python NEXT_TELEMETRY_DISABLED=1 corepack pnpm build
node scripts/check.mjs
node --test scripts/recette.test.mjs
git diff --check
git diff --cached --check
```

ESLint, le typecheck strict de tous les paquets et les builds du worker et de Next.js réussissent. Next liste bien `/api/v1/sections/[id]/profiles` et `/api/v1/sections/[id]/profiles/preview`. `node scripts/check.mjs` vérifie **59 documents, 298 liens locaux, 31 tâches et 39 cas** ; `node --test scripts/recette.test.mjs` réussit **5/5** et `git diff --check` réussit. Le diff indexé est vérifié avant chaque commit.

Deux régressions ont été détectées par ces contrôles puis corrigées sans assouplir les règles : le contexte web utilisait encore les zones constantes au lieu du profil persisté, et une fixture HUM-02 conservait un profil vide. GAM-02 déplaçait aussi un encours ; le test conserve désormais un déplacement ordinaire avec profil 0/1 s, puis vérifie le refus `LOCK_CONFLICT` après départ et l'absence de mutation.

## Migration et retour arrière

Commandes exécutées sur le cluster jetable contenant déjà des profils, brouillons et résultats :

```sh
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa node scripts/migrate.mjs down
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa node scripts/migrate.mjs status
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa node scripts/migrate.mjs up
DATABASE_URL=postgresql://appuser@127.0.0.1:55432/mespa node scripts/migrate.mjs status
```

Observé : `0011` passe de appliquée à en attente puis appliquée. Les compteurs avant/après sont `profiles=14`, `inputs=3`, `simulations=3`, `permissions=2`, et les deux triggers sont présents après `up`.

Le `down` supprime les métadonnées de publication ajoutées par `0011` ; le `up` suivant ne les reconstruit pas. La conservation des compteurs ne signifie donc pas conservation de ces métadonnées. Hors recette isolée, le retour arrière exige inventaire, suspension des écritures et sauvegarde/restauration appropriée. Le retour applicatif ne réactive ni poids uniforme, ni déplacement d'encours, ni création automatique dans le gel.

## Contrôles complémentaires et limites

- **Droits et périmètre** : lecture pour les rôles autorisés, publication administrateur seulement dans le socle initial, refus ordonnanceur sans mutation, périmètre de section contrôlé par le service.
- **Versions et concurrence** : parent, auteur, date, motif, reçu d'idempotence, obsolescence 412, sérialisable et trigger d'immuabilité couverts. Un seul côté de la concurrence publie.
- **Ancien format** : les anciennes photographies restent lisibles ; la validation d'une nouvelle exécution v2 refuse un profil incomplet. Les fixtures de test ont été rendues explicites plutôt que de retrouver un repli implicite.
- **Vérification** : Python et Node recalculent objectifs, indicateurs, pénalités et explications. La portée reste `supported-constraints` ; la vérification complète contre la photographie originale reste MES-024.
- **Engagement** : `engagementAllowed` reste `false`. Aucun engagement industriel ou de production n'a été tenté.
- **Preuve métier et exploitation** : non réalisées. Aucun essai ATELIER/CALCUL/VOLUME, mesure de charge, recette navigateur ou décision de pilote n'est revendiqué. Les routes Next ont été exercées directement avec `NextRequest` et PostgreSQL, pas dans deux navigateurs.

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées localement

Profils immuables et publication conditionnelle ; droits, audit, idempotence, concurrence et aperçu sans mutation ; scores et classes configurables ; urgence expirée ; références actives et zones 24/72 h puis 12/48 h ; protection des encours, verrous et maintenances ; compte non pondéré des OF incomplets, retard pondéré, pénalités de stabilité, réglages et makespan ; passes lexicographiques sous budget global ; statuts `OPTIMAL`/`FEASIBLE`/`UNKNOWN`, bornes, écarts, niveau et temps ; explications par OF et par opération ; double vérification Python/Node ; migration `0011`, routes et OpenAPI ; consommateur web avec zones persistées ; tests de non-régression et présent rapport.

### Non vérifiées

- CI distante sur le candidat intégré et revue humaine.
- Calibration et signature métier des poids, du plafonnement à 1 000 000, des coûts 1/10/secondes et des seuils par l'atelier.
- Comportement et temps de calcul sur ATELIER, CALCUL, VOLUME, les multiples sections et les grands nombres de classes.
- Reproduction bit à bit après interruption temporelle en exploitation ; seule la reproductibilité métier à budget déterministe est testée.
- Vérification indépendante complète de toutes les contraintes de la photographie originale, attribuée à MES-024.
- Validation navigateur, exploitation et décision de pilote.

### Restant à réaliser

Aucun critère PRI-02 local connu ne reste sans implémentation ou sans exécution dans ce rapport. La clôture intégrée attend la CI et la revue humaine ; la validation atelier reste un prérequis d'exploitation. MES-024 doit réaliser la vérification originale complète et MES-028 intégrera le paramétrage dans l'interface de comparaison. L'engagement industriel reste interdit. Ces missions n'ont pas été commencées.

## Conclusion

L'essai avant/après démontre l'inversion chiffrée de deux profils, la protection des engagements, les bornes à une seconde, les pénalités de stabilité, les passes lexicographiques et leur interruption, ainsi que la publication PostgreSQL/HTTP sans réécriture des brouillons. Les contrôles locaux sont verts sur le commit identifié. **MES-023 reste en revue** tant que la CI, la revue intégrée et la validation métier ne sont pas disponibles ; aucune exploitation n'est engagée et aucune mission suivante n'est commencée par ce rapport.
