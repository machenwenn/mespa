# Preuve ADM-02 · Administration, accès local et saisie d’atelier

**Statut demandé** · en revue technique locale. Les critères ADM-02 obligatoires ont une preuve locale sur le commit de code identifié, y compris le parcours navigateur et la concurrence entre deux onglets. La CI du candidat, la revue humaine, la validation métier et la décision d’exploitation restent ouvertes : la mission n’est **pas déclarée terminée ou vérifiée unilatéralement**. MES-027 n’a pas été commencée.

## Identification et environnement

- **Mission / cas / exigence** : [MES-026](../missions/MES-026.md) / ADM-02 — un administrateur configure un atelier et libère un OF sans SQL manuel.
- **Commit de départ** : `fe85d5e19b25bfbd9ecbb9f66bc043605ee0bc14` (`main`, intégration de MES-025).
- **Branche** : `vibe/mes-026-administration-85f0fb`.
- **Commit de code testé** : `55189ff20fd36e0e18bb53a92a1cc2d6a6ed536f` (`feat(MES-026): administrer l’atelier et les accès locaux`).
- **Commit de preuve** : commit documentaire distinct ; seule la présente preuve et ses contrôles documentaires sont ajoutés après les exécutions sur le commit de code.
- **Version intégrée / CI distante** : non disponible au moment de la recette locale.
- **Exécution** : 2026-12-28, Node.js 22.24.0 (version ≥ 22 acceptée par le dépôt), pnpm 12.23.0, Next.js 16.5.3, PostgreSQL 17.12, Python 3.12.16, OR-Tools 9.15.6755 et Playwright/Chromium 1.66.1.
- **Jeu MICRO ADM-02** : deux sections, une machine à deux slots, un groupe de deux alternatives, horaire de nuit 22 h–06 h et exception ; GAM-02 de quatre opérations totalisant 39 600 s ; deux OF ; avancement calculé puis corrigé. Les révisions sont valides de 2020 à 2030 pour ne pas dépendre de l’horloge du serveur. Le passage à l’heure d’été utilise la nuit du 27 au 28 mars 2027. La graine 42 est utilisée pour le raccordement SNP-02 distinct.
- **Isolation** : cluster PostgreSQL jetable sur `127.0.0.1:55432`, bases `mespa_mes026_final`, `mespa_mes026_browser`, `mespa_mes026_recovery` et `mespa_mes026_migration`. Next écoute uniquement sur `127.0.0.1:3100` ou `127.0.0.1:53026` ; l’origine navigateur est `http://localhost:53026`. Aucun tunnel, listener public, déploiement ou base distante. Les identifiants de connexion et secrets jetables ne sont pas consignés.

## Préparation, reproduction et nettoyage isolé

```sh
corepack pnpm install --frozen-lockfile
python3 -m venv /tmp/mespa-mes026-venv
/tmp/mespa-mes026-venv/bin/pip install -r solver/prototype/requirements.txt
corepack pnpm --filter @mespa/web exec playwright install chromium

export DATABASE_URL='postgres://USER:PASSWORD@127.0.0.1:55432/mespa_mes026_final'
export MESPA_PYTHON='/tmp/mespa-mes026-venv/bin/python'
export MESPA_SESSION_SECRET='REMPLACER_PAR_UN_SECRET_JETABLE_DE_32_CARACTERES_MINIMUM'
export NEXT_TELEMETRY_DISABLED='1'
corepack pnpm db:migrate
corepack pnpm db:status
corepack pnpm -r --filter './packages/**' --filter './solver/**' --if-present build
```

`USER:PASSWORD` et le secret ci-dessus sont des marqueurs expurgés, pas des identifiants livrés. Les bibliothèques système requises par Chromium ont été installées dans le sandbox avant le test. Les migrations `0001` à `0013_administration` sont appliquées. Les suites destructrices sur `mespa_mes026_final` sont exécutées séquentiellement. Les bases de récupération et de migration exigent un nom loopback dédié et une variable d’autorisation explicite de réinitialisation.

Les serveurs Next de SNP-02 et Chromium sont arrêtés après chaque essai. La base SEC-01 jetable et son rôle temporaire sont supprimés. Le cluster jetable est arrêté après les contrôles avec :

```sh
sudo -n -u postgres /usr/lib/postgresql/17/bin/pg_ctl \
  -D /var/lib/postgresql/17/mes026 -m fast stop
```

### Défauts reproduits avant correction

