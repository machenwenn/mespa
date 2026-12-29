# Contrat REST et flux SSE

Contrat cible. Les schémas et routes du lot 1 sont alignés sur [MES-020](../missions/MES-020.md) pour la photographie et restent à aligner sur [MES-025](../missions/MES-025.md) pour l'engagement complet. Toutes les routes utilisent le préfixe `/api/v1` et les portées site, section et ressource. UUID, timestamps ISO avec décalage, durées entières en secondes. Ne jamais faire confiance au périmètre envoyé par le client.

| Méthode et chemin | Droit minimal | Effet attendu |
|---|---|---|
| POST `/work-orders` et `/work-orders/{id}/release` | `work-order.create` puis `work-order.release` | Créer puis figer la gamme |
| GET `/sections/{id}/plan?from=…&to=…&cursor=…` | `planning.read` | Projection fenêtrée avec ETag, curseur, version et horodatage |
| POST `/operations/{id}/move` | `planning.move` | Translation stricte. Exiger aussi `planning.lock` si verrou demandé |
| POST `/operations/{id}/assign` | `planning.move` | Affectation initiale distincte, slot éligible et fin calculée par le serveur ; exiger aussi `planning.lock` si verrou demandé |
| POST `/operations/{id}/locks` et DELETE `/locks/{id}` | `planning.lock` | Ajouter ou retirer selon la portée et le motif |
| POST `/simulations` | `aps.simulate` | 202, identifiants de simulation et de job, URL de suivi |
| GET `/sections/{id}/scenarios` | `aps.read` | Liste keyset des scénarios persistés, 50 au maximum par page |
| GET `/sections/{id}/scenario-options` | `planning.read` | OF, opérations, ressources, slots et permissions réels pour le paramétrage |
| GET `/sections/{id}/profiles` | `aps.profile.read` | Versions immuables et métadonnées de publication autorisées |
| POST `/sections/{id}/profiles` | `aps.profile.publish` | Publication conditionnelle, auditée et idempotente d'un profil |
| POST `/sections/{id}/profiles/preview` | `aps.profile.read` | Classement chiffré de deux OF, sans mutation |
| GET `/simulations/{id}` et `/jobs/{id}` | `aps.read` | Entrée, résultat, preuve, indicateurs et statuts ; progression nullable jamais inventée |
| POST `/simulations/{id}/preview` | `aps.read` | Recomposer le plan pour les OF sélectionnés, retourner résumé et jeton lié aux versions |
| POST `/simulations/{id}/apply` | `aps.apply` et droits du périmètre | Confirmer exactement la sélection prévisualisée |
| POST `/simulations/{id}/discard` | `aps.discard` | Abandon audité |
| GET `/sections/{id}/versions` | `planning.history` | Versions et différences autorisées |
| POST `/versions/{id}/restore-preview` | `planning.restore` | Créer une proposition de restauration soumise à validation |
| POST `/versions/{id}/restore` | `planning.restore` | Confirmer le jeton et créer une nouvelle version après revalidation vivante |
| GET `/sections/{id}/compare?from=…&to=…` | `planning.history` | Comparer deux versions par indicateurs et écarts signés |
| GET `/sections/{id}/events` | `planning.read` et filtrage par événement | Flux SSE authentifié |

La projection de plan expose aussi `operations`, `unplaced`, `diagnostics` et `totalRemainingSeconds`. Chaque segment peut porter `phases` (`setup`, `startup`, `run`, `unallocated`) pour revalider les cumuls humains ; ces données sont relues depuis la persistance, jamais acceptées dans le corps d'un déplacement. Les opérations sont lues depuis les instantanés figés, jamais reconstituées depuis le corps client. `includeCompleted=true` rend l'historique des OF terminés consultable avec le même droit de lecture. Un segment historique non résolu porte `orderId: null` et reste inventorié dans `legacy_operation_inventory`.

## Contrats du lot 2

### Gantt interactif, déplacements et SSE · GNT-02

