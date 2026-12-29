# MES-030 · PERF-02 et OPS-02 · preuve technique

- **Exigence** : mesurer les parcours réels de charge et démontrer une reprise physique isolée, sans substituer de données ni masquer les écarts.
- **Statut** : **PERF-02 échoué et matrice incomplète ; OPS-02 réussi sur l’environnement jetable local. Mission ouverte sur les chemins critiques non mesurés ; passage au pilote suspendu.**
- **Commit de départ** : `44208f4d7184fdd7532103a14db895b21def27f8` (`main`).
- **Commit des mesures PERF-02** : `9f09086fb6634abb19ea1d6165a0a9e1f265f7b7`.
- **Commit de la reprise OPS-02 finale** : `93d997dac98856823880010ef9ef8da7c3e5f28f`.
- **Commit applicatif et outillage à intégrer** : `bf3928b57acd99334154f0eb198fa4e27511e6e8` ; les commits intermédiaires ne modifient que les outils OPS-02 puis la présentation de l’agrégat, pas les parcours mesurés.
- **Commit de preuve** : commit documentaire distinct portant ce rapport et les artefacts expurgés ; son SHA est indiqué dans la PR.
- **Date d’exécution** : 2026-12-29, heures UTC consignées dans chaque rapport.

## Environnement et préparation

| Composant | Version ou valeur mesurée |
|---|---|
| Node.js / pnpm | `v22.24.0` / `12.23.0` |
| PostgreSQL | `17.12 (Debian 17.12-0+deb13u1)`, instances loopback distinctes |
| Python / OR-Tools | `3.12.16` / `9.15.6755`, processus CP-SAT réel |
| Navigateur | Chromium `161.0.8219.4`, Playwright `1.66.1` |
| CPU | `INTEL(R) XEON(R) PLATINUM 8581C CPU @ 2.30GHz`, 5 cœurs visibles, cgroup `400000 100000` |
| Mémoire | total `6359326720` octets ; cgroup `4236247040` octets |
| Disque | blocs de 4096 octets ; espace disponible consigné dans chaque rapport brut |
| Hôte client / réseau / limites conteneur | non déclarés ; `referenceHardware: false` |
| Graine / origine / fuseau | `42` / `2027-01-11T00:00:00.000Z` / `Europe/Paris` |
| Migrations | `0001` à `0016_mesures_performance` ; 0016 séparément en up/down/up |
| ATELIER | 2 sections, 12 ressources, 100 OF, 500 opérations et segments, 15 verrous ; 250 opérations par section |
| CALCUL | 250 OF, 1 000 opérations et segments, 12 ressources ; plan initial CP-SAT complet et accepté |
| VUE / VOLUME | préparations complètes non abouties ; aucune mesure de substitution |

Les URLs d’administration, mots de passe, cookies et secrets de session sont injectés depuis un fichier local mode `600`, jamais archivé. Next.js, les workers, PostgreSQL et Chromium sont uniquement loopback. Les campagnes créent des bases `mespa_perf02_*`, les migrent, puis arrêtent leurs processus et suppriment ces bases dans le cas normal. Aucune sauvegarde n’est publiée.

Commandes communes, avec les URLs et le Python réel injectés hors Git :

```sh
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm build
DATABASE_URL='<BASE_JETABLE_LOOPBACK>' MESPA_PYTHON='<PYTHON_OR_TOOLS>' corepack pnpm test
DATABASE_URL='<BASE_LOOPBACK_MIGRATION>' MESPA_MIGRATION_TEST_ALLOW_RESET=1 corepack pnpm test:migration
cd solver/prototype && '<PYTHON_OR_TOOLS>' -m unittest discover -s tests
node scripts/check.mjs
node --test scripts/recette.test.mjs
git diff --check
```

## Commandes PERF-02 exécutées

Préparation commune expurgée :

