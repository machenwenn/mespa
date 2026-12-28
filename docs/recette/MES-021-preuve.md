# Preuve MES-021 · OPT-04

**Statut demandé** · en revue technique. Les critères OPT-04 du cas MICRO sont implémentés et exécutés avec CP-SAT, PostgreSQL et les consommateurs réels. La mission n'est **pas déclarée terminée unilatéralement** dans ce rapport : la CI du candidat intégré et la revue de l'addendum MES-020 restent à obtenir. Ces preuves locales ne valent ni validation métier signée, ni mesure sur profil ATELIER/VOLUME, ni autorisation d'exploitation. Aucune mission suivante n'a été commencée.

## Identification et environnement

- **Mission / cas / exigence** : MES-021 / OPT-04 — le solveur respecte les créneaux, alternatives, dépendances et réglages voisins, sans perdre les contraintes de la photographie.
- **Commit de départ** : `953c22cf1dfe687473f95e069ed88eb66e71bb65` (`main`, intégration de MES-020).
- **Branche** : `vibe/mes-021-contraintes-cpsat-d3110e`.
- **Commit de code testé** : `e7760dd535a06ed60bd00c9ad10a0df18b191917` (`feat(MES-021): contraindre le solveur industriel CP-SAT`).
- **Commit de preuve** : ce fichier est livré dans un commit documentaire distinct ; le hash de la tête finale et le lien de CI sont consignés dans la description de la PR.
- **Exécution** : 2026-12-28, Node.js 22.24.0, pnpm 12.23.0, Next.js 16.5.3, PostgreSQL 17.12, Python 3.12.14, OR-Tools 9.15.6755 et PuLP 3.3.0.
- **Jeu** : MICRO avec oracles manuels, UUID fictifs, origine `2027-01-11T08:00:00Z`, fuseau UTC, graine 42, un fil, budgets de 5 à 30 s selon les suites. Les cas de coupure utilisent les bornes relatives 0–7 200 s et 10 800–21 600 s, soit 08:00–10:00 et 11:00–14:00.
- **Isolation** : cluster PostgreSQL jetable limité à `127.0.0.1:55432`, serveur Next du scénario SNP-02 limité à `127.0.0.1:3100`, environnement Python dans `/tmp/mespa-mes021-venv`. Aucun tunnel, déploiement ou listener public. Aucun secret n'est consigné.

## Préparation, reproduction et nettoyage

```sh
corepack pnpm install --frozen-lockfile
python3 -m venv /tmp/mespa-mes021-venv
/tmp/mespa-mes021-venv/bin/pip install -r solver/prototype/requirements.txt
/usr/lib/postgresql/17/bin/initdb -D /tmp/mespa-mes021-pg -U mespa --auth=trust
/usr/lib/postgresql/17/bin/pg_ctl -D /tmp/mespa-mes021-pg \
  -o '-h 127.0.0.1 -p 55432 -k /tmp' start
DATABASE_URL=postgres://mespa@127.0.0.1:55432/mespa node scripts/migrate.mjs up
DATABASE_URL=postgres://mespa@127.0.0.1:55432/mespa node scripts/migrate.mjs status
```

Les migrations `0001` à `0009` sont appliquées. Le nettoyage utilise le même cluster jetable :

```sh
/usr/lib/postgresql/17/bin/pg_ctl -D /tmp/mespa-mes021-pg stop
rm -rf /tmp/mespa-mes021-pg /tmp/mespa-mes021-pg.log
```

### Reproduction avant correction

Sur le commit de départ, les suites historiques étaient vertes mais ne couvraient pas le défaut : **10/10 tests adaptateur**, **13 tests worker réussis et 8 ignorés sans `DATABASE_URL`**, **11/11 tests Python**. Ces tests ignorés initiaux ne sont pas comptés comme preuve d'intégration ; ils ont été remplacés par les exécutions avec base réelle ci-dessous.

La fonction `construireCasSolveur` du commit `953c22c` a été chargée temporairement depuis `git show` avec son fixture d'origine, puis exécutée avec une précédence de 60/120 s sur la seconde opération. L'assertion de reproduction a obtenu :