La projection `GET /sections/{id}/plan` est limitée à 90 jours et lit uniquement la version active. `limit` vaut 200 par défaut et 1 000 au maximum ; `cursor` pagine les segments par `(startAt, operationId, slotId)`. `operationId` prépare tous les segments de l’opération, y compris hors écran, et `operationComplete` indique la fin de cette lecture. `search` est borné à 200 caractères. Les non-places ont leurs propres `unplacedCursor` et `unplacedLimit` (100 au maximum). `sourceRevision` empreinte section, ressources, calendriers, effectifs, opérations, références et verrous : tout changement pendant une pagination produit `REVISION_STALE` et impose une nouvelle lecture.

La réponse expose les ressources et leurs exceptions, les verrous, les zones, les dépendances en lecture seule, le détail des OF et opérations, `slotLoads` et `workforceCurve`. Les charges et besoins sont coupés à la fenêtre sans modifier les segments. `availableSeconds:null` et `capacityState:"unknown"` signifient une capacité absente, jamais une capacité infinie ou une valeur inventée ; une plage vide produit `zero`.

`POST /operations/{id}/move` accepte exactement `schemaVersion`, `startAt`, `lock` et `reason` (1 000 caractères au maximum). `POST /operations/{id}/assign` accepte exactement `schemaVersion`, `slotId`, `startAt`, `lock` et `reason`. La section est dérivée de l’opération par le serveur. La translation conserve tous les segments et leur géométrie ; l’affectation initiale vérifie l’éligibilité et calcule fin et phases depuis la charge figée. Les deux commandes exigent session, CSRF, `If-Match: "plan-N"` et `Idempotency-Key` UUID. Un succès retourne `MoveResult` avec la version réellement créée ; un rejeu identique retourne `rejoue:true`.

`POST /operations/{id}/locks` et `DELETE /locks/{id}` utilisent les mêmes préconditions et un motif. La pose conserve auteur, périmètre et version sans créer de version de plan ; le retrait est audité. Les erreurs `CONFLICT` portent les violations stables dans `violations`, notamment `LOCK_CONFLICT` et `CALENDAR_CAPACITY`. Après 409 ou 412, le client relit l’état courant, conserve l’intention et exige une nouvelle confirmation distincte.

Le flux `GET /sections/{id}/events` lit l’outbox sans la consommer pour chaque abonné. Il accepte `Last-Event-ID` ou `lastEventId`, envoie un signal de vie toutes les 15 s et interroge les nouveautés toutes les 2 s, avec rattrapage borné à 50 ms après une page de 100 événements. Un curseur invalide ou expiré produit `plan.reset`. Le navigateur déduplique, reporte le rendu pendant un glissement, gère `offline`/`online` et utilise au plus six replis périodiques de 10 s avant de continuer à tenter le SSE. Les choix sont tracés dans l’[ADR 0041](../decisions/0041-gantt-interactif.md) et la [preuve GNT-02](../recette/MES-027-preuve.md).

### Scénarios, comparaison et restauration · CMP-02

`GET /sections/{id}/scenarios` accepte `limit` entre 1 et 50 et un `cursor` keyset opaque. La liste et le détail séparent cycle, job, statut solveur et vérification indépendante. `job.progress` vaut `null` lorsqu’aucune progression n’est mesurée ; `elapsedSeconds` provient des timestamps et `budgetSeconds` de l’entrée persistée. `GET /sections/{id}/scenario-options` lit les OF `RELEASED` ou `IN_PROGRESS`, leur nombre d’opérations, les ressources, les slots, la version courante et les permissions. Aucune opération, capacité ou progression de remplacement n’est créée par ces lectures.

La comparaison du navigateur porte sur la référence engagée et deux variantes au maximum. Section, date de référence, horizon, sélection, version de plan et empreinte métier doivent correspondre. Les hypothèses et paramètres divergents restent affichés. Seuls les résultats `OPTIMAL` ou `FEASIBLE` avec preuve `ACCEPTED` alimentent les différences et le classement ; `UNKNOWN`, `INFEASIBLE` et les résultats refusés restent consultables comme diagnostics, sans plan vide ni indicateur déduit. Les indicateurs sont calculés par `packages/domain/src/indicateurs.ts`, avec zéro distinct de non calculable, écarts signés et opération multisegment comptée une fois.

`parameters.deterministicTimeBudget` est un nombre positif facultatif, distinct de `timeBudgetSeconds`. Il est conservé dans la photographie et dans sa relecture, donc dans l’empreinte de paramètres. La sélection d’OF entiers, le profil et la version référence invalident toute prévisualisation affichée qui ne correspond plus. Preview, apply, discard et restore réutilisent les jetons ENG-02, les droits courants et les empreintes vivantes ; une hypothèse de capacité non réalisée interdit l’engagement et un reliquat exige une variante liée explicite.

