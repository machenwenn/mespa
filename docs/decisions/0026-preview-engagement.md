# ADR 0026 · Prévisualisation et engagement transactionnel des simulations

- **Date** : 2027-01-11
- **Statut** : Acté
- **Tâche** : MES-013 (dépend de MES-011, MES-012)
- **Preuves** : SEL-01, TX-01 (application), SIM-01 sur PostgreSQL réel

## Problème observable

Une simulation APS produit un plan complet proposé. L'ordonnanceur doit pouvoir
n'en appliquer qu'une partie — des OF entiers sélectionnés — sans toucher aux
engagements des OF écartés. La confirmation doit être liée à la sélection
exacte prévisualisée, à la version du plan et à l'empreinte de l'entrée, et
s'effectuer dans une seule transaction (REQ-GANTT-005).

## Options évaluées

| Option | Avantages | Inconvénients | Coût |
|---|---|---|---|
| **A. Jeton de prévisualisation persisté** (retenue) | Lien fort sélection/version/empreinte ; revalidation à l'application ; idempotence par reçu | Table supplémentaire ; jeton à consommer | Faible |
| B. Revalidation seule à l'application | Pas de table | Pas de lien avec ce qui a été montré ; risque de divergence | Faible |
| C. Verrou optimiste par ETag HTTP seul | Simple | Ne couvre pas l'empreinte d'entrée ni la sélection exacte | Faible |

## Décision

**Option A.** La prévisualisation recompose le plan (segments des OF sélectionnés
remplacés par les propositions, engagements des OF écartés conservés), revalide
l'ensemble et persiste un jeton dans `simulation_preview` lié à :

- la sélection exacte d'OF (`work_order_ids`),
- la version courante du plan (`plan_version_id`, `plan_version_number`),
- l'empreinte de l'entrée de simulation (`input_fingerprint`),
- le résumé (modifications, exclusions, segments recomposés).

L'application (`appliquerSimulation`) s'effectue dans **une seule transaction** :

1. reçu d'idempotence (rejeu identique restitué) ;
2. verrou `FOR UPDATE` de la simulation, puis contrôle du cycle `DRAFT` ;
3. droits `aps.apply` sur la section ;
4. verrou de section et de version courante (ordre stable, même protocole que
   les commandes manuelles de MES-011) ;
5. vérification du jeton : sélection identique, version identique, empreinte
   identique, jeton non consommé ;
6. relecture de l'état engagé et des exceptions datées, revalidation complète
   du plan recomposé (le gel ne s'applique qu'au delta) ;
7. écriture atomique : nouvelle `plan_version` (source `aps`), segments,
   `plan_change`, projection active, consommation du jeton, trace des OF
   appliqués (`simulation_applied_order`), transition `DRAFT → APPLIED`,
   audit et outbox.

Au premier conflit, tout est annulé (409 métier, 412 version périmée). La trace
du refus est écrite hors de la transaction annulée.

## Conséquences

- **Compatibilité** : aucune rupture ; les tables sont additives (migration 0006
  réversible). Les helpers transverses de `planning.ts` (droits, verrous,
  reçus, audit, outbox) sont exportés pour réutilisation.
- **Domaines** : `recomposerPlanSelection` (pur, sans infrastructure) dans
  `packages/domain` ; `previsualiserApplicationSimulation` et
  `appliquerSimulation` dans `packages/persistence/src/engagement.ts`.
- **Concurrence** : deux applications concurrentes du même jeton → une seule
  réussit (verrou sur la simulation + jeton consommé). Un déplacement manuel
  concurrent entre prévisualisation et application → `VERSION_STALE`.
- **Exécutions de tests** : `fileParallelism: false` sur les configs vitest de
  `packages/persistence` et `apps/worker` (base PostgreSQL partagée).

## Retour arrière

`pnpm db:rollback` supprime `simulation_applied_order` puis `simulation_preview`.
Le code applicatif ajouté est isolé dans `engagement.ts` et la fonction domaine
`recomposerPlanSelection` ; leur retrait ne touche pas l'existant.

## Mise à jour MES-025

L'[ADR 0039](0039-engagement-resultat-persiste.md) remplace la confiance dans les segments et le résumé de l’appelant par la relecture du résultat vérifié et la reconstruction de la photographie vivante dans la transaction. Le jeton lie désormais l’acteur, le résultat exact, le profil, les empreintes, le résumé et une expiration. `If-Match` est obligatoire ; 412 est réservé à la version HTTP et 409 aux révisions métier. La migration additive 0012 conserve les anciens jetons en lecture seule non engageable.

## Condition de révision

Réviser si le besoin d'application multi-sections ou de sélection intra-OF
(opérations individuelles plutôt qu'OF entiers) émerge du pilote (MES-017).