Sur le commit de départ, l’accueil annonçait des composants futurs et `x-mespa-user` remplacait une session vérifiable. La création d’un second slot heurtait une contrainte unique, les groupes d’alternatives n’étaient pas consommés et les durées de réglage/démarrage pouvaient être omises. La route Unicode `/amorçage` répondait 404 sous sa forme encodée, des providers CSRF imbriqués invalidaient la déconnexion, et des lectures d’administration débordaient la section ou la ressource autorisée. Les anciens scripts SNP-02/PERF-01 utilisaient encore l’en-tête d’identité supprimé. Enfin, le raccord HTTP → worker échouait sur des timestamps PostgreSQL à millisecondes avec `invalid-input` avant la projection conservative documentée.

## Résultat après correction

| Cas | Attendu indépendant | Observé avant | Observé après sur `55189ff` | État | Preuve reproductible |
|---|---|---|---|---|---|
| Amorçage et session | Installation unique, Argon2id, MFA, CSRF, expiration, révocation et déconnexion persistants | Identité client acceptée, pas de parcours complet | Premier admin global créé une fois ; MFA et clavier exercés ; refus de connexion génériques 401 ; session et données conservées après vrai redémarrage Next ; logout 200 puis session révoquée | Réussi | [`administration.spec.ts`](../../apps/web/browser/administration.spec.ts), [`administration-http.test.ts`](../../apps/web/test/administration-http.test.ts) |
| Corps et erreurs HTTP | Limite en octets réels, contrats stricts et erreurs internes non divulguées | Compteurs liés à `Content-Length` et messages bruts possibles | Lecteur streaming 64 Kio comptant l’UTF-8 réel ; `LogoutLocal` strict ; erreur interne générique ; propriétés inconnues refusées | Réussi | [`json-body.test.ts`](../../apps/web/lib/json-body.test.ts), [`erreurs.test.ts`](../../apps/web/lib/erreurs.test.ts) |
| Utilisateurs et portées | Droits globaux/site/section/ressource déduits par le serveur ; dernier admin global protégé | Fuites inter-sections et admin implicitement habilité APS | Listes, calendriers, révisions et audit filtrés ; admin limité à M-A ne voit pas SECTION-B ; `admin` seul ne peut pas engager ; dernier admin global non désactivable | Réussi | [`administration.test.ts`](../../packages/persistence/test/administration.test.ts), parcours admin ressource Chromium |
| Organisation et groupes | Multi-slots sans doublon local, désactivation datée et alternatives figées à la publication | Contrainte unique sur le second slot, groupes non consommés | Deux slots acceptés ; doublons refusés ; groupe résolu côté serveur puis matérialisé dans `routing_step_slot` ; huit liens figés sur REV-A (quatre opérations × deux slots) | Réussi | Migration 0013, tests persistance et navigateur |
| Calendrier et fuseaux | Nuit, exception, fuseau de chaque site et états distincts | Premier fuseau appliqué à toutes les lignes, durées supposées fixes | `OUVERT`/`FERME`/`ZERO`/`INCONNU` affichés ; nuit DST `2027-03-27T21:00:00Z` → `2027-03-28T04:00:00Z` = **7 h** ; chevauchement de calendrier refusé par PostgreSQL | Réussi | [`calendrier.test.ts`](../../packages/domain/test/calendrier.test.ts), [`timezones.test.ts`](../../apps/web/lib/timezones.test.ts), Chromium |
| Gamme immuable | Durées explicites, précédence et alternatives réelles, publication à version optimiste | Durées par défaut et publication sans contrôle final suffisant | GAM-02 = **39 600 s** ; publication REV-B après REV-A ; ancienne publication refusée **412 `VERSION_STALE`** et reste `DRAFT` ; premier OF inchangé après REV-B | Réussi | [`gamme.test.ts`](../../packages/domain/test/gamme.test.ts), [`administration-http.test.ts`](../../apps/web/test/administration-http.test.ts) |
| OF et avancement | Deux libérations figées, charge serveur et correction auditée persistante | Pas de parcours sans SQL | Deux OF de 39 600 s ; reste calculé **5 400 s**, correction **900 s** d’origine `reste-valide` ; rechargement et redémarrage conservent la valeur ; un audit de correction | Réussi | Chromium et cas `publie GAM-02, libère deux OF` |
| Deux onglets et reprise | Une seule écriture sur la version initiale ; formulaire perdant conservé puis resynchronisé | Concurrence navigateur non démontrée | Deux pages Chromium partagent la vraie session et modifient M-A simultanément : statuts **200/412**, code `VERSION_STALE`, une seule mutation ; saisie perdante conservée, puis version gagnante relue après reload | Réussi | [`administration.spec.ts`](../../apps/web/browser/administration.spec.ts), lignes du bloc `secondPage` ; test service `accepte une seule écriture…` |
| Rôles versionnés et idempotence | Attribution/révocation et commandes à effet relues avec version et reçu | Versions utilisateur non vérifiées | Grant puis revoke incrémentent `lock_version` ; anciennes versions refusées 412 ; rejeu identique restitué, contenu différent refusé 409 sans mutation | Réussi | [`utilisateurs.ts`](../../packages/persistence/src/utilisateurs.ts), tests HTTP et persistance |
| Récupération locale | Double approbation, cible global admin, reset MFA/mot de passe, révocation et audit sans secret | Pas de procédure bornée | Cinq tests réussis : refus sans approbation, refus non-loopback, réussite, cible refusée auditée ; aucun secret dans les reçus | Réussi | [`recovery.test.mjs`](../../scripts/recovery.test.mjs) |
| Migration et retour | Préserver l’existant, contraintes réelles et retour sans perte publiée | Migration 0013 absente | **7/7** tests : 0012→0013, deux slots, chevauchement refusé, refus de `down` sur global/groupe/multi-slots/preuve, puis `down/up` avec révision publiée conservée | Réussi | [`mes-026-migration.test.mjs`](../../scripts/mes-026-migration.test.mjs) |
| Anciens consommateurs | Vraie session/CSRF et timestamps compatibles avec CP-SAT | `x-mespa-user`, puis `invalid-input` sur les millisecondes | SNP-02 HTTP → PostgreSQL → worker → CP-SAT réussi, segment 3 600 s vérifié `original-snapshot` et rejeu identique ; PERF-01 exige `MESPA_SESSION_COOKIE` ; projection conservative et segments figés exacts | Réussi | [`snp-02.test.mjs`](../../scripts/snp-02.test.mjs), [`simulation.test.ts`](../../apps/worker/test/simulation.test.ts) |
| États vide, valide et refusé | Parcours clavier et messages textuels non uniquement colorés | Accueil sans état utile | Captures synthétiques relues : état vide, avancement valide et champ en erreur avec focus ; libellés `Interruptible` et `Pauses` accessibles | Réussi | [01-vide](MES-026-captures/01-vide.png), [02-valide](MES-026-captures/02-valide.png), [03-refuse](MES-026-captures/03-refuse.png) |