`GET /sections/{id}/versions` expose parent, acteur, motif, horodatage, profil, paramètres, segments et changements. Les phases historiques `null` sont omises dans le contrat au lieu de devenir zéro. Pour une restauration, une allocation absente n’est déduite que pour un segment unique dont les phases vivantes totalisent exactement sa durée ; tout multisegment ou divergence reste refusé. La confirmation crée une nouvelle version après revalidation et invalide les brouillons dont la référence change. La migration 0014 donne au lecteur `aps.read` et `planning.history` sans droit d’écriture. Les choix sont tracés dans l’[ADR 0042](../decisions/0042-scenarios-comparaison.md) et la [preuve CMP-02](../recette/MES-028-preuve.md).

### Administration et accès local · ADM-02

Les pages `/amorcage`, `/connexion` et `/administration` utilisent les routes suivantes. Les schémas stricts sont dans `packages/contracts/src/administration.ts` et le document OpenAPI expose les 20 variantes de `AdminCommand`. La création d’une section initialise son profil APS version 1 dans la même transaction ; `workforce.share` partage un effectif entre deux sections du même site avec les mêmes contrôles de droit, d’audit et d’idempotence.

| Méthode et chemin | Protection et droit | Effet |
|---|---|---|
| GET `/api/v1/auth/csrf` | Aucune session ; jeton aléatoire en corps et cookie | Initialise la double soumission CSRF |
| POST `/api/v1/auth/bootstrap` | CSRF + origine ; installation sans compte | Crée une seule fois le site et l’administrateur global, puis exige le MFA |
| POST `/api/v1/auth/login` | CSRF + origine | Vérifie Argon2id/TOTP et crée une session expirante ; les refus sont génériques |
| POST `/api/v1/auth/mfa` | Cookie `mfa-pending` de 600 s + CSRF | Valide TOTP, révoque le jeton pendant et crée la session |
| POST `/api/v1/auth/logout` | Session + CSRF + contrat strict | Révoque la session courante et audite |
| POST `/api/v1/administration/commands` | Session + CSRF + `Idempotency-Key` UUID + droit courant sur la portée | Exécute la commande dans une transaction avec audit, reçu et outbox requis |
| POST `/api/v1/administration/calendar-preview` | Session + CSRF + `admin.calendar.read` | Retourne les intervalles `OUVERT`, `FERME`, `ZERO`, `INCONNU` sans mutation |
| POST `/api/v1/administration/release-preview` | Session + CSRF + `work-order.read` | Calcule la charge depuis PostgreSQL sans créer d’instantané |

Les cookies de session et de MFA sont HttpOnly, SameSite=Strict et Secure en production. Les sessions sont validées contre leur empreinte SHA-256 en base, leur expiration, leur révocation et l’état actif du compte. `x-mespa-user` n’est jamais accepté. Toute commande POST exige la même valeur dans le cookie et l’en-tête `x-mespa-csrf`, ainsi qu’une origine dont l’hôte correspond à la requête. Le corps JSON est limité à 64 Kio en comptant les octets réellement lus, même sans `Content-Length`.

La portée est déduite par le serveur de l’entité cible. Un droit global explicite couvre les portées locales ; un droit site ou section ne couvre jamais une autre branche. Les écritures utilisent la version optimiste relue, et le rejeu d’une même clé avec le même acteur et le même contenu restitue le reçu. Un contenu différent avec cette clé est refusé. Les simulations `DRAFT` concernées passent à `STALE`, leurs jobs `QUEUED` à `CANCELLED`, et l’événement `simulation.stale` est émis dans la même transaction, filtré par section.

Un brouillon de gamme peut référencer des slots et des groupes d’alternatives. Les triggers vérifient que chaque référence appartient au site de l’article. À la publication, le serveur résout les groupes et matérialise l’union des slots dans `routing_step_slot` ; ensuite, les liens et slots sont immuables. Changer un groupe ne modifie donc ni une gamme publiée ni un OF déjà libéré. Les durées de réglage et de démarrage n’ont aucun défaut : zéro doit être saisi explicitement.

