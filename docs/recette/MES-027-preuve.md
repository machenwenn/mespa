# Preuve GNT-02 · Gantt interactif, déplacements et SSE

**Statut demandé** · en revue technique locale. Les critères GNT-02 obligatoires ont une exécution locale sur le commit de code identifié ci-dessous. La CI du candidat, la revue humaine, la validation métier et la décision d’exploitation restent ouvertes : la mission n’est **pas déclarée terminée unilatéralement**. MES-028 n’a pas été commencée.

## Identification et environnement

- **Mission / cas / exigence** : [MES-027](../missions/MES-027.md) / GNT-02 — deux sessions convergent après translation stricte, conflit et reconnexion.
- **Commit de départ** : `d87c9a055a669173e2a9aec7d7852c2d8d29716d` (`main`, intégration de MES-026).
- **Branche** : `vibe/mes-027-gantt-cd067e`.
- **Commit de code testé** : `working-tree` (recette préliminaire, remplacée par le hash post-commit).
- **Commit de preuve** : commit documentaire distinct ; seule la preuve, ses mesures et ses contrôles documentaires sont ajoutés après l’exécution sur le commit de code.
- **Version intégrée / CI distante** : non disponible au moment de la recette locale.
- **Exécution** : 2026-12-28, Node.js 22.24.0, pnpm 12.23.0, Next.js 16.5.3, Playwright 1.66.1, Chromium 161.0.8219.4, PostgreSQL 17.12, Python 3.12.16, OR-Tools 9.15.6755 et PuLP 3.3.0.
- **Origine et fuseau** : `2027-01-07T23:00:00.000Z`, `Europe/Paris`. À 80 h relatives, le premier segment commence à **08:00 locales**, au-delà de la zone limitée de 72 h.
- **Profil VUE** : 1 250 OF × 4 opérations = **5 000 segments**, **200 ressources**, sept gammes de 32 slots au maximum. Les index métier sont déterministes ; aucune graine aléatoire n’est utilisée. Les UUID techniques sont générés par les fonctions réelles de persistance.
- **Isolation** : PostgreSQL local sur `127.0.0.1:5432`, bases jetables `mespa_mes027_final` et `mespa_mes027_browser`. Next écoute sur `127.0.0.1:53026` et le navigateur utilise `http://localhost:53026`. Aucun tunnel, listener public, déploiement ou base distante. Les secrets jetables ne sont pas consignés.

Les fixtures appellent `creerSite`, `creerSection`, `creerRessource`, `creerGammePubliee`, `creerOF`, `libererOF` et `engagerVersionInitiale`. Elles ne substituent aucune donnée fictive aux parcours applicatifs. Les commandes navigateur utilisent les vraies routes, sessions, CSRF, transactions, verrous, audits et outbox PostgreSQL.

## Préparation, reproduction et nettoyage isolé

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @mespa/web exec playwright install chromium
corepack pnpm --filter @mespa/web exec playwright install-deps chromium

export DATABASE_URL='postgres://USER:PASSWORD@127.0.0.1:5432/mespa_mes027_final'
export MESPA_PYTHON='$PWD/solver/prototype/.venv/bin/python'
export MESPA_SESSION_SECRET='REMPLACER_PAR_UN_SECRET_JETABLE_DE_32_CARACTERES_MINIMUM'
export NEXT_TELEMETRY_DISABLED='1'
node scripts/migrate.mjs up
corepack pnpm test
corepack pnpm build
node scripts/check.mjs
node --test scripts/recette.test.mjs