## Commandes et résultats sur le commit de code

### Commandes minimales de la mission et scénarios spécifiques

```sh
corepack pnpm --filter @mespa/application test
corepack pnpm --filter @mespa/persistence test
corepack pnpm --filter @mespa/web test

corepack pnpm --filter @mespa/web exec vitest run test/administration-http.test.ts
corepack pnpm test:recovery
corepack pnpm test:migration
node --test scripts/snp-02.test.mjs
node --test scripts/sec-01.test.mjs
corepack pnpm --filter @mespa/web test:browser
```

Variables dédiées selon le cas : `DATABASE_URL` vers la base jetable correspondante, `MESPA_PYTHON`, `MESPA_SESSION_SECRET`, `MESPA_RECOVERY_TEST_ALLOW_RESET=1`, `MESPA_MIGRATION_TEST_ALLOW_RESET=1` et `MESPA_BROWSER_ALLOW_RESET=1`. Ces autorisations ne sont valides que pour les bases loopback dont le nom impose le suffixe de test.

Résultats finaux :

- application : **3 fichiers, 22/22 tests** ;
- persistance : **10 fichiers, 45/45 tests**, dont **7/7** dans `administration.test.ts` ;
- web : **10 fichiers, 48/48 tests**, dont **6/6** dans `administration-http.test.ts` ;
- récupération : **5/5**, migration : **7/7**, SNP-02 : **1/1**, SEC-01 : **4/4** ;
- Chromium de production : **1/1 test réussi en 23,9 s**, corps du test **21,8 s**, zéro réponse mockée, avec deux onglets et redémarrage réel.

Aucun cas ADM-02 n’est ignoré dans ces exécutions finales. Les échecs de diagnostic initiaux — mauvaise origine CSRF, confirmation de dialogue absente sur le second onglet, mauvais répertoire Python et base SEC-01 non isolée — ont été corrigés dans le scénario ou l’environnement puis rejoués ; ils ne sont pas comptés comme réussites.

### Contrôles communs

```sh
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
(cd solver/prototype && /tmp/mespa-mes026-venv/bin/python -m unittest discover -s tests)
node --test scripts/opt-04.test.mjs scripts/hum-02.test.mjs scripts/pri-02.test.mjs
node --test scripts/recette.test.mjs
node scripts/check.mjs
git diff --check
git diff --cached --check
```

