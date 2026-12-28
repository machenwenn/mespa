# Preuve ENG-02 · Engagement depuis le résultat persisté

**Statut demandé** · en revue technique locale. Les fonctionnalités ENG-02 sont implémentées et les contrôles listés ci-dessous ont été exécutés dans l’environnement isolé sur le commit de code identifié. La mission n’est **pas déclarée terminée unilatéralement** : la CI du candidat, la revue humaine et la décision d’exploitation restent ouvertes. Aucun cas ENG-02 n’est ignoré dans les exécutions finales. MES-026 n’a pas été commencée.

## Identification et environnement

- **Mission / cas / exigence** : [MES-025](../missions/MES-025.md) / ENG-02 — la sélection exacte est relue, revalidée en base et engagée une seule fois.
- **Commit de départ** : `ed598c74df86c5cd9ed90502dfd5590f7fd61a1e` (`main`, intégration de MES-024).
- **Branche** : `vibe/mes-025-engagement-1c2b5c`.
- **Commit de code testé** : `99d9ccf64dfe1d20739f3ffe3209dc20e962adf1` (`feat(MES-025): engager le résultat persisté revalidé`).
- **Commit de preuve** : commit documentaire distinct ; seule la présente preuve, nettoyage compris, est ajoutée après les exécutions sur le commit de code.
- **Version intégrée / CI distante** : non disponible au moment de la recette locale.
- **Exécution** : 2026-12-28, Node.js 22.24.0, pnpm 12.23.0, Next.js 16.5.3, PostgreSQL 17.12, Python 3.12.16 et OR-Tools 9.15.6755.
- **Jeu MICRO ENG-02** : trois OF d’une opération, un slot, origine UTC `2027-01-11T08:00:00Z`, horizon 8 h, graine 42, un fil, budget worker de 5 s, règle `CHG-02-rationnel-v1`. Le cas A/B utilise `weightedTardiness=1000` et des échéances à 1 h, 2 h et 3 h pour rendre l’échange optimal et discriminant. Le cas humain ajoute une seconde section et un groupe partagé de capacité 1.
- **Isolation** : cluster PostgreSQL jetable sur `127.0.0.1:55425`, base `mespa`, environnement Python `/tmp/mespa-mes025-venv`. Les migrations ont utilisé une base vierge distincte, supprimée après chaque essai. Aucun tunnel, listener public, déploiement, secret ou base distante n’est utilisé.

## Préparation, reproduction et nettoyage isolé

```sh
corepack pnpm install --frozen-lockfile
python3 -m venv /tmp/mespa-mes025-venv
/tmp/mespa-mes025-venv/bin/pip install -r solver/prototype/requirements.txt
export LD_LIBRARY_PATH=/tmp/mespa-mes025-pg/usr/lib/x86_64-linux-gnu:/tmp/mespa-mes025-pg/usr/lib/postgresql/17/lib
/tmp/mespa-mes025-pg/usr/lib/postgresql/17/bin/pg_ctl \
  -D /tmp/mespa-mes025-pg-data -l /tmp/mespa-mes025-pg.log \
  -o '-h 127.0.0.1 -p 55425 -k /tmp' start

export DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa
export MESPA_PYTHON=/tmp/mespa-mes025-venv/bin/python
export NEXT_TELEMETRY_DISABLED=1
node scripts/migrate.mjs up
node scripts/migrate.mjs status
corepack pnpm -r --filter './packages/**' --filter './solver/**' --if-present build
```

Les migrations `0001` à `0012` sont appliquées. `jit=off` est conservé dans le cluster jetable après l’erreur initiale de bibliothèque LLVM. Les suites destructrices sont exécutées séquentiellement sur le même schéma. Les UUID, courriels `.invalid` et hachages de mot de passe sont synthétiques ; ils ne remplacent aucune donnée du parcours applicatif.

Le cluster jetable a été arrêté après tous les essais avec la commande suivante, qui a retourné `server stopped` :

```sh
/tmp/mespa-mes025-pg/usr/lib/postgresql/17/bin/pg_ctl -D /tmp/mespa-mes025-pg-data stop
```

### Défauts reproduits avant correction

Sur le commit de départ, les suites de référence étaient vertes — persistance 45/45, web 12/12 et contrôle documentaire 61 documents / 316 liens / 31 tâches / 39 cas — sans détecter les défauts de frontière. La reproduction ENG-02 montrait une réponse sans `expectedVersion`, `expiresAt`, différences ni indicateurs, une sélection non canonique, des segments et un contexte fournis par l’appelant, un jeton sans acteur ni expiration, l’absence d’`If-Match`, une restauration directe sans proposition et une réception idempotente contrôlée avant les droits et les révisions vivantes.

