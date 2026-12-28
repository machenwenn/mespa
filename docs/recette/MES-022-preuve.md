# MES-022 · Preuve HUM-02 — Personnel par phase et par plage

**Statut demandé** · en revue technique. Les critères HUM-02 du cas MICRO sont implémentés et exécutés avec CP-SAT, PostgreSQL et les consommateurs réels. La mission n'est **pas déclarée terminée unilatéralement** dans ce rapport : la CI du candidat intégré et la revue humaine restent à obtenir. Ces preuves locales ne valent ni validation métier signée, ni mesure sur profils ATELIER/VOLUME, ni autorisation d'exploitation. Aucune mission suivante n'a été commencée.

## Identification et environnement

- **Mission / cas / exigence** : [MES-022](../missions/MES-022.md) / HUM-02 — les plafonds 8, 5 et 2 restent locaux à chaque plage et à chaque groupe, et les besoins `setup/startup/run` sont conservés sans repli agrégé.
- **Commit de départ** : `89c67187901c9d4fcc0b171944e25f167bdee750` (`main`, intégration de MES-021).
- **Branche** : `vibe/mes-022-personnel-plages-0cb890`.
- **Commit de code testé** : `8567bd97620a11e1c07dfc7f05a0485af10fba66` (`feat(MES-022): planifier le personnel par phase et par plage`). Son arbre est identique à l'arbre ayant passé les contrôles ci-dessous.
- **Commit de preuve** : ce fichier est livré dans un commit documentaire distinct ; le hash de tête finale et le lien de CI sont consignés dans la description de la PR.
- **Exécution** : 2026-12-28, Node.js 22.24.0, pnpm 12.23.0, Next.js 16.5.3, PostgreSQL 17.12, Python 3.12.14, OR-Tools 9.15.6755 et PuLP 3.3.0.
- **Jeu** : MICRO avec oracles manuels, UUID fictifs, origine `2027-01-11T08:00:00Z`, fuseau UTC pour le scénario 8/5/2, graine 42, un fil et budget de 10 s pour HUM-02. Les autres suites utilisent leurs graines et budgets versionnés, de 5 à 30 s.
- **Isolation** : cluster PostgreSQL jetable limité à `127.0.0.1:55432`, serveur Next du scénario SNP-02 limité à `127.0.0.1:3100`, environnement Python dans `/tmp/mespa-mes022-venv`. Aucun tunnel, déploiement ou listener public. Aucun secret n'est consigné.

## Préparation, reproduction et nettoyage

```sh
corepack pnpm install --frozen-lockfile
python3 -m venv /tmp/mespa-mes022-venv
/tmp/mespa-mes022-venv/bin/pip install -r solver/prototype/requirements.txt
/usr/lib/postgresql/17/bin/pg_ctl -D /tmp/mespa-mes022-pg \
  -o '-h 127.0.0.1 -p 55432 -k /tmp' start
DATABASE_URL=… node scripts/migrate.mjs up
DATABASE_URL=… node scripts/migrate.mjs status
```

Les migrations `0001` à `0010` sont appliquées. Les commandes de test utilisent `DATABASE_URL=…`, `MESPA_PYTHON=/tmp/mespa-mes022-venv/bin/python` et, pour Next, `NEXT_TELEMETRY_DISABLED=1`. Le nettoyage isolé est :

```sh
/usr/lib/postgresql/17/bin/pg_ctl -D /tmp/mespa-mes022-pg stop
rm -rf /tmp/mespa-mes022-pg /tmp/mespa-mes022-pg.log
```

### Reproduction avant correction

Sur le code de départ `89c6718`, avec les scénarios de reproduction ajoutés sans les corrections applicatives :

- domaine : **5 échecs sur 6 tests HUM-02** ; le besoin de marche était appliqué au segment entier, les phases absentes n'étaient pas refusées et les violations ne portaient ni groupe ni intervalle ;
- Python : **5 méthodes exécutées, `FAILED (failures=7, errors=2)`** ; les sept tâches du cas 8/5/2 démarraient toutes à 0, le groupe à capacité nulle n'empêchait pas le placement et la reprise après pause était absente ;
- adaptateur : **4 échecs sur 4 tests HUM-02** ; `workforce-phases` était déclaré non pris en charge, les chevauchements étaient acceptés, les deux réglages commençaient à 0 au lieu de 0/900 et la surconsommation injectée n'était pas détectée comme `WORKFORCE_CAPACITY`.