```sh
export MESPA_PERF_ADMIN_DATABASE_URL='<URL_ADMIN_POSTGRESQL_LOOPBACK_HORS_DEPOT>'
export MESPA_PERF_APPROVAL='CHARGE_ISOLE_AUTORISEE'
export MESPA_PYTHON='<PYTHON_OR_TOOLS>'
export MESPA_TEST_COMMIT='9f09086fb6634abb19ea1d6165a0a9e1f265f7b7'
export NEXT_TELEMETRY_DISABLED=1
```

```sh
node scripts/perf-02-campaign.mjs --profile ATELIER --variant normal --section-key A --metrics plan-read,local-gesture,validated-move --iterations 30 --warmups 3 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-campaign.mjs --profile ATELIER --variant normal --section-key B --metrics plan-read,local-gesture,validated-move --iterations 30 --warmups 3 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-campaign.mjs --profile ATELIER --variant sature --section-key A --metrics plan-read,local-gesture,validated-move --iterations 30 --warmups 3 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-campaign.mjs --profile ATELIER --variant sature --section-key B --metrics plan-read,local-gesture,validated-move --iterations 30 --warmups 3 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-campaign.mjs --profile ATELIER --variant normal --section-key A --sessions 2 --metrics plan-read,local-gesture,validated-move --iterations 30 --warmups 3 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-campaign.mjs --profile ATELIER --variant normal --section-key A --sessions 2 --concurrent --metrics plan-read,local-gesture,validated-move --iterations 30 --warmups 3 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-campaign.mjs --profile CALCUL --variant normal --metrics plan-read,validated-move,calculate-1000 --iterations 30 --calculate-iterations 20 --warmups 3 --initial-budget-seconds 120 --time-budget-seconds 60 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-campaign.mjs --profile CALCUL --variant sature --metrics plan-read,validated-move,calculate-1000 --iterations 30 --calculate-iterations 20 --warmups 3 --initial-budget-seconds 120 --time-budget-seconds 60 --report-dir /tmp/mespa-perf02-final-9f09086
node scripts/perf-02-aggregate.mjs --report-dir /tmp/mespa-perf02-final-9f09086 --output-dir /tmp/mespa-perf02-final-9f09086
```

Chaque série courte comporte trois échauffements et 30 mesures ; chaque calcul comporte trois échauffements et 20 mesures demandées. Le rang p95 est `ceil(0,95 × n)`. Le tableau ci-dessous note `n/essais` : les échauffements sont inclus dans les essais et les erreurs. Les rapports individuels restent volontairement stricts sur les cinq séries ; l’agrégat évalue seulement les cellules applicables, sans sélectionner une exécution favorable.

## Défauts reproduits et résultats après correction

| Cas | Observé avant | Observé après | État | Preuves |
|---|---|---|---|---|
| Ancien PERF-01 | Fonctions pures, peu d’échantillons et succès malgré des API absentes | Wrapper vers le parcours HTTP/PostgreSQL/Chromium/worker/CP-SAT ; tout échantillon incomplet ou invalide est défavorable | Outil corrigé, cibles non toutes tenues | [Agrégat](MES-030-rapports/perf-02-aggregate-9f09086fb663.md) |
| CALCUL avant corrections | Lecture p95 `672,79 ms` ; déplacement `0/30` avec 33 erreurs dont `SETUP_CONFLICT` ; calcul `0/20` avec 23 erreurs, dont horodatage non entier | Lecture normale p95 `749,08 ms` toujours hors cible ; déplacement `30/30`, p95 `894,82 ms`, zéro conflit ; calcul `0/20` avec 23 timeouts, sans erreur d’horodatage | Défauts fonctionnels corrigés, objectifs de charge non tenus | [Avant](MES-030-rapports/diagnostics/calcul-avant-44208f4d7184-summary.md) · [Après](MES-030-rapports/b5360a075219/calcul-normal-9f09086fb663-summary.md) |
| Gantt et geste local | Diagnostic initial avec `domSegments: 0` et attente de 30 s | Positionnement sur segments réels, échec rapide et compteurs si aucun segment visible ; séries finales de 30 mesures | Mesure rendue exploitable, dépassements conservés | [Test du scénario](../../scripts/perf-02.test.mjs) · [Exemple final](MES-030-rapports/947b66f820cd/atelier-normal-9f09086fb663-summary.md) |
| Retour applicatif OPS-02 | Ancien verdict `réussi` avec `planVersion: 0` et sans contrôle de segments | Sélection d’une section avec plan actif ; version `12`, 8 segments, historique identique | Corrigé et prouvé | [Avant](MES-030-rapports/diagnostics/ops02-avant-retour-projection-44208f4d7184.json) · [Après](MES-030-rapports/ops02-physical-93d997dac988.json) |
| Couverture WAL | Segments requis et de couverture identiques (`53`/`53`), alors que le verdict affichait `réussi` | Messages techniques dans deux segments non vides ; couverture `6D`, marqueur `6E`, `coverageSegmentDistinct: true` | Corrigé et prouvé | [Avant](MES-030-rapports/diagnostics/ops02-avant-couverture-distincte-9f09086fb663.json) · [Après](MES-030-rapports/ops02-physical-93d997dac988.json) |
| Job restauré transitoire | Une exécution sur `2872bb1` termine le job `FAILED` et reste `suspendu` ; sa cause n’a pas été conservée | Rapport enrichi de `attempt` et `last_error` ; exécution finale `SUCCEEDED`, tentative 2, `last_error: null` | Succès final prouvé, cause du transitoire non affirmée | [Échec conservé](MES-030-rapports/diagnostics/ops02-job-transitoire-2872bb1e3fd2.json) · [Succès final](MES-030-rapports/ops02-physical-93d997dac988.json) |

