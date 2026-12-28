
**Statut demandé** · en revue technique locale. Les critères VER-02 du MICRO sont implémentés et exécutés avec le contrôleur pur, CP-SAT, PostgreSQL et les routes Next réelles. La mission n'est **pas déclarée terminée unilatéralement** : la CI du candidat intégré, la revue humaine et l'engagement complet MES-025 restent ouverts. Ces preuves ne valent ni certification mathématique d'optimalité, ni mesure ATELIER/CALCUL/VOLUME, ni autorisation d'exploitation. Aucune mission suivante n'a été commencée.

## Identification et environnement

- **Mission / cas / exigence** : [MES-024](../missions/MES-024.md) / VER-02 — contrôler la sortie brute contre la photographie métier originale et bloquer toute contrainte violée.
- **Commit de départ** : `69284bd4147e9fa597b7dbfccefc0a19cb399bff` (`main`, intégration de MES-023).
- **Branche** : `vibe/mes-024-verification-4464c7`.
- **Commit de code testé** : `21c12216fe6f94672b01254ca8cbaaac94eeb677`. Les commandes ci-dessous ont été exécutées sur son arbre de code ; seules la présente preuve et ses index documentaires sont modifiés ensuite.
- **Commit de preuve** : commit documentaire distinct ; la tête finale et le lien de CI seront consignés dans la description de la PR.
- **Version intégrée / CI distante** : non disponible au moment de la recette locale.
- **Exécution** : 2026-12-28, Node.js 22.24.0, pnpm 12.23.0, Next.js 16.5.3, PostgreSQL 17.12.0, Python 3.12.16 et OR-Tools 9.15.6755.
- **Jeu** : MICRO VER-02 avec oracles manuels et UUID fictifs, origine `2027-01-11T08:00:00Z`, fuseau UTC, graine 42, un fil, profil `VER-02`, règle de charge `CHG-02-rationnel-v1`. Horizon initial 20 000 s ; scénario de gel étendu à 30 000 s avec fenêtres machines et personnel alignées. Budget de 5 s dans le worker et de 10 s pour le contrôle positif de l'adaptateur.
- **Isolation** : cluster PostgreSQL jetable sur `127.0.0.1:55424`, base `mespa`, environnement Python `/tmp/mespa-mes024-venv`. Aucun tunnel, listener public, déploiement ou secret n'est utilisé.

## Préparation, reproduction et nettoyage isolé

```sh
corepack pnpm install --frozen-lockfile
python3 -m venv /tmp/mespa-mes024-venv
/tmp/mespa-mes024-venv/bin/pip install -r solver/prototype/requirements.txt
/tmp/mespa-mes024-pg-bin/bin/pg_ctl -D /tmp/mespa-mes024-pg-data \
  -l /tmp/mespa-mes024-pg.log \
  -o '-h 127.0.0.1 -p 55424 -k /tmp' start
DATABASE_URL=postgresql://appuser@127.0.0.1:55424/mespa node scripts/migrate.mjs up
DATABASE_URL=postgresql://appuser@127.0.0.1:55424/mespa node scripts/migrate.mjs status
corepack pnpm -r --filter './packages/**' --if-present build
corepack pnpm --filter @mespa/solver-adapter build
```

Les migrations `0001` à `0011` sont appliquées. Aucune migration n'est ajoutée par MES-024 : preuve et diagnostics utilisent le JSONB, l'erreur de job et l'audit existants. Les commandes de test utilisent :

```sh
DATABASE_URL=postgresql://appuser@127.0.0.1:55424/mespa
MESPA_PYTHON=/tmp/mespa-mes024-venv/bin/python
NEXT_TELEMETRY_DISABLED=1
```

Les suites destructrices ont été exécutées séquentiellement, jamais deux à la fois sur ce schéma. Le cluster jetable a été arrêté après les contrôles avec la commande suivante, qui a retourné `server stopped` :

```sh
/tmp/mespa-mes024-pg-bin/bin/pg_ctl -D /tmp/mespa-mes024-pg-data stop
```