Les dates locales sont résolues dans le fuseau IANA du site, puis échangées et stockées en UTC. Les heures inexistantes ou ambiguës sont refusées. La nuit du passage à l’heure d’été est mesurée en heures écoulées, pas en supposant 24 h par jour. L’avancement conserve séparément le reste validé, le reste recalculé et son origine (`quantite-restante`, `reste-valide` ou travail consommé), avec version de l’opération et motif audité.

Les erreurs internes ne renvoient pas leur message brut. Les choix, limites et preuves sont tracés dans l’[ADR 0040](../decisions/0040-administration-acces-local.md) et la [preuve ADM-02](../recette/MES-026-preuve.md).

### Création de simulation · SNP-02

Le client transmet `schemaVersion`, `sectionId`, `horizonSeconds` (60 s à 90 jours), `profileId`, un libellé de 200 caractères au maximum, des paramètres `seed`/`threads`/`timeBudgetSeconds` bornés, un `deterministicTimeBudget` positif facultatif et au plus 20 hypothèses typées. `workOrderIds` est facultatif, sans doublon et limité à 1 000 UUID ; `parentSimulationId` est facultatif. Les variantes acceptées sont `breakdown` et `overtime` sur une ressource du périmètre avec bornes dans l'horizon, et `urgency` sur un OF sélectionné avec poids positif et `validUntil` facultative.

```json
{
  "schemaVersion": 1,
  "sectionId": "33333333-3333-4333-8333-333333333333",
  "horizonSeconds": 86400,
  "profileId": "44444444-4444-4444-8444-444444444444",
  "workOrderIds": ["55555555-5555-4555-8555-555555555555"],
  "label": "Variante de capacité",
  "parameters": { "seed": 42, "threads": 1, "timeBudgetSeconds": 30 },
  "hypotheses": [{
    "kind": "urgency",
    "label": "OF prioritaire",
    "detail": "Variation simulée sans mutation du référentiel",
    "workOrderId": "55555555-5555-4555-8555-555555555555",
    "weight": 5
  }]
}
```

L'en-tête `Idempotency-Key` est un UUID et le corps est limité à 64 Kio. Le serveur fixe la date de référence, les UUID, les versions, les opérations, les charges et toutes les contraintes depuis PostgreSQL. Il renvoie 202 avec `simulationId`, `jobId`, `inputId`, `revision`, `correlationId` et `statusUrl`. `payload`, entrées brutes, statuts, empreintes, segments proposés et toute propriété inconnue produisent 422 sans création. Un rejeu identique restitue la réponse initiale ; une même clé avec un contenu différent produit 409.

La photographie persistée est en v2 et immuable. L'empreinte métier couvre l'état de base ; celle des paramètres couvre notamment les hypothèses, la graine, les fils, le budget, l'objectif, le parent et le moteur. Les métadonnées volatiles sont séparées dans l'empreinte de stockage. Les anciennes photographies restent consultables mais ne sont ni exécutées ni engagées par défaut.

PostgreSQL peut conserver des millisecondes alors que CP-SAT travaille en secondes entières. La projection rétrécit les fenêtres ouvertes et les disponibilités (début au plafond, fin au plancher), élargit les pannes, arrondit les releases et fins de prédécesseurs au plafond et les échéances au plancher. Les heures supplémentaires sont rétrécies comme les ouvertures. Un segment figé dont les bornes ne sont pas exactement alignées est refusé plutôt que déplacé. Ces conversions ne relaxent aucune contrainte projetée et le contrôleur indépendant revérifie le résultat contre les timestamps exacts de la photographie originale.

### Résultat et preuve · VER-02

`GET /simulations/{id}` expose `resultat.payload.verification` selon le schéma OpenAPI `SolutionVerification` : décision, validité physique, complétude, statut solveur, optimalité déclarée, `optimalityCertified:false`, candidature à l’engagement, instant, corrélation, version du contrôleur, empreintes et violations ordonnées. Un résultat refusé reste lisible avec son diagnostic ; sa présence ne vaut pas acceptation.