```json
{
  "machineCount": 1,
  "jobs": [
    { "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "duration": 36000, "release": 0, "due": null, "weight": 1 },
    { "id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "duration": 7200, "release": 0, "due": null, "weight": 1 }
  ],
  "slotsPresents": false,
  "precedencePresente": false
}
```

Les fichiers temporaires ont été supprimés par un `trap` et l'arbre était propre après l'essai. Ce résultat démontre la perte des UUID de slots, fenêtres et précédences avant CP-SAT ; l'adaptateur historique reconstruisait en outre des slots `M1…Mn` ouverts sur tout l'horizon.

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après | État | Preuve |
|---|---|---|---|---|---|
| Éligibilité et fermeture | A eligible M2 seulement commence à 9 h sur M2, jamais sur M1 libre | Slots génériques, éligibilité absente | Segment unique 09:00–10:00, `slotId` M2 et `resourceId` M2 conservés, `OPTIMAL`, `verified: true` | Réussi | [`scripts/opt-04.test.mjs`](../../scripts/opt-04.test.mjs), scénario 1 |
| Interruptible | 3 h sur 08:00–10:00 puis 11:00–14:00 : fin 12:00 en deux segments | Découpage absent | Segments 08:00–10:00 et 11:00–12:00, somme 10 800 s | Réussi | [`test_solver.py`](../../solver/prototype/tests/test_solver.py), `test_operation_interruptible_ou_continue` |
| Continue | Même charge : une fenêtre continue 11:00–14:00 | Fenêtres absentes | Segment unique 11:00–14:00 | Réussi | Même test Python et [`industriel.test.ts`](../../solver/adapter/test/industriel.test.ts) |
| Précédences min | A finit 10:00 + 1 h, B finit 10:30 + 15 min : C commence à 11:00 | Précédence perdue | `firstStart = 39 600 s` | Réussi | `test_precedences_delais_min_max_et_cycle` |
| Précédence max incompatible | Maximum d'1 h sur A tandis que B impose 12:30 : refus dur et cause visible | Non modélisé | `INFEASIBLE`, motif `PREDECESSOR_NOT_SCHEDULABLE` sur C ; cycle refusé avant solve | Réussi | Même test Python |
| Adjacence et collision | Fin à 10:00 et début à 10:00 permis ; chevauchement refusé | `NoOverlap` sur machines fictives | Segments [0, 3 600[ et [3 600, 7 200[ ; collision injectée rejetée par Python et Node | Réussi | `test_adjacence_permise_et_collision_refusee` et test adaptateur dédié |
| Réglage d'un voisin fixe | +15 min sans marge : pas d'insertion ; avec marge : placement et réglage recalculé | Règles et état initial absents | Sans marge `INFEASIBLE`, en partiel B non placée ; avec marge `OPTIMAL`, réglage C = 1 800 s | Réussi | `test_reglage_d_un_voisin_fixe_et_marge` |
| Ressource indisponible | Aucun slot inventé ; motifs sur A et ses dépendants | Capacité théorique ouverte | `CALENDAR_CAPACITY` sur A, `PREDECESSOR_NOT_SCHEDULABLE` sur B, aucun segment | Réussi | `test_ressource_indisponible_et_dependants_visibles` |
| Panne typée | La panne M2 09:00–10:00 déplace A à 10:00 | Hypothèse capturée mais sans effet CP-SAT | Fenêtre transmise à partir de 7 200 s ; segment 10:00–11:00 sur M2 | Réussi | [`scripts/opt-04.test.mjs`](../../scripts/opt-04.test.mjs), scénario 2 ; addendum MES-020 |
| Heures supplémentaires typées | L'ouverture 10:00–12:00 permet 2 h continues dès 9:00 | Hypothèse capturée mais sans effet CP-SAT | Fenêtres fusionnées 09:00–12:00 ; segment unique 09:00–11:00, marche 7 200 s | Réussi | Même script, scénario 3 ; addendum MES-020 |
| OPT-01 historique | Minimum prouvé [B, A], retard pondéré nul | Déjà vert sur cas réduit | `OPTIMAL`, [B, A], retard 0, reproductibilité conservée | Réussi | [`adaptateur.test.ts`](../../solver/adapter/test/adaptateur.test.ts) et tests Python |
| CHG-02 dans le worker réel | 100 pièces à 3 600 s pour dix : 36 000 s jusqu'au segment persisté | Déjà corrigé par MES-019 | Segment de 36 000 s avec le vrai slot UUID, job `SUCCEEDED` | Réussi | [`jobs.test.ts`](../../apps/worker/test/jobs.test.ts) sur PostgreSQL |
| Engagement incomplet | Refus sans mutation avant MES-022 à MES-024 | Ancien format parfois accepté selon le contexte | Format simplifié, résultat incomplet et contraintes non prises en charge refusés avec `CONFLICT` | Réussi | [`resultat-industriel.test.ts`](../../packages/persistence/test/resultat-industriel.test.ts) |
| Migration 0009 | Up/down/up réversible, état initial persisté | Colonne absente | Colonne `initial_setup_key` : 0 après `down`, 1 après `up` ; ressource externe et état initial relus | Réussi | `node scripts/migrate.mjs down/up/status` et [`photographie.test.ts`](../../packages/persistence/test/photographie.test.ts) |

**Aucun des cas OPT-04 ci-dessus n'est ignoré dans les exécutions finales.**

## Entrée métier, JSON transmis et chronologie vérifiée

Le scénario 1 est versionné dans [`scripts/opt-04.test.mjs`](../../scripts/opt-04.test.mjs). Il part d'un `SimulationInput` v2 contenant une opération de 3 600 s eligible au seul slot M2. M1 est ouverte 08:00–14:00 mais inéligible ; M2 est fermée jusqu'à 09:00 puis ouverte jusqu'à 14:00. Le script imprime l'entrée métier complète, le JSON transmis et les segments retournés.

Extrait réel de la sortie :

```json
{
  "jsonTransmis": {
    "format": "mespa-industrial-v1",
    "slots": [
      { "id": "44444444-4444-4444-8444-444444444441", "windows": [{ "start": 0, "end": 21600 }] },
      { "id": "44444444-4444-4444-8444-444444444442", "windows": [{ "start": 3600, "end": 21600 }] }
    ],
    "operations": [{
      "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "eligibleSlotIds": ["44444444-4444-4444-8444-444444444442"],
      "phases": { "setup": 0, "startup": 0, "run": 3600, "unallocated": 0 }
    }]
  },
  "segmentsRetournes": [{
    "index": 0,
    "operationId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "slotId": "44444444-4444-4444-8444-444444444442",
    "resourceId": "99999999-9999-4999-8999-999999999992",
    "start": 3600,
    "end": 7200,
    "phases": { "setup": 0, "startup": 0, "run": 3600, "unallocated": 0 },
    "fixed": false
  }]
}
```

Chronologie contrôlée à la main : 08:00 référence ; M1 libre mais inéligible ; M2 fermée ; 09:00–10:00 opération A sur M2. La correspondance UUID est bijective entre l'entrée, le cas et le segment. `allowPartial: true` est explicite dans le cas worker et `engagementAllowed: false` interdit toute application à ce jalon.

## Commandes et résultats ciblés

Depuis la racine, avec `DATABASE_URL=postgres://mespa@127.0.0.1:55432/mespa`, `MESPA_PYTHON=/tmp/mespa-mes021-venv/bin/python` et `NEXT_TELEMETRY_DISABLED=1` :

```sh
corepack pnpm --filter @mespa/solver-adapter test
corepack pnpm --filter @mespa/worker test
cd solver/prototype && /tmp/mespa-mes021-venv/bin/python -m unittest discover -s tests
cd ../.. && node --test scripts/opt-04.test.mjs
node --test scripts/snp-02.test.mjs
```

Résultats observés sur le commit de code `e7760dd` :

- adaptateur : **15/15**, dont 5 tests industriels avec processus Python réel, collision et annulation ;
- worker : **23/23**, dont 8 tests PostgreSQL et le segment CHG-02 de 36 000 s ;
- Python : **17/17**, dont 6 méthodes OPT-04 avec sous-cas continus/interruptibles et variantes de marge ;
- scénario intégré OPT-04 : **3/3**, sans test ignoré ;
- parcours HTTP/worker SNP-02 : **1/1**, sans test ignoré ;
- persistance : **37/37** et web : **9/9**, sans test ignoré.

## Contrôles communs

```sh
corepack pnpm lint
corepack pnpm typecheck
DATABASE_URL=… MESPA_PYTHON=… corepack pnpm test
DATABASE_URL=… MESPA_PYTHON=… NEXT_TELEMETRY_DISABLED=1 corepack pnpm build
node scripts/check.mjs
node --test scripts/recette.test.mjs
node --test scripts/opt-04.test.mjs
node --test scripts/snp-02.test.mjs
git diff --check
git diff --cached --check
```

Résultats sur le commit de code :

- **201 tests Vitest réussis** : application 20, contrats 21, domaine 76, persistance 37, adaptateur 15, web 9 et worker 23 ;
- **9/9 tests Node** dans `pnpm test`, **5/5** dans `scripts/recette.test.mjs`, **3/3** OPT-04 et **1/1** SNP-02 ;
- **0 test ignoré** dans ces exécutions avec PostgreSQL et Python réels ;
- ESLint, typecheck strict, builds de tous les paquets, du worker et de Next.js réussis ;
- `git diff --check` et `git diff --cached --check` réussis.

Le contrôle documentaire après ajout de ce rapport réussit : **55 documents, 260 liens locaux, 31 tâches et 39 cas vérifiés**. Le hash de tête finale et le lien de CI sont consignés dans la description de la PR.

## Contrôles complémentaires et limites

- **Droits et non-mutation** : les suites persistance/web existantes passent ; le refus de résultat incomplet est couvert au niveau du contrat de lecture. Aucune écriture d'engagement n'est appelée par les scénarios OPT-04.
- **Versions et reprise** : les tests de bail, fencing, annulation et idempotence existants passent. L'annulation CP-SAT sur `AbortSignal` est testée dans l'adaptateur.
- **Ancien format** : OPT-01/02/03 et HUM-01 restent verts. Les anciens résultats sont consultables mais refusés sur le chemin d'engagement industriel ; aucun repli silencieux n'est autorisé.
- **Migration et retour applicatif** : `0009` a été exécutée `up → down → up`. Le retour arrière applicatif suspend les calculs et conserve les photographies/résultats en lecture seule ; il ne réactive pas le modèle simplifié.
- **Preuve métier et exploitation** : non réalisées. Aucun essai ATELIER/VOLUME, mesure de charge, recette deux navigateurs ou décision de pilote n'est revendiqué.

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées

Format industriel versionné strict ; projection du worker sans données de substitution ; slots UUID et fenêtres avec hypothèses ; opérations continues/interruptibles ; réservations et engagements fixes ; précédences min/max et détection de cycles ; réglages par état initial et voisin immédiat ; segments indexés avec ressources/phases/motifs ; objectif avec OF incomplets avant retard ; statuts et borne ; processus borné/annulable ; double validation Python/Node ; migration 0009 ; refus d'engagement incomplet ; consommateurs worker, persistance, web et scripts alignés.

### Non vérifiées

- CI distante et revue humaine du candidat intégré, y compris l'addendum MES-020.
- Comportement et temps de calcul sur ATELIER, CALCUL, VOLUME et les volumes de circuits de voisinage quadratiques.
- Validation métier signée, exploitation et recette navigateur, qui restent hors de cette preuve technique.
- Vérification indépendante complète contre toutes les contraintes originales, attribuée à MES-024 ; la preuve actuelle est explicitement limitée à `supported-constraints`.

### Restant à réaliser

MES-022 doit traiter les effectifs par phase, MES-023 les profils et arbitrages, MES-024 la vérification originale complète et MES-025 l'engagement. Les résultats MES-021 restent non engageables jusqu'à ces intégrations. La prochaine mission susceptible d'être débloquée après revue est MES-022 ; elle n'a pas été commencée.

## Conclusion

L'essai avant/après démontre que les contraintes perdues dans l'ancienne projection sont désormais transmises et respectées par le vrai processus CP-SAT sur tous les cas OPT-04 demandés. Les preuves techniques locales sont complètes pour le cas MICRO et les consommateurs modifiés. **MES-021 reste en revue**, sans déclaration de clôture tant que la CI et la revue intégrée ne sont pas disponibles ; aucune exploitation n'est engagée et aucune mission suivante n'est commencée par ce rapport.