Le scénario A/B a d’abord été rendu discriminant par une maintenance réelle produisant deux déplacements. La version finale utilise plus simplement les échéances et le poids de retard ci-dessus : A occupe 08–09 h, B veut cette place et A passe à 09–10 h ; A seul et B seul collisionnent avec l’OF conservé, tandis que A+B est accepté et engagé. C conserve son segment de 10–11 h.

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après sur `99d9ccf` | État | Preuve reproductible |
|---|---|---|---|---|---|
| Prévisualisation persistée | Sélection canonique, diff, indicateurs, voisins, version et expiration ; aucun segment navigateur | Résumé incomplet et données client acceptées | HTTP 200 avec les champs attendus ; `segmentsProposes` refusé 422 ; jeton non consommé | Réussi | [`eng-02.test.ts`](../../apps/web/test/eng-02.test.ts), cas `sélection persistée` |
| Résultat exact et portée | Relire job, résultat, parent, section, profil, empreintes et preuve `original-snapshot` | Empreinte comparée à sa propre copie | Absence de résultat, OF hors sélection et preuve altérée refusés 409 sans version, reçu ou événement | Réussi | Cas `refus des résultats non engageables` |
| Préconditions HTTP | `If-Match` et `Idempotency-Key` obligatoires ; 412/409/422/428 distincts | `If-Match` absent | 428 sans en-tête, 412 pour `plan-0`, 409 pour révision ou jeton expiré, 422 pour contrat invalide | Réussi | Cas `sélection persistée`, `fraîcheur` et contrats OpenAPI |
| Application exacte et rejeu | Une version, un effet, un événement ; même reçu si contenu identique | Pas de reçu complet ni de reliquat | Version 2, trois segments actifs, un jeton consommé, un reçu et un outbox ; rejeu `rejoue:true` ; clé détournée et seconde clé refusées | Réussi | Cas `engagement exact` |
| Reliquat explicite | Ne pas réutiliser le résultat consommé ; nouvelle variante sur la nouvelle référence | Reliquat implicite possible | OF restant retourné avec `variantRequired:true` ; ancienne prévisualisation refusée ; variante HTTP 202 puis vrai worker CP-SAT réussi | Réussi | Cas `engagement exact, idempotence et reliquat` |
| A/B et OF écarté | A seul et B seul refusés ; A+B engagé ; C inchangé | Sélection non canonique et recomposition non prouvée | Deux refus `RESOURCE_CAPACITY`, puis A 09–10 h, B 08–09 h, C 10–11 h ; application HTTP 200 et C relu identique en base | Réussi | Cas `dépendance entre OF sélectionnés` |
| Deux validations simultanées | Même clé : deux reçus identiques ; deux clés : un seul effet | Concurrence non démontrée | Barrière de départ, deux connexions du pool : statuts 200/200 avec `false/true`, puis 200/409 ; dans les deux cas une version, un reçu et un événement | Réussi | Groupe de tests `deux connexions concurrentes` |
| Maintenance concurrente | Relire la révision commise sur une seconde connexion avant d’écrire | Fraîcheur non démontrée | Barrière `beforePerimeterLock`, second client et vraie fonction `ajouterExceptionCalendrier` : application refusée `REVISION_STALE`, maintenance conservée, aucun effet d’engagement | Réussi | Cas `barrière maintenance puis application` |
| Groupe humain partagé | Détecter le engagement externe qui chevauche la proposition sans changer la version locale | Capacité externe non revalidée | Le test vérifie d’abord le chevauchement temporel avec un segment sélectionné ; après engagement externe, application 409, version locale 1 et segments inchangés | Réussi | Cas `groupe humain partagé entre sections` |
| Révisions vivantes et droits | Profil, verrou, avancement, gel, expiration et droits courants refusés sans mutation | Jeton sans acteur/expiration et photographie figée | Services réels de publication, pose de verrou et avancement ; chaque cas produit 409 `REVISION_STALE`, 409 `PREVIEW_EXPIRED` ou 403 selon le cas, sans effet | Réussi | Groupe de tests `revisions vivantes et droits courants` et `fraîcheur` |
| Protocole de verrous | Sections triées, groupes partagés, dernières versions ; retrait manuel dans le même ordre | Retrait manuel hors protocole | Verrous PostgreSQL observés sur `section`, `workforce_pool` et `plan_version` ; le test du retrait vérifie que le verrou de section précède celui du verrou manuel | Réussi | [`packages/persistence/test/engagement.test.ts`](../../packages/persistence/test/engagement.test.ts) et cas `retrait de verrou` |
| Atomicité après segments | Panne outbox après écritures : tout annuler, tracer le refus séparément | Atomicité non démontrée sur ce parcours | Déclencheur de panne réel : HTTP 500, version 1, jeton non consommé, zéro reçu/outbox, trois segments initiaux et cycle `DRAFT` ; un audit `error` hors rollback | Réussi | Cas `atomicité et abandon` |
| Abandon | Invalider les jetons, annuler les jobs actifs et auditer sans effet planning | Abandon non raccordé aux révisions | Jeton invalidé, application ultérieure 409, cycle `DISCARDED`, zéro version/effet/outbox et un audit | Réussi | Cas `atomicité et abandon` |
| Restauration prévisualisée | Diff, jeton, mêmes contrôles, nouvelle version idempotente ; ancienne commande dépréciée | Restauration directe sans proposition | Prévisualisation 202, ancienne commande 428 avec `Deprecation:true`, confirmation version 3, rejeu du reçu et un outbox ; historique conservé | Réussi | Cas `restauration prévisualisée` |
| Restauration périmée ou réalisée | Refuser si contraintes ou avancement changent ; ne jamais écraser le réalisé | Contrôles vivants insuffisants | Maintenance ou vrai avancement après prévisualisation : 409 `REVISION_STALE`, zéro nouvelle version/outbox ; avancement et `remaining_seconds=1800` préservés | Réussi | Deux cas de refus de restauration |
| Hors horizon | Conserver les segments des OF écartés sans les tronquer | Risque de perte lors du remplacement | La recomposition conserve le segment hors horizon dans sa sortie tout en signalant la violation préexistante `OUTSIDE_HORIZON` ; MES-025 ne vérifie que la plage du scénario et refuse de toucher un OF sélectionné hors horizon | Réussi avec limite explicite | [`selection.test.ts`](../../packages/domain/test/selection.test.ts), cas hors horizon |
| Ancien jeton et migration | Migration additive, ancien jeton lisible mais non engageable, `down/up` réversibles | Colonnes et table absentes | Champs anciens nuls relus ; application réelle refusée 409 `REVISION_STALE` avec `recoveryAction:preview` ; base vierge `up/down/up/status` réussie, 10 colonnes et une table présents | Réussi | Cas `compatibilité des anciens jetons` et section migration |