Le worker persiste les candidats acceptés en portée `original-snapshot`. Preview et apply exigent une preuve stricte, la version courante du contrôleur et les empreintes de l'entrée et du résultat exact. Une preuve absente, ancienne, altérée ou en portée `supported-constraints` est refusée sans jeton, nouvelle version, segment actif, reçu d'application ou événement d'engagement. Le détail est dans l'[ADR 0038](../decisions/0038-verification-originale.md) et la [preuve VER-02](../recette/MES-024-preuve.md).

Depuis MES-030, `resultat.metrics` est un objet technique facultatif : `queueMs`, `modelMs`, `verificationMs`, `persistenceMs`, `workerId`, `attempt` et `solver` (`wallTimeMs`, `solverWallTimeMs`, `userCpuMs`, `systemCpuMs`, `maxRssKb`, `threads`, `seed`, `budgetSeconds`). Les valeurs non mesurées restent `null`. Les résultats antérieurs exposent `{}`. Ces mesures servent au diagnostic PERF-02 ; elles ne modifient ni les empreintes métier, ni la preuve, ni les droits d’engagement.

### Profils, priorités et stabilité · PRI-02

`GET /sections/{id}/profiles` retourne `schemaVersion`, `sectionId`, `profiles` et `correlationId`. `POST /sections/{id}/profiles` accepte `schemaVersion`, `baseProfileId`, `reason` et un `SchedulingProfileDefinition` complet, avec l'en-tête UUID `Idempotency-Key`. Le profil contient six critères uniques, les protections aux rangs 1/2, les quatre critères métier aux rangs 3 à 6, cinq objectifs dans l'ordre lexicographique et des zones strictement ordonnées. Le corps est limité à 64 Kio. Une base qui n'est plus la dernière version produit 412 ; un rejeu identique restitue la réponse initiale avec `rejoue:true`, et une même clé avec un autre contenu produit 409. La réponse 201 est typée par `PublishProfileResponse`.

`POST /sections/{id}/profiles/preview` accepte exactement deux UUID distincts dans `workOrderIds` et soit `profileId`, soit `profile`, jamais les deux. `referenceDate` et `horizonSeconds` sont facultatifs et bornés. La réponse `ProfilePreviewResponse` donne les deux explications, `firstOrderId`, `secondOrderId`, les critères départageants et la corrélation. Le candidat non persisté porte `profileId:null` et `profileVersion:null`. L'aperçu ne crée aucune photographie, simulation, job ou résultat. Les deux routes refusent une session absente (401), un droit insuffisant (403) et un contenu invalide (422) sans mutation métier.

Les profils publiés ne réécrivent pas les entrées existantes. Les anciennes photographies restent consultables, mais une exécution v2 exige le profil complet. Les zones du dernier profil alimentent aussi le contexte de planification web ; les segments actifs y sont conservés comme références. Le détail des coefficients, objectifs et preuves est dans [la spécification APS](aps.md) et l'[ADR 0037](../decisions/0037-priorites-stabilite.md), avec la [preuve PRI-02](../recette/MES-023-preuve.md).

### Prévisualisation et application

- Prévisualisation · seuls `schemaVersion` et `workOrderIds` sont choisis par le client. Le serveur revalide la preuve du résultat persisté contre la photographie originale, retrouve les segments, recompose le plan et lie la réponse à un jeton. Toute propriété `segmentsProposes` est refusée. Un résultat rejeté, incomplet ou altéré ne produit aucun jeton. La réponse `SimulationPreviewResponse` contient la sélection canonique, `expectedVersion`, `expiresAt`, les différences avant/après, les exclusions motivées, les segments, les indicateurs avant/après/delta et `neighborEffects`. Le jeton lie l’acteur, le résultat exact, le profil et l’empreinte du résumé.
- Application · le corps contient `workOrderIds`, `previewToken` et `reason` ; les en-têtes `If-Match: "plan-N"` et `Idempotency-Key` UUID sont obligatoires. Dans la transaction, le serveur relit l'état pertinent avec le même client PostgreSQL, revalide à nouveau la preuve exacte, compare les empreintes métier et paramètres à la base du scénario et vérifie que les hypothèses sont effectives et autorisées. Une révision ou une preuve différente exige un recalcul. Les engagements externes consomment la capacité sans être recopiés dans le plan local. Un succès publie la version engagée, les OF appliqués, le reliquat et `variantRequired` ; un refus ne consomme pas le jeton et ne crée ni version ni événement. Un rejeu identique autorisé restitue le reçu avec `rejoue:true`.
- Restauration · `POST /versions/{id}/restore-preview` crée une proposition avec diff, version attendue et expiration. `POST /versions/{id}/restore` exige `previewToken`, le même `reason`, `If-Match` et `Idempotency-Key`, puis crée une nouvelle version après les mêmes contrôles vivants. L’ancienne commande directe est dépréciée : sans jeton elle produit 428, `Deprecation: true`, `recoveryAction:restore-preview` et aucune mutation.