## Résultats PERF-02 sur le commit `9f09086`

### Index des exécutions

| Exécution | Configuration | Rapports |
|---|---|---|
| `947b66f820cd` | ATELIER normal, section A, une session | [brut](MES-030-rapports/947b66f820cd/atelier-normal-9f09086fb663-raw.json) · [synthèse](MES-030-rapports/947b66f820cd/atelier-normal-9f09086fb663-summary.md) · [campagne](MES-030-rapports/947b66f820cd/campaign-atelier-normal-9f09086fb663.json) |
| `6fe7dd6e937e` | ATELIER normal, section B, une session | [brut](MES-030-rapports/6fe7dd6e937e/atelier-normal-9f09086fb663-raw.json) · [synthèse](MES-030-rapports/6fe7dd6e937e/atelier-normal-9f09086fb663-summary.md) · [campagne](MES-030-rapports/6fe7dd6e937e/campaign-atelier-normal-9f09086fb663.json) |
| `1f117c17f1eb` | ATELIER saturé, section A, une session | [brut](MES-030-rapports/1f117c17f1eb/atelier-sature-9f09086fb663-raw.json) · [synthèse](MES-030-rapports/1f117c17f1eb/atelier-sature-9f09086fb663-summary.md) · [campagne](MES-030-rapports/1f117c17f1eb/campaign-atelier-sature-9f09086fb663.json) |
| `2bf414a1ea67` | ATELIER saturé, section B, une session | [brut](MES-030-rapports/2bf414a1ea67/atelier-sature-9f09086fb663-raw.json) · [synthèse](MES-030-rapports/2bf414a1ea67/atelier-sature-9f09086fb663-summary.md) · [campagne](MES-030-rapports/2bf414a1ea67/campaign-atelier-sature-9f09086fb663.json) |
| `53c2110f9b7d` | ATELIER normal, section A, deux sessions séquentielles | [s0](MES-030-rapports/53c2110f9b7d/atelier-normal-9f09086fb663-s0-summary.md) · [s1](MES-030-rapports/53c2110f9b7d/atelier-normal-9f09086fb663-s1-summary.md) · [campagne](MES-030-rapports/53c2110f9b7d/campaign-atelier-normal-9f09086fb663.json) |
| `c95af8ab2da2` | ATELIER normal, section A, deux sessions concurrentes | [s0](MES-030-rapports/c95af8ab2da2/atelier-normal-9f09086fb663-s0-summary.md) · [s1](MES-030-rapports/c95af8ab2da2/atelier-normal-9f09086fb663-s1-summary.md) · [campagne](MES-030-rapports/c95af8ab2da2/campaign-atelier-normal-9f09086fb663.json) |
| `b5360a075219` | CALCUL normal, une session | [brut](MES-030-rapports/b5360a075219/calcul-normal-9f09086fb663-raw.json) · [synthèse](MES-030-rapports/b5360a075219/calcul-normal-9f09086fb663-summary.md) · [campagne](MES-030-rapports/b5360a075219/campaign-calcul-normal-9f09086fb663.json) |
| `ba5a84844cbb` | CALCUL saturé, une session | [brut](MES-030-rapports/ba5a84844cbb/calcul-sature-9f09086fb663-raw.json) · [synthèse](MES-030-rapports/ba5a84844cbb/calcul-sature-9f09086fb663-summary.md) · [campagne](MES-030-rapports/ba5a84844cbb/campaign-calcul-sature-9f09086fb663.json) |

