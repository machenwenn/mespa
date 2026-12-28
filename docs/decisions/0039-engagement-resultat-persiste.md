# ADR 0039 · Engagement depuis le résultat persisté et les révisions vivantes

- **Date** : 2026-12-28
- **Statut** : acté pour MES-025, preuve technique locale en revue
- **Lié à** : MES-025, ENG-02, ADR 0024, 0026, 0028, 0034 et 0038

## Problème observable

La prévisualisation historique acceptait des segments et un contexte de l’appelant. Une empreinte comparée à sa propre copie ne démontrait ni la fraîcheur des référentiels ni l’identité du résultat montré. Le jeton n’était lié ni à l’acteur ni à une expiration, `If-Match` était absent et la restauration directe écrivait une version sans proposition préalable. Une application partielle pouvait aussi consommer des OF exclus ou perdre des segments hors horizon.

## Options évaluées

| Option | Avantages | Coûts et risques | Décision |
|---|---|---|---|
| Faire confiance au résumé du navigateur | Peu de code | Segments, dates, statuts et sélection non autorisés | Rejetée |
| Comparer seulement l’empreinte stockée | Lecture simple | La copie peut être altérée avec sa propre référence et ne prouve pas l’état vivant | Rejetée |
| Relire le résultat exact, reconstruire l’état vivant et recomposer sous verrous | Autorité serveur, preuve rejouable, détection des révisions | Double contrôle et protocole de verrouillage à maintenir | Retenue |
| Réutiliser le jeton sans lier le résumé | Moins de stockage | Le plan montré peut différer de celui appliqué | Rejetée |

## Décision

`previsualiserApplicationSimulation` et `appliquerSimulation` lisent `simulation_result` avec le même `PoolClient` que la recomposition. Ils contrôlent la section, le parent, le cycle, le job, le profil courant, les empreintes métier/paramètres/stockage et la preuve `original-snapshot`. Les segments proviennent exclusivement de `segmentsDeResultatIndustriel` sur la photographie originale. Toute propriété client de segments, dates, scores, statuts ou versions est refusée par les schémas stricts.

La sélection est triée et validée comme un ensemble non vide d’OF entiers. Une exclusion produit un refus motivé sans jeton ; aucun OF n’est ajouté ou retiré implicitement. Le plan recomposé est contrôlé par `verifierRecompositionOriginal`, qui réutilise le contrôle physique MES-024 sur la photographie vivante : réservations, successeurs, précédences multiples, réglages, phases, calendriers, effectifs, verrous et gel. Les indicateurs et effets de voisinage sont calculés depuis les mêmes segments.

Le jeton persisté lie :

- l’acteur et la sélection canonique ;
- la version et l’identifiant du plan attendu ;
- le résultat exact, son empreinte et les empreintes d’entrée ;
- le profil et sa version ;
- le résumé affiché, par une empreinte recalculée à l’application ;
- la date d’expiration.

L’application exige le même jeton et la même sélection, un motif, `If-Match` et `Idempotency-Key`. Une version HTTP périmée produit 412 ; une révision métier, une preuve ou un jeton expiré produit 409 ; une commande invalide produit 422 ; une précondition absente produit 428. La réponse contient `correlationId` et `recoveryAction`. Les droits sont revérifiés avant la restitution d’un reçu.

Après une application partielle, la simulation est consommée. Les OF non appliqués sont retournés dans `remainingWorkOrderIds` et `variantRequired`, mais aucune variante n’est créée implicitement : le client doit demander une nouvelle simulation avec `parentSimulationId`.

## Protocole transactionnel

```mermaid
sequenceDiagram
  participant C as Commande
  participant P as PostgreSQL
  participant D as Domaine MES-024
  C->>P: Droits courants puis reçu d(idempotence)
  C->>P: Verrou de simulation ou version cible
  C->>P: Verrous des sections triées
  C->>P: Verrous des groupes partagés triés
  C->>P: Verrous des dernières versions triées
  C->>P: Relecture du résultat exact et de la preuve
  C->>P: Reconstruction de la photographie vivante
  C->>D: Vérification originale et plan recomposé
  C->>P: Version, segments, différences et projection active
  C->>P: Jeton consommé, OF appliqués, reçu, audit et outbox
  P-->>C: Un seul commit ; tout refus annule tout
```

Le reçu est recherché avant tout refus de jeton consommé et revérifié après les verrous. Les chemins de déplacement, maintenance, effectif, avancement, verrou, profil et restauration utilisent `verrouillerPerimetreSections`. La projection active conserve sa contrainte d’exclusion PostgreSQL, y compris sur une plage initialement vide. Les refus sont audités après rollback, séparément de la transaction annulée.

Les engagements externes consomment la capacité sans être recopiés dans le plan local. Les opérations réalisées sont conservées avec leurs phases réelles. Les segments hors horizon des OF non retenus sont préservés ; une sélection qui les toucherait est refusée au lieu d’être tronquée.

## Abandon et restauration

L’abandon prend les mêmes verrous, invalide les jetons non consommés, annule les jobs encore actifs et écrit un audit sans événement d’engagement. La restauration utilise `plan_restore_preview` : version cible, diff, acteur, motif, référence temporale, version courante et empreintes. `POST /versions/{id}/restore-preview` crée la proposition ; `POST /versions/{id}/restore` ne fait que la confirmer avec les mêmes préconditions que l’engagement. L’ancienne commande directe est dépréciée et refusée avec 428, `Deprecation: true` et l’action `restore-preview`.

## Compatibilité et retour arrière

La migration additive `0012_engagement_resultat` ajoute les rattachements de jetons et la table de restauration. Les anciens jetons restent lisibles avec les nouveaux champs nuls, mais ne sont pas engageables : une nouvelle prévisualisation est requise. Les anciennes versions de planning et les résultats restent consultables. Le `down` supprime uniquement les objets de la migration et doit être précédé d’un inventaire des jetons et restaurations.

En cas de régression, suspendre les engagements et restaurations, conserver le dernier plan validé et les preuves en lecture, puis restaurer une version applicative compatible. Ne jamais réactiver les segments client ou une restauration directe comme solution de repli.

## Preuves et limites

Le [rapport ENG-02](../recette/MES-025-preuve.md) consigne les exécutions HTTP → CP-SAT → PostgreSQL → outbox, les concurrences avec barrières, le rollback après segments, les révisions vivantes, le groupe partagé et la migration. La revue humaine et la CI du candidat restent distinctes de la preuve locale. Cela ne certifie ni l’optimalité mathématique, ni les volumes ATELIER/CALCUL/VOLUME, ni le parcours deux navigateurs de MES-029.

Réviser cette décision si un nouveau chemin d’écriture ne prend pas les verrous, si le contrôleur MES-024 change de version, si un format de jeton évolue ou si les mesures de charge imposent un verrouillage plus fin.