### Défauts reproduits avant correction

Sur le code de départ, les suites de référence étaient vertes — domaine 93/93, adaptateur 26/26 et worker 30/30 — sans détecter le défaut de frontière. La suppression du second prédécesseur dans la projection ne produisait pas de violation de précédence sur l'arc original ; seuls des écarts dérivés apparaissaient. Le nouveau scénario a d'abord échoué avec `TypeError: verifyOriginalSolution is not a function`, démontrant l'absence du contrôleur.

Deux défauts supplémentaires ont été reproduits pendant l'extension de la recette : le chevauchement de deux segments de la même opération n'était pas signalé (`self-overlap`), et les paramètres des motifs de non-placement étaient retirés avant comparaison des explications. Le scénario de gel a aussi montré qu'une borne globale ne pouvait pas remplacer les zones propres à chaque section.

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après | État | Preuve reproductible |
|---|---|---|---|---|---|
| MICRO positif à intervalles adjacents | A 0–3600, C 3600–3601, B 7201–10801, verrou 10801–14401, réservation X 7200–10800 | Contrôle original absent | `ACCEPTED`, physique et complet, candidature vraie, zéro violation ; CP-SAT réel accepté sans comparer à un planning unique | Réussi | [`ver-02.test.ts`](../../packages/domain/test/ver-02.test.ts), [`verification-original.test.ts`](../../solver/adapter/test/verification-original.test.ts), worker VER-02 |
| Second prédécesseur supprimé de la projection | L'entrée impose A→B et C→B | Aucun code d'arc original | Domaine : attendu 7201/observé 7200 ; worker projeté : `PREDECESSOR_NOT_SCHEDULABLE`, attendu 7201/observé 3601, détail contenant C | Réussi | Test `retrouve C → B` dans [`jobs.test.ts`](../../apps/worker/test/jobs.test.ts) |
| 26 mutations unitaires | Chaque faute produit son code et ses références | 23 cas initiaux, chevauchement interne non détecté | 26/26 détectées dans domaine, adaptateur et worker ; aucun faux négatif | Réussi | [`ver-02-mutations.ts`](../../packages/contracts/test/ver-02-mutations.ts) et les trois suites |
| Chevauchement interne | Désigner l'intersection des segments de A | Seule la projection du personnel divergeait | `INTERLEAVING`, opération A, intervalle 1000–2000, attendu 2000/observé 1000 | Réussi | Mutation `self-overlap` |
| Ordre des phases multisegment | Refuser setup après run | Règle partagée déjà présente mais non recettée par VER-02 | `SEGMENT_INVALIDE`, opération A, intervalle 1800–3600, détail `ordre des phases` | Réussi | Mutation `phase-order-reversed` |
| Partiel physiquement valide | Distinguer diagnostic accepté et engagement | Confondus dans les premiers fixtures | B non placé avec motif : `ACCEPTED`, `physicalValid:true`, `complete:false`, `engagementCandidate:false` ; consommateur `CONFLICT` | Réussi | [`resultat-industriel.test.ts`](../../packages/persistence/test/resultat-industriel.test.ts) |
| Borne externe | Imposer le délai même hors précédences projetées | Non recetté par VER-02 | Arc externe attendu 7200/observé 7100 avec identifiant du prédécesseur | Réussi | Test `borne externe` du domaine |
| Engagement externe | Conserver l'ensemble complet et les adjacences | Non recetté par VER-02 | Segment 3601–7200 accepté avec X à 7200 ; suppression détectée `RESERVATION_MISMATCH` | Réussi | Test `engagements externes` du domaine |
| Hypothèses de calendrier | Appliquer panne et heures supplémentaires au solveur, à la référence et au contrôle | Contextes potentiellement divergents | Deux parcours CP-SAT/PostgreSQL réels `ACCEPTED` et complets ; fonctions de fenêtres partagées | Réussi | Tests `breakdown` et `overtime` du worker |
| Sections et profils | Résoudre priorités, zones et profil par section | Premier profil utilisé pour tous les OF | MICRO à deux sections accepté ; réaffectation au mauvais profil rejetée `PROFILE_MISMATCH` | Réussi | Test `rattache les priorités` du domaine |
| Preuve absente, ancienne ou altérée | Refuser avant usage | Empreintes seules insufficientes | Ancienne version `CONTROLLER_VERSION_STALE` ; portée incorrecte, corrélation modifiée et `optimalityCertified:true` refusés `PROOF_MISMATCH` | Réussi | Tests domaine et consommation persistée |
| HTTP avec CP-SAT et PostgreSQL réels | Exposer la preuve puis bloquer toute altération sans mutation | Parcours VER-02 absent | GET 200 avec preuve acceptée ; preview 200 avec jeton ; après altération de corrélation, preview 409 et apply 409 | Réussi | [`simulations.test.ts`](../../apps/web/test/simulations.test.ts), cas `preuve HTTP` |
| Non-mutation et reprise | Aucun effet engageable et pas de retry déterministe | Non démontré sur les 26 mutations | Pour chaque mutation : job `FAILED`, tentative 1, preuve persistée, un audit, zéro preview/segment actif/outbox ; second appel `aucun_job` sur `unknown-success` | Réussi | 26 scénarios `traiterProchainJob` |
| Non-mutation HTTP après altération | Conserver plan, jeton et cycle | Non démontré | Versions 1, previews 1, consommés 0, événements 0, reçus apply 0, cycle `DRAFT`, segment actif inchangé | Réussi | Mêmes compteurs PostgreSQL du test HTTP |