### Mesures brutes synthétisées

| Exécution | Profil / variante | Section | Sessions | Mesure | n/essais | p50 ms | p95 ms | Max ms | Écart-type | Erreurs | Timeouts | Conflits | Cible ms | État |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `1f117c17f1eb` | ATELIER/saturé | A | 1/s0 | `plan-read` | 30/33 | 132,77 | 152,18 | 155,49 | 9,24 | 0 | 0 | 0 | 500 | cible tenue |
| `1f117c17f1eb` | ATELIER/saturé | A | 1/s0 | `local-gesture` | 30/33 | 187,97 | 198,88 | 199,14 | 9,67 | 0 | 0 | 0 | 200 | cible tenue |
| `1f117c17f1eb` | ATELIER/saturé | A | 1/s0 | `validated-move` | 30/33 | 189,16 | 228,91 | 236,33 | 19,06 | 0 | 0 | 0 | 1000 | cible tenue |
| `2bf414a1ea67` | ATELIER/saturé | B | 1/s0 | `plan-read` | 30/33 | 137,33 | 160,66 | 164,05 | 8,25 | 0 | 0 | 0 | 500 | cible tenue |
| `2bf414a1ea67` | ATELIER/saturé | B | 1/s0 | `local-gesture` | 30/33 | 181,39 | 194,99 | 207,41 | 9,73 | 0 | 0 | 0 | 200 | cible tenue |
| `2bf414a1ea67` | ATELIER/saturé | B | 1/s0 | `validated-move` | 30/33 | 185,38 | 226,61 | 251,67 | 21,24 | 0 | 0 | 0 | 1000 | cible tenue |
| `53c2110f9b7d` | ATELIER/normal | A | 2/s0 | `plan-read` | 30/33 | 143,74 | 162,44 | 164,41 | 8,99 | 0 | 0 | 0 | 500 | cible tenue |
| `53c2110f9b7d` | ATELIER/normal | A | 2/s0 | `local-gesture` | 30/33 | 189,80 | 208,01 | 274,65 | 18,28 | 0 | 0 | 0 | 200 | cible non tenue |
| `53c2110f9b7d` | ATELIER/normal | A | 2/s0 | `validated-move` | 30/33 | 190,12 | 245,73 | 248,41 | 21,41 | 0 | 0 | 0 | 1000 | cible tenue |
| `53c2110f9b7d` | ATELIER/normal | A | 2/s1 | `plan-read` | 30/33 | 128,13 | 156,82 | 178,31 | 11,76 | 0 | 0 | 0 | 500 | cible tenue |
| `53c2110f9b7d` | ATELIER/normal | A | 2/s1 | `local-gesture` | 30/33 | 177,08 | 196,46 | 208,89 | 9,41 | 0 | 0 | 0 | 200 | cible tenue |
| `53c2110f9b7d` | ATELIER/normal | A | 2/s1 | `validated-move` | 30/33 | 190,19 | 234,22 | 254,89 | 20,62 | 0 | 0 | 0 | 1000 | cible tenue |
| `6fe7dd6e937e` | ATELIER/normal | B | 1/s0 | `plan-read` | 30/33 | 126,50 | 148,40 | 163,09 | 9,84 | 0 | 0 | 0 | 500 | cible tenue |
| `6fe7dd6e937e` | ATELIER/normal | B | 1/s0 | `local-gesture` | 30/33 | 188,34 | 274,96 | 293,74 | 26,57 | 0 | 0 | 0 | 200 | cible non tenue |
| `6fe7dd6e937e` | ATELIER/normal | B | 1/s0 | `validated-move` | 30/33 | 184,28 | 238,45 | 241,63 | 19,44 | 0 | 0 | 0 | 1000 | cible tenue |
| `947b66f820cd` | ATELIER/normal | A | 1/s0 | `plan-read` | 30/33 | 129,80 | 146,69 | 158,29 | 7,85 | 0 | 0 | 0 | 500 | cible tenue |
| `947b66f820cd` | ATELIER/normal | A | 1/s0 | `local-gesture` | 30/33 | 186,10 | 197,67 | 198,25 | 8,85 | 0 | 0 | 0 | 200 | cible tenue |
| `947b66f820cd` | ATELIER/normal | A | 1/s0 | `validated-move` | 30/33 | 185,62 | 231,07 | 247,38 | 21,10 | 0 | 0 | 0 | 1000 | cible tenue |
| `b5360a075219` | CALCUL/normal | — | 1/s0 | `plan-read` | 30/33 | 635,97 | 749,08 | 807,57 | 44,18 | 0 | 0 | 0 | 500 | cible non tenue |
| `b5360a075219` | CALCUL/normal | — | 1/s0 | `validated-move` | 30/33 | 816,50 | 894,82 | 939,64 | 40,11 | 0 | 0 | 0 | 1000 | cible tenue |
| `b5360a075219` | CALCUL/normal | — | 1/s0 | `calculate-1000` | 0/23 | n/a | n/a | n/a | n/a | 23 | 23 | 0 | 60000 | non démontrée |
| `ba5a84844cbb` | CALCUL/saturé | — | 1/s0 | `plan-read` | 30/33 | 611,20 | 651,20 | 751,21 | 33,29 | 0 | 0 | 0 | 500 | cible non tenue |
| `ba5a84844cbb` | CALCUL/saturé | — | 1/s0 | `validated-move` | 30/33 | 856,94 | 918,25 | 940,75 | 35,83 | 0 | 0 | 0 | 1000 | cible tenue |
| `ba5a84844cbb` | CALCUL/saturé | — | 1/s0 | `calculate-1000` | 0/23 | n/a | n/a | n/a | n/a | 23 | 23 | 0 | 60000 | non démontrée |
| `c95af8ab2da2` | ATELIER/normal | A | 2 concurrentes/s0 | `plan-read` | 30/33 | 255,75 | 360,28 | 505,24 | 59,46 | 0 | 0 | 0 | 500 | cible tenue |
| `c95af8ab2da2` | ATELIER/normal | A | 2 concurrentes/s0 | `local-gesture` | 30/33 | 290,89 | 319,65 | 393,41 | 46,02 | 0 | 0 | 0 | 200 | cible non tenue |
| `c95af8ab2da2` | ATELIER/normal | A | 2 concurrentes/s0 | `validated-move` | 24/33 | 188,30 | 208,68 | 228,19 | 13,49 | 7 | 4 | 3 | 1000 | non démontrée |
| `c95af8ab2da2` | ATELIER/normal | A | 2 concurrentes/s1 | `plan-read` | 30/33 | 253,86 | 276,67 | 311,78 | 24,57 | 0 | 0 | 0 | 500 | cible tenue |
| `c95af8ab2da2` | ATELIER/normal | A | 2 concurrentes/s1 | `local-gesture` | 30/33 | 289,31 | 401,04 | 446,69 | 51,95 | 0 | 0 | 0 | 200 | cible non tenue |
| `c95af8ab2da2` | ATELIER/normal | A | 2 concurrentes/s1 | `validated-move` | 24/33 | 185,85 | 229,34 | 238,97 | 21,65 | 9 | 5 | 4 | 1000 | non démontrée |