Ces résultats démontrent le défaut sur les cheminements réels du domaine, du processus CP-SAT et de l'adaptateur ; ils ne sont pas déduits uniquement de la lecture du code.

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après | État | Preuve reproductible |
|---|---|---|---|---|---|
| Trois tâches, deux personnes | Deux départs à 6 h, troisième à 7 h | Trois départs à 6 h | Départs triés `[21600, 21600, 25200]`, `OPTIMAL` | Réussi | [`test_workforce.py`](../../solver/prototype/tests/test_workforce.py), `test_trois_taches_deux_personnes` |
| Capacités 8/5/2 | Demande ≤ capacité sur chaque intervalle élémentaire | Maximum global, sept départs à 0 | Départs `[0,0,0,0,3600,3600,7200]`, pic 8, déficits nuls | Réussi | [`scripts/hum-02.test.mjs`](../../scripts/hum-02.test.mjs) |
| Trois personnes, opération continue | Ne traverse pas la plage à deux ; attend la plage à huit | Traversée autorisée | Début `10800`, segment unique `[10800,18000[` | Réussi | `test_inconnu_zero_et_interruption_a_une_borne_de_capacite` |
| Trois personnes, opération interruptible | Pause pendant la plage à deux, reprise sans perdre la charge | Charge tronquée | Segments `[0,7200[` et `[10800,12600[`, total 9 000 s | Réussi | Même test Python |
| Réglage puis marche autonome | Second réglage à 900 s si la marche ne mobilise personne | Deux départs à 0 | Départs `[0,900]` | Réussi | [`workforce.test.ts`](../../solver/adapter/test/workforce.test.ts) et test Python |
| Marche avec une personne | Second départ à 3 600 s | Deux départs à 0 | Départs `[0,3600]` | Réussi | Même suite |
| Groupes 2 et 0, tableaux inversés | Seule l'opération utilisant le groupe nul attend ; faisabilité invariante | Opération interdite placée | B placée à 0, A non placée avec `WORKFORCE_CAPACITY` et `poolId=P2`, dans les deux ordres | Réussi | `test_groupes_zero_et_inversion_des_tableaux` |
| Besoin absent, nul, capacité nulle, calendrier incomplet | Quatre états distincts, aucune capacité implicite | Confusion et acceptation implicite | Besoin nul sans consommation ; positif sans calendrier `WORKFORCE_UNKNOWN` ; zéro connu `WORKFORCE_CAPACITY` ; agrégé positif sans phases refusé | Réussi | [`hum-02.test.ts`](../../packages/domain/test/hum-02.test.ts), contrats, worker, adaptateur et Python |
| Réservation externe | Comptée une seule fois dans le cumul et les explications | Non modélisée | Demande 1 engagée sur `[0,3600[`, puis demande 1 non engagée ; opération suivante à 3 600 s | Réussi | Test adaptateur et `test_reservation_externe_comptee_une_seule_fois` |
| Surconsommation d'une seconde | Refus indépendant par Python et Node | Non détectée comme défaut humain | `WORKFORCE_CAPACITY` avec groupe et intervalle | Réussi | Test adaptateur `rejette une surconsommation…` |
| Groupe partagé et calendriers | Même révision, nuit à cheval, exception, adjacence, zéro connu, aucune fuite de section | Lectures séparées et réduction | Deux tests PostgreSQL réussis ; exclusion `23P01`, groupe partagé autorisé et section non autorisée sans fuite | Réussi | [`personnel.test.ts`](../../packages/persistence/test/personnel.test.ts) |
| Worker persistant | Résultat CP-SAT et explications relus depuis PostgreSQL | Contrainte déclarée non prise en charge | Job `SUCCEEDED`, départs `[0,0,3600]`, `OPTIMAL`, `complete:true`, `unsupportedConstraints:[]`, phases et `workforce` persistés | Réussi | [`jobs.test.ts`](../../apps/worker/test/jobs.test.ts), HUM-02 |
| Migration 0010 | `down/up` réversible sur base isolée | Colonnes et exclusion absentes | Compteurs colonnes/contrainte `2|1 → 0|0 → 2|1` ; suite complète rejouée après `up` | Réussi | [`0010_personnel_phases.up.sql`](../../infra/migrations/0010_personnel_phases.up.sql) et `.down.sql` |
| Anciens parcours | Pas de régression OPT/HUM/SNP | Socle historique vert | OPT-04 **3/3**, SNP-02 **1/1**, HUM-01 historique vert après traduction explicite de son contrat en phase `run` | Réussi | [`opt-04.test.mjs`](../../scripts/opt-04.test.mjs), [`snp-02.test.mjs`](../../scripts/snp-02.test.mjs) |