Sur `55189ff20fd36e0e18bb53a92a1cc2d6a6ed536f` :

- ESLint et typage strict : réussis ;
- `pnpm test` : **385 tests Vitest et 9 tests Node réussis, zéro ignoré** — application 22, contrats 27, domaine 129, persistance 45, adaptateur 53, web 48 et worker 61 ;
- `pnpm build` : paquets, adaptateur, worker et build Next.js de production réussis, routes `/amorcage`, `/connexion`, `/administration` et API associées comprises ;
- Python : **35/35** ; scripts OPT-04/HUM-02/PRI-02 : **8/8** ; recette Node seule : **5/5** ;
- installation `--frozen-lockfile` : réussie ;
- `node scripts/check.mjs` sur l’arbre documentaire final : **65 documents, 366 liens locaux, 31 tâches et 39 cas vérifiés** ; `git diff --check` et `git diff --cached --check` : réussis.

### Migration et retour arrière

Le test dédié part réellement de `0012`, insère un site, une section, un slot, un utilisateur, une révision et une gamme publiés, puis applique `0013`. Il vérifie les données conservées, les deux slots, le refus de chevauchement et les gardes de retour. Un `up → down → up → status` complet de `0001` à `0013` a également réussi sur base neuve. Le retour refuse les affectations globales, les multi-slots incompatibles, les brouillons utilisant des groupes et les nouvelles preuves d’avancement qui seraient perdues. Il ne supprime jamais une révision publiée.

## Fonctionnalités implémentées, testées, non vérifiées et restantes

### Implémentées et testées localement

- Amorçage local unique, connexion Argon2id/TOTP, sessions PostgreSQL révocables, CSRF, cookies durcis, expiration et déconnexion ;
- Administration scopée des utilisateurs, sites, sections, ressources, slots, groupes, calendriers, effectifs, articles, gammes, OF et avancement ;
- Navigation et lectures filtrées par droit, protection du dernier admin global et absence de droit APS implicite pour `admin` ;
- Groupes matérialisés à la publication, gamme et instantanés d’OF immuables, versions optimistes, idempotence, audit et outbox ;
- Migration réversible avec gardes, récupération locale approuvée et auditée, contrats Zod/OpenAPI et consommateurs HTTP/worker adaptés ;
- Parcours Chromium complet, deux onglets concurrents, persistance après redémarrage et captures synthétiques relues.

### Non vérifiées ou hors périmètre

- CI distante sur le candidat intégré, revue humaine, validation métier signée et décision de mise en production ;
- `corepack pnpm compose:config` : **non exécuté avec succès** car le binaire `docker` du sandbox répond `unknown command: docker compose` / `unknown shorthand flag: 'f'` ; le plugin Compose est absent. Ce contrôle devra être rejoué sur le runner qui fournit Compose ;
- Recette sur **deux navigateurs distincts** MES-029 : le présent essai utilise deux onglets dans un même Chromium, ce qui ne remplace pas E2E-02 ;
- Raccordement final des profils de scénarios MES-028, Gantt MES-027, volumes ATELIER/CALCUL/VOLUME, mesures de charge et RPO/RTO ;
- Audit complet avec lecteur d’écran et validation ergonomie métier : le clavier, les libellés et les messages ont été testés, pas tous les dispositifs d’assistance ;
- Coupure TCP chronométrée et pilote sur site. Le redémarrage de processus et la persistance sont prouvés, pas une perte réseau réelle.

### Restant à réaliser

Obtenir la CI et la revue du candidat, rejouer Compose sur un runner équipé, consigner les liens d’exécution dans la PR et lever les réserves de la revue. MES-027 ne pourra commencer qu’après intégration et revue de MES-026. MES-028, MES-029, les volumes industriels et le pilote restent des missions distinctes et n’ont pas été commencés ici.

## Conclusion

L’essai prouve localement qu’un administrateur peut, depuis PostgreSQL vierge migré et avec les seuls écrans, créer deux sections et une machine à deux slots, configurer la nuit et une exception, publier GAM-02, libérer deux OF et corriger un avancement sans SQL manuel. Il prouve aussi les refus hors portée, les versions obsolètes, le figement historique, la récupération auditée, la migration et la concurrence réelle entre deux onglets. Il ne prouve ni l’intégration CI, ni la validation métier, ni les deux navigateurs, ni les volumes ou l’exploitation. Le statut demandé reste **en revue technique locale**.