Les valeurs `n/a` ne sont remplacées par aucun zéro. La colonne `Erreurs` reprend `errorCount` et inclut donc les timeouts et conflits, également détaillés dans leurs colonnes. Pour `calculate-1000`, `0/23` signifie zéro résultat vérifié exploitable sur trois échauffements plus vingt mesures. Les rapports bruts conservent chaque tentative, le démarrage à froid séparé, l’environnement et les couvertures.

### Agrégat et trous de couverture

L’[agrégat JSON](MES-030-rapports/perf-02-aggregate-9f09086fb663.json) et sa [synthèse](MES-030-rapports/perf-02-aggregate-9f09086fb663.md) portent le verdict **`échoué`** sur dix exécutions réelles. Ils conservent notamment :

- `local-gesture` hors cible sur ATELIER normal B et sur les deux sessions concurrentes ;
- seulement `24/30` déplacements exploitables par session concurrente, avec erreurs, timeouts et conflits ;
- `plan-read` CALCUL hors cible en normal et saturé ;
- `calculate-1000` à `0/20` dans les deux variantes, avec 23 timeouts sur 23 essais ;
- les sections B à deux sessions, les paliers concurrentiels CALCUL, toutes les cellules VUE/VOLUME et plusieurs modes ATELIER saturé absents ;
- `queue`, `model`, `solverSearch`, `verification` et `heuristic` non démontrés par un résultat de mesure exploitable. Cela ne signifie pas que CP-SAT n’a pas été lancé : les timeouts prouvent son exécution, mais aucun résultat complet ne fournit les métriques attendues.