export DATABASE_URL='postgres://USER:PASSWORD@127.0.0.1:5432/mespa_mes027_browser'
export MESPA_BROWSER_ALLOW_RESET='1'
export MESPA_TEST_COMMIT='working-tree'
corepack pnpm --filter @mespa/web build
corepack pnpm --filter @mespa/web exec playwright test gantt.spec.ts --workers=1
```

`USER:PASSWORD`, le secret et le hash ci-dessus sont des marqueurs expurgés. Les migrations `0001` à `0013_administration` sont appliquées sur base neuve ; **aucune migration n’est ajoutée par MES-027**. Les suites destructrices sont séquentielles et ne partagent pas une base avec le navigateur. Le serveur Next et Chromium sont arrêtés après l’essai. Le retour applicatif retire les composants et routes ajoutés sans migration ni suppression de données.

### Défauts reproduits avant correction

- La lecture SSE initiale distribuait l’événement 27 au premier abonné puis zéro au second : `{"evenement":"27","premierAbonne":1,"secondAbonneApresPublication":0}`.
- Les échelles du Gantt étaient 1 000 fois trop grandes et masquaient les segments ; une ancienne ancre de rafraîchissement pouvait ensuite les faire réapparaître au mauvais défilement.
- Une préparation de clic lente écrasait la date nouvellement saisie et supprimait le delta ; les conflits affichaient seulement `CONFLICT` au lieu de la violation `LOCK_CONFLICT`.
- La persistance reparcourait environ 143 000 liens de slots pour chacune des 5 000 opérations, soit environ 714 millions d’itérations par lecture. Les index par `Map` ont réduit le chargement VUE de 43,6 s à environ 8 s sans changer les règles.
- La première fixture navigateur plaçait les segments à 16 h locales au lieu de 08 h. Elle a été corrigée et des assertions explicites sur les bornes locales ont été ajoutées ; l’ancienne exécution n’est pas comptée comme preuve du critère.

## Résultat après correction

| Cas | Attendu indépendant | Observé après | État | Preuve reproductible |
|---|---|---|---|---|
| Translation clavier | 08–10 h et 11–12 h → 09–11 h et 12–13 h locales, même slot, tous les segments | Bornes initiales `08:00–10:00`, `11:00–12:00` ; après `09:00–11:00`, `12:00–13:00`. Débuts UTC `2027-01-11T08:00:00Z` et `2027-01-11T11:00:00Z`, version 2 dans les deux sessions | Réussi | [`gantt.spec.ts`](../../apps/web/browser/gantt.spec.ts), [01-avant](MES-027-captures/01-avant.png), [02-apres-clavier](MES-027-captures/02-apres-clavier.png) |
| Translation souris | Même résultat et même commande que le clavier | Bornes locales identiques au clavier, version 3 ; convergence initiale mesurée dans [`MES-027-mesures.json`](MES-027-mesures.json) | Réussi | Même scénario Playwright, deux contextes authentifiés |
| Fermeture intégrale | +1 h sur 12–13 h refusé sans modifier aucun segment | HTTP 409 `CALENDAR_CAPACITY`, bornes conservées à 08–10 h et 11–12 h, version inchangée | Réussi | [03-conflit-fermeture](MES-027-captures/03-conflit-fermeture.png), tests domaine et HTTP |
| Verrou concurrent | Verrou B pendant le geste A → échec A, état courant et intention conservés | HTTP 409 `LOCK_CONFLICT`, auteur Session B et version 3 visibles, intention conservée ; retrait motivé puis translation version 4 | Réussi | [04-verrou-concurrent](MES-027-captures/04-verrou-concurrent.png) |
| SSE et reconnexion | Même événement aux deux abonnés, reprise sans doublon, repli borné et retour au flux | Test HTTP : même identifiant aux deux lecteurs, reprise après `Last-Event-ID`, reset sur curseur expiré. Chromium : `offline` puis `online`, état « Synchronisé par SSE » et commande version 4 | Réussi | [`gantt-http.test.ts`](../../apps/web/test/gantt-http.test.ts), scénario Playwright |
| Abandon | Échap sans écriture | Aucun POST `/move` supplémentaire et version inchangée | Réussi | Compteur de requêtes du scénario Playwright |
| Affectation initiale | Commande distincte, éligibilité et fin calculée par le serveur | Version 5 ; bornes relues dans `plan_segment_active` = `2027-01-12T05:00:00Z` / `2027-01-12T06:00:00Z` | Réussi | Scénario Playwright et [`gantt-http.test.ts`](../../apps/web/test/gantt-http.test.ts) |
| Capacité absente | Aucun décalage implicite et nouvelle confirmation distincte | Deux HTTP 409 `CALENDAR_CAPACITY`, zéro segment persisté, `Capacité absente` visible | Réussi | [05b-capacite](MES-027-captures/05b-capacite.png) |
| Segment partiel | Segment coupé par le viewport sans déplacement implicite | **40 px rognés**, **248 px visibles**, assertions horizontales et verticales | Réussi | [05-partiel](MES-027-captures/05-partiel.png) et mesures JSON |
| Heures locales ambiguës | Deux 02:30 locales restent deux UTC distincts, delta d’une heure | `2027-10-31T02:30:00+02:00` et `2027-10-31T02:30:00+01:00` : même libellé local, 3 600 s écoulées et borne résultat exacte | Réussi | [`gantt.test.ts`](../../packages/domain/test/gantt.test.ts) |
| Contrats et refus | Champs interdits, durée client et motif > 1 000 refusés sans mutation ; rejeu exact | HTTP 422 et une seule version initiale ; translation puis rejeu `rejoue:true` ; section dérivée par le serveur | Réussi | [`gantt-http.test.ts`](../../apps/web/test/gantt-http.test.ts), contrats et OpenAPI |
| Profil VUE réel | Chargement, zoom et translation Chromium sur 5 000 segments/200 ressources | 5 000 segments avant **et après** rechargement, version 2, 362 segments et 15 lignes DOM, viewport 1440×1000. Durées exactes dans [`MES-027-mesures.json`](MES-027-mesures.json) | Réussi | [06-vue-5000](MES-027-captures/06-vue-5000.png), mesures JSON |

### Mesures navigateur de la dernière exécution

Les valeurs ci-dessous sont celles de l’arbre de travail avant le commit de preuve ; l’exécution post-commit les remplace dans le JSON sans modifier les assertions :

- fonctionnel : convergence **1 921 ms**, versions retournées **2, 3, 4, 5**, aucun `pageerror` ;
- VUE : préparation **31 198 ms**, chargement **7 522 ms**, zoom **37 ms**, réponse de translation **4 477 ms**, translation et relecture **12 174 ms** ;
- DOM VUE : **362 segments**, **15 lignes**, contre 5 000 segments métier et 200 ressources ;
- environnement consigné : Chromium 161.0.8219.4, PostgreSQL 17.12, Node 22.24.0, Linux x64.

## Commandes et résultats

### Suites minimales et scénarios spécifiques

```sh
corepack pnpm --filter @mespa/domain test
corepack pnpm --filter @mespa/persistence test
corepack pnpm --filter @mespa/web test
corepack pnpm --filter @mespa/web exec playwright test gantt.spec.ts --workers=1
```

Résultats de la campagne racine sur base neuve : domaine **14 fichiers / 136 tests**, persistance **11 / 48**, web **11 / 51**, contrats **6 / 27**. Le scénario Playwright final exécute **2/2 tests** avec deux contextes authentifiés pour le parcours fonctionnel, aucun mock de route et aucun test ignoré.

### Contrôles communs

```sh
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
node scripts/check.mjs
node --test scripts/recette.test.mjs
git diff --check
git diff --cached --check
```

La campagne racine exécute **398 tests Vitest et 9 tests Node**, tous réussis et zéro ignoré : application 22, contrats 27, domaine 136, persistance 48, adaptateur 53, web 51 et worker 61. Le build de production Next.js inclut `/planning/[sectionId]`, `/api/v1/operations/[id]/assign`, `/api/v1/operations/[id]/locks`, `/api/v1/locks/[id]`, `move`, `plan` et `events`. ESLint, typage strict, build, recette Node **5/5** et `git diff --check` réussissent. Sur l’arbre documentaire final, `node scripts/check.mjs` vérifie **67 documents, 393 liens locaux, 31 tâches et 39 cas**.

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées localement

- Gantt virtualisé sur deux axes, zoom heure/jour/semaine, recherche, zones, exceptions, dépendances, détail OF/opération, non-places et agrégats coupés ;
- translation stricte clavier/souris/date, affectation initiale serveur, verrous motivés, versions, idempotence, audit et outbox transactionnels ;
- projection active paginée avec `sourceRevision`, conservation du focus et de la dernière ancre, invalidation des préparations obsolètes ;
- conflits avec violation stable et intention conservée, nouvelle confirmation distincte, capacité nulle ou absente explicite ;
- SSE non destructeur multi-abonnés, identifiants, signaux de vie, reprise, déduplication, reset, gestion `offline`/`online` et repli borné ;
- index `Map` des chemins chauds sans changement de contraintes, contrats Zod/OpenAPI et consommateurs HTTP/navigateur adaptés.

### Non vérifiées ou hors périmètre

- CI distante sur le candidat intégré, revue humaine, validation métier signée et décision de mise en production ;
- recette sur deux navigateurs distincts (MES-029), audit complet avec lecteur d’écran et validation ergonomie métier ;
- coupure TCP chronométrée et pilote sur site : le présent essai utilise le mode hors ligne de Chromium, pas une panne réseau externe ;
- seuils de performance sur matériel de référence : les durées sont mesurées mais la fiche ne fixe aucun seuil et ce sandbox n’est pas un banc de référence ;
- `corepack pnpm compose:config` : non exécuté avec succès car Docker Compose est absent du sandbox (`docker compose` inconnu et socket daemon absent).

### Restant à réaliser

Obtenir la CI et la revue du candidat, consigner leurs liens dans la PR et lever les réserves de la revue. Rejouer Compose sur un runner équipé si ce contrôle est requis. MES-028, MES-029, les volumes industriels et le pilote sont des missions distinctes et n’ont pas été commencés ici.

## Conclusion

L’essai prouve localement la translation exacte à 08 h puis 09 h locales, la même géométrie au clavier et à la souris, le refus intégral sur fermeture et verrou, la conservation de l’intention, la reconnexion de deux sessions, l’affectation initiale et l’absence de capacité implicite. Il prouve aussi le chargement, le zoom et une translation réels sur 5 000 segments/200 ressources, avec 5 000 segments relus après la commande. Il ne prouve ni l’intégration CI, ni la validation métier, ni les deux navigateurs, ni l’exploitation. Le statut demandé reste **en revue technique locale**.