**Aucun cas HUM-02 n'est ignoré dans les exécutions finales.**

## Tableau de capacité attendu et observé

Commande : `MESPA_PYTHON=/tmp/mespa-mes022-venv/bin/python node --test scripts/hum-02.test.mjs` après `pnpm build`.

| Plage relative | Capacité attendue | Capacité observée | Demande attendue | Demande observée | Déjà engagé | Déficit |
|---|---:|---:|---:|---:|---:|---:|
| `[0, 3600[` | 8 | 8 | 8 | 8 | 0 | 0 |
| `[3600, 7200[` | 5 | 5 | 4 | 4 | 0 | 0 |
| `[7200, 10800[` | 2 | 2 | 2 | 2 | 0 | 0 |

Le script vérifie aussi `status=OPTIMAL`, `verified=true`, `complete=true`, `unsupportedConstraints=[]`, le pic 8 et les sept départs. Il imprime les segments avec leurs phases ; le résultat ci-dessus est la sortie réelle du test **1/1**, sans test ignoré.

## Commandes et résultats ciblés

Depuis la racine :

```sh
corepack pnpm --filter @mespa/domain test
MESPA_PYTHON=/tmp/mespa-mes022-venv/bin/python corepack pnpm --filter @mespa/solver-adapter test
cd solver/prototype && /tmp/mespa-mes022-venv/bin/python -m unittest discover -s tests
cd ../..
DATABASE_URL=… MESPA_PYTHON=/tmp/mespa-mes022-venv/bin/python corepack pnpm --filter @mespa/worker test
DATABASE_URL=… corepack pnpm --filter @mespa/persistence test -- test/personnel.test.ts
MESPA_PYTHON=/tmp/mespa-mes022-venv/bin/python node --test scripts/hum-02.test.mjs
node --test scripts/opt-04.test.mjs
DATABASE_URL=… MESPA_PYTHON=/tmp/mespa-mes022-venv/bin/python node --test scripts/snp-02.test.mjs
```

Résultats observés sur l'arbre du commit `8567bd9` :

- domaine : **86/86**, dont **9/9** HUM-02 ;
- adaptateur : **21/21**, dont **6/6** HUM-02 avec processus Python réel ;
- Python : **24/24**, `OK`, dont les scénarios HUM-02 et leurs sous-cas ;
- worker : **26/26**, dont **9/9** tests PostgreSQL et le scénario HUM-02 persistant ;
- persistance : **39/39**, dont **2/2** tests PostgreSQL spécifiques au personnel ;
- scénario intégré HUM-02 : **1/1** ; OPT-04 : **3/3** ; SNP-02 : **1/1**.

Une exécution préliminaire du worker sans `DATABASE_URL` avait ignoré 9 tests par `describe.skipIf`. Elle n'est **pas comptée comme preuve** : toutes les exécutions finales ci-dessus utilisent PostgreSQL et Python réels et ne comptent aucun test ignoré.

## Contrôles communs

```sh
corepack pnpm lint
corepack pnpm typecheck
DATABASE_URL=… MESPA_PYTHON=… NEXT_TELEMETRY_DISABLED=1 corepack pnpm test
DATABASE_URL=… MESPA_PYTHON=… NEXT_TELEMETRY_DISABLED=1 corepack pnpm build
node scripts/check.mjs
node --test scripts/recette.test.mjs
git diff --check
git diff --cached --check
```

Résultats sur le commit de code :