L'implémentation MES-020 et ses limites initiales sont tracées dans l'[ADR 0034](../decisions/0034-photographie-aps.md) et la [preuve SNP-02](../recette/MES-020-preuve.md). Depuis MES-021, le format `mespa-industrial-v1` projette les effets temporels des variantes panne et heures supplémentaires dans les fenêtres CP-SAT, avec les créneaux, éligibilités, précédences, réservations et réglages ([ADR 0035](../decisions/0035-contraintes-cpsat.md), [preuve OPT-04](../recette/MES-021-preuve.md)). Depuis MES-022, les segments portent leurs phases et le résultat expose `workforce` par groupe et intervalle ; les cumuls humains locaux sont vérifiés par Python et Node ([ADR 0036](../decisions/0036-personnel-phases.md), [preuve HUM-02](../recette/MES-022-preuve.md)). Le statut 202 ne vaut toujours pas validation métier. Depuis VER-02, tout résultat incomplet, refusé ou portant des contraintes non prises en charge est refusé à la prévisualisation et à l'engagement ; la preuve ne certifie pas l'optimalité mathématique. MES-025 raccorde cet engagement complet au résultat persisté et aux révisions vivantes.

## Exemple de commande de déplacement

```http
POST /api/v1/operations/ab50ce24-5ea7-4803-b399-c65bb516eac7/move HTTP/1.1
Content-Type: application/json
If-Match: "plan-18"
Idempotency-Key: 073d2bf3-8bf2-409c-90ab-95e4116ddc70

{"schemaVersion":1,"startAt":"2027-01-11T09:00:00+01:00","lock":true,"reason":"Créneau confirmé avec l’atelier"}
```

Exemple hors en-têtes de session et CSRF. Schéma strict. Refuser toute propriété inconnue. La réponse fournit la nouvelle version, les segments résultants et la corrélation. Pour l’application, le corps contient `workOrderIds`, `previewToken` et `reason`. La clé d’idempotence est liée à l’acteur, à la commande et au contenu canonique. Rejouer la réponse pour une requête identique encore autorisée. Une même clé avec un contenu différent produit 409.

Erreurs `application/problem+json` avec code stable, titre localisé, statut, détail sûr, paramètres, `correlationId` et action de reprise lorsque pertinent. 401 session absente, 403 droit refusé, 409 conflit ou révision métier, 412 version HTTP `If-Match` périmée, 422 contenu invalide, 428 précondition manquante. Borner corps, tailles de lots, horizon, chaînes et profondeur. Aucun détail d’OF hors portée.

## REQ-SSE-001 · Temps réel

Émettre après validation transactionnelle via une outbox. Identifiant durable ordonné par flux, type et version de contrat. Exemples de types : `plan.committed`, `lock.changed`, `simulation.stale`, `job.progress` et `job.finished`.

```text
id: 1458
event: plan.committed
data: {"schemaVersion":1,"planVersion":19,"scope":"section"}
```

Le client relit les données autorisées, déduplique les événements et refuse les versions régressives. Pendant un glissement, conserver la version initiale et reporter le rafraîchissement. La sauvegarde reste conditionnelle. Envoyer un signal de vie, couper le buffering du proxy et arrêter le flux sur expiration ou retrait des droits. À la reconnexion, reprendre depuis `Last-Event-ID` ou recharger la projection complète si le curseur a expiré. Interrogation périodique de secours en cas d’interruption prolongée. La livraison peut être répétée, les consommateurs sont idempotents.

L’API REST sert au premier jalon. Pour le futur adaptateur ERP SOAP, prévoir contrats de conversion, clé source, ordre, réconciliation des doublons et politique de reprise. Aucun échange avec un ERP réel dans le prototype.