La comparaison à l’heuristique sur la même entrée, les attentes de verrous PostgreSQL détaillées, les lectures/déplacements pendant optimisation sur tous les profils et le mode `--sessions 1 --concurrent` restent non démontrés. Ce dernier mode est refusé par le CLI et ne doit pas être déduit des deux sessions concurrentes. VUE et VOLUME sont **non mesurés** : la préparation avec vérification complète à chaque placement et au contrôle final a dépassé dix minutes sur l’hôte de diagnostic, sans plan engagé. Les tentatives avec vérification différée ont été rejetées car elles laissaient des violations de gel et de réglage.

## OPS-02 · exercice physique final

Commande exécutée avec les approbations et commandes de topologie injectées depuis le fichier protégé :

```sh
MESPA_TEST_COMMIT='93d997dac98856823880010ef9ef8da7c3e5f28f' \
MESPA_OPS02_CLEANUP=1 \
node scripts/ops-02.mjs --mode physical --report-dir /tmp/mespa-ops02-reports-final-93d997d
sudo -n pg_ctlcluster 17 main start
```

Topologie expurgée : source `postgresql://127.0.0.1:5432/mespa_e2e_ops02_source`, cible `postgresql://127.0.0.1:55432/mespa_e2e_ops02_source`. Le [rapport final](MES-030-rapports/ops02-physical-93d997dac988.json) observe :

| Contrôle | Résultat |
|---|---|
| Incident et WAL | Arrêt immédiat réel de la source ; `archive_mode: on`, `track_commit_timestamp: on` ; couverture `000000010000000000000006D` et marqueur `000000010000000000000006E`, distincts et archivés |
| Dernière transaction | XID `47645` écrit puis récupéré ; `walPosition: 0/6E000088` |
| RPO / RTO | `0,417 s` / `7,642 s`, cibles `≤300 s` / `≤14400 s` |
| Instantanés | Identiques sur versions, segments, opérations, relations, verrous, simulations, jobs, reçus, outbox et audit ; `differences: []` |
| Worker et bail expiré | Worker redémarré ; job `c3cc9c08-5e25-4754-a54f-4b973e6e8ec7` `SUCCEEDED`, tentative 2, aucune erreur résiduelle ; un seul résultat, pas de double effet |
| Lecture et déplacement worker arrêté | Version 11 et 8 segments avant/après worker, même `sourceRevision` ; déplacement abouti en version 12 |
| Retour à l’artefact `44208f4` | Résultat `OPTIMAL` relu, projection version 12 avec 8 segments, historique préservé |
| Base arrêtée | Refus explicite de mutation ; versions `12`, segments `8`, reçus `47`, résultats `5`, événements `14`, audits `63` inchangés |
| Nettoyage | Source redémarrée en ligne, cible et répertoire de données supprimés, `backupPublished: false` |