**Limite de concurrence** : les deux applications simultanées et la barrière maintenance → application sont exécutées avec des barrières explicites. Les changements de profil, verrou, avancement, gel et droits sont des révisions séquentielles suivies d’une application ; ils ne constituent pas une scénario de concurrence dédié pour chaque écrivain. Le protocole commun et l’ordre du retrait sont contrôlés séparément. Cette preuve ne mesure ni charge ni exhaustivité de toutes les entre lacements.

## Commandes et résultats sur le commit de code

### Scénarios spécifiques

```sh
export DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa
export MESPA_PYTHON=/tmp/mespa-mes025-venv/bin/python
export NEXT_TELEMETRY_DISABLED=1
corepack pnpm --filter @mespa/persistence test
corepack pnpm --filter @mespa/web test
corepack pnpm --filter @mespa/web exec vitest run test/eng-02.test.ts
corepack pnpm --filter @mespa/domain exec vitest run test/selection.test.ts
```

Résultats observés sur `99d9ccf64dfe1d20739f3ffe3209dc20e962adf1` :

- persistance : **9 fichiers, 38/38 tests réussis** ;
- web : **5 fichiers, 35/35 tests réussis**, dont **23/23 scénarios ENG-02** ;
- commande ENG-02 seule : **23/23 réussis, zéro ignoré** ;
- sélection domaine : **6/6 réussis**, dont la conservation hors horizon.

Les exécutions préliminaires filtrées ayant servi à diagnostiquer les cas A/B, le groupe partagé, les restaurations et les verrous ne sont pas comptées comme preuves finales. Leurs tests ignorés par le filtre ne sont pas des cas ENG-02 ignorés dans les suites complètes.

### Contrôles communs

```sh
corepack pnpm lint
corepack pnpm typecheck
export DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa
export MESPA_PYTHON=/tmp/mespa-mes025-venv/bin/python
export NEXT_TELEMETRY_DISABLED=1
corepack pnpm test
corepack pnpm build
(cd solver/prototype && /tmp/mespa-mes025-venv/bin/python -m unittest discover -s tests)
node --test scripts/recette.test.mjs scripts/gen-01.test.mjs
node scripts/check.mjs
git diff --check
git diff --cached --check
```

Sur le commit de code `99d9ccf64dfe1d20739f3ffe3209dc20e962adf1` :