**Aucun cas VER-02 n'est ignoré dans les exécutions finales.** Les exécutions préliminaires filtrées ou sans base ne sont pas comptées comme preuve.

## Mutations par famille

| Famille | Nombre | Mutations et assertion principale |
|---|---:|---|
| Structure | 7 | `invented-operation`, `duplicate-segment`, `self-overlap`, `truncated-result`, `fractional-time`, `negative-duration`, `outside-horizon` |
| Protection | 5 | `lock-removed`, `multisegment-removed`, `reservation-removed`, `frozen-moved`, `lock-moved` |
| Charge | 4 | `run-shortened`, `second-setup`, `phase-swapped`, `phase-order-reversed` |
| Éligibilité | 1 | `ineligible-open-slot` |
| Calendrier | 1 | `maintenance-crossing` |
| Effectif | 1 | `workforce-exceeded`, groupe et intervalle 0–600, attendu 2/observé 3 |
| Précédence | 2 | `second-predecessor`, `max-delay` |
| Indicateurs | 1 | `early-makespan` |
| Statut | 3 | `unsupported-constraint`, `solver-proof-missing`, `unknown-success` |
| Rattachement | 1 | `profile-version` |
| **Total** | **26** | **26 détectées dans chacun des trois niveaux : domaine, adaptateur et worker réel** |

Le worker exécute d'abord le vrai CP-SAT sur la photographie, puis injecte une seule mutation dans le résultat brut. Le solveur et le contrôleur reçoivent la même photographie. Les scénarios synthétiques empruntent la chaîne applicative normale ; aucune donnée de substitution n'est introduite dans les parcours applicatifs.

## Commandes et résultats

### Scénarios spécifiques

```sh
corepack pnpm --filter @mespa/domain exec vitest run test/ver-02.test.ts
MESPA_PYTHON=/tmp/mespa-mes024-venv/bin/python \
  corepack pnpm --filter @mespa/solver-adapter exec vitest run test/verification-original.test.ts
DATABASE_URL=postgresql://appuser@127.0.0.1:55424/mespa \
MESPA_PYTHON=/tmp/mespa-mes024-venv/bin/python \
  corepack pnpm --filter @mespa/worker exec vitest run test/jobs.test.ts -t 'VER-02'
DATABASE_URL=postgresql://appuser@127.0.0.1:55424/mespa \
MESPA_PYTHON=/tmp/mespa-mes024-venv/bin/python \
  corepack pnpm --filter @mespa/web exec vitest run test/simulations.test.ts -t 'preuve HTTP'
```

