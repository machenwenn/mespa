# ADR 0041 · Gantt interactif borné, commandes strictes et SSE non destructeur

- Date : 2026-12-28
- Statut : acté pour MES-027, preuve technique locale en revue
- Mission : [MES-027](../missions/MES-027.md) · cas GNT-02

## Problème observable

La page de planning présentait une projection et des routes sans permettre les commandes ni la convergence entre sessions. La lecture SSE consommait les événements du premier abonné, la préparation d’un geste pouvait écraser une intention plus récente et les parcours de tableaux répétés rendaient la translation inutilisable sur le profil VUE de 5 000 segments. Les heures locales ambiguës et les capacités absentes devaient rester explicites, sans donnée de substitution.

## Options évaluées

| Option | Concurrence et exactitude | Coût et bornes | Décision |
|---|---|---|---|
| Charger tout le plan et toute l’outbox dans chaque client | État simple à afficher, mais historique et événements non bornés | Croissance avec le volume | Rejetée |
| Projection active paginée et lecture SSE après identifiant | Version et révision vérifiables, plusieurs abonnés indépendants | Curseurs et relecture à concevoir | Retenue |
| Consommer ou marquer les événements à la première lecture | File simple | Le second abonné perd les événements | Rejetée |
| Accepter durées, slots ou phases du navigateur | Gesture apparemment flexible | Contraintes métier contournables | Rejetée |
| Recalculer début, fin et phases sur le serveur dans la transaction | Translation et affectation revalidées | Contexte vivant à reconstruire | Retenue |
| Optimiser seulement le navigateur | Rendu plus rapide | Lectures et validations quadratiques conservées | Rejetée |
| Indexer les lectures par opération et slot sans changer les règles | Mêmes violations et même transaction | Maps à construire une fois | Retenue |

## Décision

1. **Projection bornée.** `GET /api/v1/sections/{id}/plan` lit seulement la version active, avec fenêtre de 90 jours au maximum, pagination keyset de 1 000 segments, filtre d’opération, recherche et pagination distincte des non-places. `sourceRevision` empreinte les référentiels vivants ; un curseur qui change de version ou de révision est refusé. Les agrégats machine et effectifs sont coupés à la fenêtre, sans modifier les segments, et distinguent capacité disponible, nulle et inconnue.
2. **Virtualisation et intention.** La vue virtualise les deux axes et conserve sélection, focus et la plus récente ancre de défilement lors d’un rafraîchissement. Clavier, souris et saisie ISO partagent la même préparation et la même commande. Une préparation obsolète est invalidée pour ne jamais écraser une intention plus récente. Pendant un geste, les rendus SSE sont reportés puis relus à la fin ou à l’annulation.
3. **Commandes serveur strictes.** `move` translate tous les segments de l’opération du même delta UTC, sans changer slot, durée, quantité, phase ou découpage. `assign` est distinct et calcule la fin et les phases depuis la charge figée. Les deux exigent session, CSRF, `If-Match`, UUID d’idempotence, motif borné et droits courants ; toute propriété interdite est refusée. Verrou simultané, audit, outbox, nouvelle version et reçu partagent la même transaction.
4. **Conflits explicites.** Les violations stables, dont `LOCK_CONFLICT` et `CALENDAR_CAPACITY`, sont affichées avec l’état courant et l’intention conservée. Une nouvelle confirmation est obligatoire ; une affectation initiale utilise son propre formulaire plutôt que la reprise d’un déplacement. Les deux instants locaux identiques au changement d’heure restent des instants UTC distincts.
5. **SSE non destructeur.** `readEventsAfter` ne marque ni ne consomme l’outbox. Chaque abonné reprend après son propre `Last-Event-ID`, déduplique les identifiants, reçoit les signaux de vie et recharge la projection si le curseur expire. Le navigateur gère les événements `offline`/`online`, borne le repli périodique et arrête le flux au changement de section ou à la perte de droit.
6. **Chemins chauds indexés.** Les slots, besoins, prédécesseurs et segments sont groupés une fois par `Map` dans la persistance, le contexte web et le vérificateur. Cette optimisation ne change ni les contraintes, ni les violations, ni l’ordre transactionnel.

## Conséquences

- Les routes `assign`, `locks` et `locks/{id}` complètent `move`, `plan` et `events` ; les schémas Zod et OpenAPI sont alignés.
- Aucune migration n’est nécessaire : les versions, segments actifs, verrous, reçus, audit et outbox existants sont réutilisés.
- Le client ne peut plus faire confirmer silencieusement un geste annulé ou une date écrasée par une ancienne requête.
- Le profil VUE est mesuré dans Chromium avec les fonctions réelles de création, libération et engagement ; les fixtures ne remplacent pas les parcours applicatifs.
- La comparaison de vues et le raccordement des scénarios restent MES-028 ; le banc à deux navigateurs reste MES-029.

## Compatibilité et retour arrière

Les nouveaux champs de projection sont additifs et les anciennes lectures restent utilisables. Le retour applicatif retire les composants Gantt et les nouvelles routes sans migration ni suppression de données. Les commandes existantes conservent leur transaction et leurs reçus ; un motif de déplacement est désormais borné à 1 000 caractères comme les autres commandes.

## Preuves et révision

La [preuve GNT-02](../recette/MES-027-preuve.md), les [mesures](../recette/MES-027-mesures.json) et les [captures](../recette/MES-027-captures/01-avant.png) consignent les deux contextes authentifiés, les heures locales, les refus sans mutation, la reconnexion, le profil 5 000 segments/200 ressources et les suites complètes. Sont exclus la CI distante, la revue humaine, le matériel de référence, les deux navigateurs et la validation métier. Réviser cet ADR si une lecture redevient destructrice, si une intention obsolète peut être confirmée ou si une optimisation modifie une violation métier.