## Contrôles complémentaires

| Commande ou contrôle | Commit | Résultat |
|---|---|---|
| `DATABASE_URL=... MESPA_PYTHON=... corepack pnpm test` | `93d997d` | **466 tests réussis**, zéro ignoré ; domaine 150, persistance 50, adaptateur 57, web 59, worker 63 et scripts 38 inclus |
| `corepack pnpm test:migration` sur base `_migration` | `93d997d` | **19/19**, zéro ignoré, dont 0016 up/down/up |
| Python `unittest discover -s tests` | `93d997d` | **37/37**, zéro ignoré |
| `corepack pnpm typecheck` et `corepack pnpm build` | `93d997d` | Réussis, Next.js compilé |
| `corepack pnpm lint` | `bf3928b` | Réussi |
| `node --test scripts/perf-02-aggregate.test.mjs scripts/ops-02.test.mjs` | `bf3928b` | **13/13**, zéro ignoré |
| `node scripts/check.mjs` | commit de preuve | **89 documents, 514 liens locaux, 31 tâches et 39 cas vérifiés** |
| `git diff --check` et scan des secrets | commit de preuve | Réussis ; aucun mot de passe, cookie, clé privée ou URL authentifiée dans les rapports |
| CI GitHub | PR draft | En attente au moment de la rédaction locale |

Droits et non-mutation : les campagnes utilisent les services d’administration et les droits réels ; le défaut initial de droit croisé ATELIER a été reproduit puis corrigé par une attribution explicite de rôle lecteur. Concurrence : les HTTP 412 et conflits de version restent dans les compteurs. Migration : les anciens résultats conservent leur payload et reçoivent `metrics: {}`. Retour arrière : la colonne 0016 est additive et son `down` ne supprime aucune ligne métier.

## Risques, responsables et prochain prérequis

1. **Performance CALCUL — responsable exploitation/APS** : reproduire sur le matériel de référence, analyser les 23 timeouts et la lecture paginée, puis rejouer 20 calculs vérifiés sans réduire les contraintes.
2. **Préparation VUE/VOLUME — responsable APS/outillage** : rendre la vérification complète incrémentale ou plus efficace sans filtrer d’autre violation que `FROZEN_WINDOW` en affectation initiale, puis exécuter toute la matrice.
3. **Concurrence et ergonomie — responsable web/exploitation** : analyser les dépassements de geste local, les conflits de version et les dépassements de délai à deux sessions, avec section B et paliers documentés.
4. **Mesures manquantes — responsable exploitation** : capturer file, modèle, recherche, vérification, mémoire, verrous et comparaison heuristique sur des résultats complets.
5. **Matériel et décision site — responsables site et commanditaire** : fournir hôte client, réseau, limites réelles et revue humaine. Aucun gain industriel, RPO/RTO de site ou autorisation PIL-01 n’est déduit de ces essais locaux.
6. **Transitoire OPS-02** : conserver désormais `attempt` et `last_error` ; toute récurrence doit être analysée avec ces champs au lieu d’être relancée sans diagnostic.

## Conclusion

**OPS-02 démontre une reprise physique locale conforme à ses cibles, avec WAL distinct, historique intact et absence de double effet. PERF-02 ne démontre pas les objectifs de service et sa matrice reste incomplète.** Les outils, profils, consommateurs, migration 0016, tests et runbooks sont livrés avec les rapports négatifs et les diagnostics avant/après. MES-030 ne doit pas être déclarée vérifiée tant que les chemins critiques ci-dessus restent ouverts ; MES-031 et toute décision de pilote restent suspendues à leur résolution et à une revue humaine distincte.