- ESLint et typage strict : réussis ;
- `pnpm test` : **360 tests Vitest et 9 tests Node réussis, zéro ignoré** — application 20, contrats 26, domaine 128, persistance 38, adaptateur 53, web 35 et worker 60 ;
- `pnpm build` : paquets, adaptateur, worker TypeScript et build Next.js 16.5.3 réussis, routes `restore-preview` et `restore` comprises ;
- Python : **35/35** ; commande Node indépendante : **9/9** ;
- `git diff --check` et `git diff --cached --check` : réussis ;
- `node scripts/check.mjs` sur l’arbre documentaire final : **63 documents, 332 liens locaux, 31 tâches et 39 cas vérifiés**.

### Migration additive isolée

Sur une base vierge `mespa_mes025_migration_20261228` du même cluster en boucle locale, le commit `99d9ccf` a produit :

```sh
DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa_mes025_migration_20261228 node scripts/migrate.mjs up
DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa_mes025_migration_20261228 node scripts/migrate.mjs status
DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa_mes025_migration_20261228 node scripts/migrate.mjs down
DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa_mes025_migration_20261228 node scripts/migrate.mjs status
DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa_mes025_migration_20261228 node scripts/migrate.mjs up
DATABASE_URL=postgresql://appuser@127.0.0.1:55425/mespa_mes025_migration_20261228 node scripts/migrate.mjs status
```

Les douze migrations sont appliquées au premier `up` ; le `down` retire seulement `0012_engagement_resultat` ; le second `up` la rétablit. Les contrôles `information_schema` retournent **10** nouvelles colonnes de `simulation_preview` et **1** table `plan_restore_preview`. La base isolée est supprimée par l’instruction shell de nettoyage. Une première commande `createdb` sans `--maintenance-db` a échoué avant toute création ; la forme corrigée avec `--maintenance-db` a été utilisée pour les deux exécutions réussies.

La chaîne de preuve emprunte les vraies routes Next, `soumettreSimulationServeur`, `traiterProchainJob`, le processus Python CP-SAT, PostgreSQL et `outbox_message`. Les injections SQL sont réservées aux pannes, altérations, révisions concurrentes et à la création du jeton historique. Le diagramme transactionnel est dans l’[ADR 0039](../decisions/0039-engagement-resultat-persiste.md).

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées localement

- Résultat exact relu, sélection canonique d’OF entiers, photographie vivante et recomposition contrôlée par MES-024 ;
- Différences, indicateurs, effets de voisinage, exclusions motivées et reliquat avec variante explicite ;
- Jeton lié à l’acteur, au résultat, au profil, aux empreintes, au résumé et à une expiration ;
- Droits courants, `If-Match`, `Idempotency-Key`, rejeu du reçu, statuts et actions de reprise ;
- Verrous partagés pour déplacement, maintenance, personnel, avancement, pose et retrait de verrou, profil, engagement, abandon et restauration ;
- Écriture atomique version/segments/projection/reçu/audit/outbox, rollback après segments et abandon audité ;
- Restauration prévisualisée, dépréciation de la commande directe et préservation du réalisé par refus ;
- Migration additive, ancien jeton en lecture seule non engageable et retour arrière `down/up` ;
- Contrats Zod/OpenAPI, routes consommatrices, CI PostgreSQL/CP-SAT et documentation associés.

### Non vérifiées ou hors périmètre

- CI distante sur le candidat intégré et revue humaine ;
- Certification mathématique de l’optimalité, mesures ATELIER/CALCUL/VOLUME et performance sur matériel de référence ;
- Parcours deux navigateurs MES-029 et interface Gantt MES-027 ;
- Perte réseau réelle après validation : le rejeu idempotent est prouvé, pas une coupure TCP chronométrée ;
- Scénario de concurrence dédié pour chaque écrivain et mesure RPO/RTO ;
- Exploitation ou décision de mise en production.

### Restant à réaliser

Obtenir la CI et la revue du candidat, consigner le lien d’exécution dans la PR et lever les réserves de la revue. Toute évolution du contrôleur MES-024, du format de jeton ou d’un chemin d’écriture impose de réviser l’ADR 0039 et de rejouer ENG-02. Le retour arrière applicatif ne doit jamais réactiver les segments client ou la restauration directe. MES-026 reste à commencer séparément après clôture explicite de MES-025.

## Conclusion

L’essai prouve localement que la sélection affichée provient du résultat persisté et qu’elle est recomposée puis revalidée sous verrous. Chaque validation aboutit à une seule version, un seul reçu et un seul événement logique, y compris lors de rejeux concurrents. Il prouve aussi les refus sans mutation, le rollback après segments, la restauration prévisualisée et la migration additive. Il ne prouve ni l’optimalité, ni la charge industrielle, ni l’exhaustivité des entrelacements, ni l’exploitation. Le statut demandé reste **en revue technique locale**.
