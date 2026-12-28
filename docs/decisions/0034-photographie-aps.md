# ADR 0034 · Photographie APS sous autorité serveur

- **Date** : 2026-12-28
- **Statut** : acté pour MES-020, preuve partielle en revue
- **Lié à** : MES-020, SNP-02, ADR 0023, ADR 0026, ADR 0031, ADR 0032 et ADR 0033

## Problème observable

La création de simulation acceptait un `payload` libre et le worker convertissait cette valeur par assertion de type. Le client pouvait donc remplacer les opérations, les durées, les statuts ou les segments alors que les gammes figées et PostgreSQL sont les sources autoritaires. Les reproductions initiales ont obtenu un 202 au lieu d'un 422 pour un `payload` client et l'acceptation d'une propriété inconnue par le worker.

## Options évaluées

| Option | Avantages | Coûts et risques | Décision |
|---|---|---|---|
| Valider seulement le `payload` client | Changement limité | Le client reste source des contraintes et peut omettre des engagements partagés | Rejetée |
| Reconstruire la photographie dans chaque route | Pas de nouveau cas d'utilisation | Les créations, previews et applications divergent | Rejetée |
| Cas d'utilisation serveur partagé, lecture PostgreSQL cohérente et contrat v2 immuable | Une source de vérité, revalidation transactionnelle et empreintes reproductibles | Migration et projection relationnelle plus importantes | Retenue |

## Décision

`soumettreSimulationServeur` construit la photographie dans `packages/persistence/src/photographie.ts`. La commande publique est stricte : section, horizon borné, sélection facultative d'OF, profil, libellé, paramètres bornés, parent et hypothèses typées. `payload`, opérations brutes, statuts, empreintes et `segmentsProposes` sont refusés. Le corps de création est limité à 64 Kio et la clé d'idempotence est un UUID.

La lecture utilise `REPEATABLE READ`, une seule date de référence et au plus trois tentatives sur `40001` ou `40P01`. Elle charge les OF libérés ou démarrés, les opérations et charges figées, les prédécesseurs multiples, les slots, calendriers résolus, exceptions, effectifs, réglages, verrous, profils, zones, segments et engagements externes utiles. Les engagements d'autres sections consomment la capacité commune sans être réécrits dans le plan local. Une borne externe sans date reste inconnue et produit `PREDECESSOR_NOT_SCHEDULABLE` ; aucune date n'est inventée.

L'entrée v2, la simulation DRAFT, le job, le reçu et l'audit sont écrits dans la même transaction. Le solveur s'exécute après la fermeture de cette transaction. Un trigger rend `simulation_input` immuable. Un rejeu identique restitue la réponse initiale ; une même clé avec un contenu différent est refusée. Les anciens formats restent lisibles, mais une nouvelle exécution ou un engagement exige la v2 et la règle de charge courante.

Trois empreintes sont distinctes :

- **métier** : révision source, référence, fuseau, horizon, sélection, sections, OF, opérations, conversions, ressources, calendriers, effectifs, verrous, versions, segments, engagements, bornes, réglages et diagnostics, sans les hypothèses ;
- **paramètres** : graine, fils, budget, objectif, hypothèses ordonnées, parent et versions du moteur ;
- **stockage** : identifiant d'entrée, corrélation, diff de scénario et les deux empreintes précédentes.

Les ensembles sont triés par leur sérialisation canonique ; l'ordre des priorités, niveaux, hypothèses et changements est préservé. Les identifiants de job et de corrélation n'altèrent pas l'empreinte métier. La révision renvoyée associe les empreintes métier et paramètres.

Les hypothèses décrivent un diff de scénario sans modifier les données maîtres. La relecture dans la transaction d'application reconstruit l'état sur le même `PoolClient`, compare les empreintes métier et paramètres puis vérifie séparément que chaque hypothèse est devenue effective et autorisée. Toute révision différente exige un recalcul. La preview lit les affectations dans le résultat persisté vérifié, jamais dans le corps client.

## Conséquences et compatibilité

- La migration additive `0008_photographie_aps` ajoute les profils, urgences, délais maximaux, conversions, réglages, avancement étendu, bornes externes, partages de groupes et métadonnées v2, avec un `down` réversible sur base vierge.
- Les helpers de création depuis un `payload` arbitraire sont supprimés des chemins de production. Les fixtures de test valident explicitement leur photographie minimale v2 ; un cas de corruption volontaire reste réservé au test de revalidation du worker.
- Le worker revalide le schéma et les références, filtre les opérations non sélectionnées ou terminées et utilise la graine, les fils et le budget persistés. Le poids d'urgence typé est appliqué aux opérations de l'OF ciblé.
- Les exports conditionnels du paquet solveur utilisent les sources pour les types et `dist` à l'exécution Node, conformément à l'ADR 0027.

## Limites explicites

Le modèle CP-SAT simplifié conserve sa réduction à `machineCount` et à une capacité humaine agrégée. La capture, le diff, la persistance, la transmission et la revalidation des hypothèses typées sont implémentés et testés, ainsi que le poids d'urgence. En revanche, les effets temporels d'une panne ou d'heures supplémentaires ne sont pas encore projetés dans les affectations CP-SAT. Les créneaux, éligibilités et précédences relèvent de MES-021, les capacités par phase de MES-022 et les arbitrages de MES-023. Le critère « simuler deux variantes » n'est donc que partiellement prouvé et MES-020 n'est pas déclarée vérifiée.

## Mise à jour MES-021

Le constat ci-dessus décrit la limite à la clôture de MES-020. L'[ADR 0035](0035-contraintes-cpsat.md) introduit depuis le format `mespa-industrial-v1` et démontre les effets temporels des hypothèses `breakdown` et `overtime` sur les fenêtres transmises à CP-SAT, ainsi que les créneaux, éligibilités, précédences, réservations et réglages. Les capacités humaines par phase, les arbitrages de profil et la vérification originale complète restent hors de MES-021 ; l'engagement demeure interdit selon l'ADR 0035.

## Mise à jour MES-022

La photographie v2 conserve désormais les phases des segments actifs et externes, résout les affectations et exceptions des groupes partagés et alimente les cumuls humains du format industriel. L'[ADR 0036](0036-personnel-phases.md) et la migration `0010` précisent ce contrat. Les objectifs de profil et la vérification originale complète restent hors de cette étape ; l'engagement demeure interdit avant MES-023 et MES-024.

## Preuves mesurées

Le [rapport SNP-02](../recette/MES-020-preuve.md) consigne les reproductions avant/après, les comptes d'exécution, la migration vierge avec rollback/réapplication et le parcours HTTP réel vers PostgreSQL, le worker et CP-SAT. Il distingue les fonctions prouvées, non vérifiées et restantes.

## Retour arrière et condition de révision

Suspendre les créations et engagements de simulation, conserver les photographies et le dernier plan validé, puis revenir à une version applicative compatible. N'exécuter le `down` qu'après inventaire des données ajoutées et suppression contrôlée des dépendances ; ne jamais réécrire une photographie existante.

Réviser cette décision lors de l'intégration des modèles MES-021 à MES-024 si une contrainte de la photographie est perdue dans la conversion ou si la révalidation ne peut plus comparer la base du scénario à l'état réel.