Résultats obtenus sur le commit `21c12216fe6f94672b01254ca8cbaaac94eeb677` : domaine VER-02 34/34, adaptateur ciblé 27/27 et complet 53/53, worker ciblé 30/30 et complet 60/60 dont 30 scénarios VER-02, persistance 45/45 et web 12/12. Les filtres ciblés ont volontairement ignoré 9 tests worker hors VER-02 et 4 tests web hors du scénario HTTP ; ces exécutions filtrées ne sont pas comptées comme suites complètes. Les suites complètes finales n'ont aucun test ignoré.

### Contrôles communs

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm typecheck
DATABASE_URL=postgresql://appuser@127.0.0.1:55424/mespa \
MESPA_PYTHON=/tmp/mespa-mes024-venv/bin/python \
NEXT_TELEMETRY_DISABLED=1 corepack pnpm test
DATABASE_URL=postgresql://appuser@127.0.0.1:55424/mespa \
MESPA_PYTHON=/tmp/mespa-mes024-venv/bin/python \
NEXT_TELEMETRY_DISABLED=1 corepack pnpm build
cd solver/prototype && /tmp/mespa-mes024-venv/bin/python -m unittest discover -s tests
node scripts/check.mjs
node --test scripts/recette.test.mjs scripts/gen-01.test.mjs
git diff --check
```

Sur le commit de code `21c12216fe6f94672b01254ca8cbaaac94eeb677` :

- ESLint et typage strict : réussis ;
- `pnpm test` : **343 tests Vitest et 9 tests Node réussis, zéro ignoré** ; le détail est application 20, contrats 26, domaine 127, persistance 45, adaptateur 53, web 12 et worker 60 ;
- `pnpm build` : paquets, worker TypeScript et build Next.js 16.5.3 réussis ;
- Python : **35/35** ;
- migrations : `0001` à `0011` appliquées, aucune nouvelle migration ;
- `node scripts/check.mjs` : **61 documents, 316 liens locaux, 31 tâches et 39 cas vérifiés** ; `git diff --check` : réussi.

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées localement

- Contrôleur pur versionné sur la photographie originale, diagnostics ordonnés et empreintes ;
- Structure, charges, phases, calendriers/hypothèses, éligibilité, précédences multiples et bornes, interruptions, effectifs, verrous, stabilité, indicateurs et explications ;
- Distinction physique/complétude/statut déclaré/candidature, sans certification d'optimalité ;
- Persistance des refus, audit corrélé, absence de retry déterministe et de tout effet engageable ;
- Revalidation stricte à la consommation, OpenAPI et refus HTTP sans mutation ;
- 26 mutations dans les trois niveaux, cas positif, partiel, sections multiples, engagements/bornes externes et deux hypothèses réelles.

### Non vérifiées ou hors périmètre

- CI distante sur le candidat intégré et revue humaine ;
- Certification mathématique de l'optimalité : elle reste explicitement `false` ;
- Mesure ATELIER/CALCUL/VOLUME, performance sur matériel de référence et parcours deux navigateurs MES-029 ;
- Application positive industrielle complète MES-025 : le présent test HTTP prouve une preview valide puis les refus après altération, pas la mission d'engagement suivante ;
- `down/up` d'une nouvelle migration : sans objet, aucune migration n’ayant été ajoutée.

### Restant à réaliser

Obtenir la CI et la revue du candidat, consigner le lien d'exécution dans la PR, puis traiter séparément MES-025. Toute évolution de contrainte ou de l'algorithme impose une nouvelle version du contrôleur et une nouvelle vérification avant usage. Le retour arrière et ses interdits sont définis dans l'[ADR 0038](../decisions/0038-verification-originale.md).

## Conclusion

L'essai prouve localement que le contrôleur retrouve les contraintes originales perdues par la projection, détecte les 26 mutations et empêche tout usage de preuves rejetées, anciennes ou altérées sans mutation du planning. Il ne prouve ni l'optimalité mathématique, ni la charge industrielle, ni l'engagement complet. Le statut demandé reste **en revue technique locale**.