- **223 tests Vitest réussis** : application 20, contrats 22, domaine 86, persistance 39, adaptateur 21, web 9 et worker 26 ;
- **9/9 tests Node** dans `pnpm test` (`recette` et `gen-01`), **0 test ignoré** ;
- ESLint, typecheck strict et builds de tous les paquets, du worker et de Next.js réussis ;
- `git diff --check` et `git diff --cached --check` réussis avant le commit de code ;
- après ajout de ce rapport, `node scripts/check.mjs` réussit : **57 documents, 278 liens locaux, 31 tâches et 39 cas vérifiés** ;
- `node --test scripts/recette.test.mjs` réussit : **5/5**, sans test ignoré.

Une première exécution complète a détecté un adaptateur HUM-01 historique qui construisait encore un besoin agrégé : **1 échec**. Sa frontière a été corrigée pour traduire explicitement l'ancien contrat en phase `run` de la durée réelle, sans rouvrir de repli dans le domaine ou le format industriel. Toutes les commandes de la suite complète ont alors été rejouées avec les résultats verts ci-dessus.

## Migration et retour arrière

Sur le cluster jetable, les commandes `node scripts/migrate.mjs down`, `status`, `up`, `status` ont été exécutées avec une lecture SQL des colonnes et de la contrainte à chaque étape :

```text
avant  : phases_columns=2, staffing_exclusion=1, 0010 appliquée
 down  : phases_columns=0, staffing_exclusion=0, 0010 en attente
  up   : phases_columns=2, staffing_exclusion=1, 0010 appliquée
```

Le `down` supprime les phases et l'exclusion anti-chevauchement : il ne doit être utilisé qu'après inventaire des données et suspension des écritures. Le retour applicatif suspend les calculs affectés et conserve les photographies et le dernier plan validé en lecture ; il ne réactive ni maximum global ni modèle agrégé.

## Contrôles complémentaires et limites

- **Droits et périmètre** : les suites application/web/persistence passent ; le groupe partagé est limité à sa section propriétaire ou aux sections autorisées. Le test spécifique vérifie l'absence de fuite vers une section non autorisée.
- **Refus et non-mutation** : capacités négatives ou fractionnaires, chevauchements, phases absentes/incohérentes, reste `unallocated` avec besoin positif et surconsommation sont refusés. Les suites de version, idempotence, concurrence et audit existantes passent.
- **Vérification** : Python et Node recalculent les projections depuis les entrées. La portée demeure `supported-constraints` ; la vérification complète contre la photographie originale reste MES-024.
- **Engagement** : `engagementAllowed` reste `false`. MES-023 et MES-024 restent obligatoires avant tout engagement industriel ; aucun engagement de production n'a été tenté.
- **Preuve métier et exploitation** : non réalisées. Aucun essai ATELIER/VOLUME, mesure de charge, recette navigateur ou décision de pilote n'est revendiqué.

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées

Besoins anonymes par phase et groupe ; capacités locales et calendriers UTC `[début,fin[` ; distinction absence/zéro/inconnu ; intervalles optionnels CP-SAT et cumulative par groupe ; opérations continues et interruptibles ; réservations comptées une seule fois ; projections pic/demande/engagé/disponibilité/déficit/binding ; double vérification Python/Node ; absence de repli agrégé ; propagation des phases dans worker, web, contrats, commandes manuelles, recomposition, historique et persistance ; migration `0010` ; tests de non-régression et scénarios exécutables ; documentation et ADR 0036.

### Non vérifiées

- CI distante et revue humaine du candidat intégré.
- Comportement et temps de calcul sur ATELIER, CALCUL, VOLUME et les grands nombres de groupes/phases.
- Validation métier signée, exploitation et recette navigateur.
- Vérification indépendante complète de toutes les contraintes originales, attribuée à MES-024.

### Restant à réaliser

MES-023 doit traiter les profils et arbitrages, MES-024 la vérification originale complète et l'engagement industriel reste interdit à ce jalon. Ces missions n'ont pas été commencées. La prochaine mission ne pourra être envisagée qu'après revue et intégration de MES-022.

## Conclusion

L'essai avant/après démontre que les capacités 8, 5 et 2 sont désormais appliquées localement par groupe et que les besoins par phase traversent le worker, CP-SAT, les explications, le domaine et PostgreSQL sans substitution de données. Les critères HUM-02 locaux et les contrôles communs sont exécutés et verts sur le commit identifié. **MES-022 reste en revue** tant que la CI et la revue intégrée ne sont pas disponibles ; aucune exploitation n'est engagée et aucune mission suivante n'est commencée par ce rapport.
