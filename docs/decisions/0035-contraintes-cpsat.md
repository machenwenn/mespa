# ADR 0035 · Contraintes machines et précédences CP-SAT

- **Date** : 2026-12-28
- **Statut** : acté pour MES-021, preuve technique en revue ; engagement industriel interdit à ce jalon
- **Lié à** : MES-021, OPT-04, ADR 0006, ADR 0022, ADR 0031 et ADR 0034

## Problème observable

La projection du worker réduisait la photographie à des durées et à `machineCount`. L’adaptateur reconstruisait des machines `M1`, `M2`, etc. ouvertes sur tout l’horizon. Les UUID de slots, fenêtres, éligibilités, précédences, engagements et réglages disparaissaient avant CP-SAT. Une solution pouvait donc être optimale sur un problème simplifié tout en étant invalide sur la photographie métier.

## Options évaluées

| Option | Avantages | Coûts et risques | Décision |
|---|---|---|---|
| Étendre le cas historique implicite | Peu de changement apparent | Double sens des champs, repli silencieux possible, compatibilité trompeuse | Rejetée |
| Format industriel versionné distinct | Contrats explicites, refus des formats inconnus, conservation des petits cas historiques | Adaptation du worker, de Python et des consommateurs | Retenue |
| Discrétisation binaire par seconde | Modélisation directe des coupures | Explosion mémoire et temps de calcul | Rejetée |
| Intervalles optionnels, fenêtres et circuits de voisinage | Secondes entières, preuves CP-SAT, coût proportionnel aux opérations et fenêtres | Modèle plus exigeant à vérifier | Retenue |

## Décision

Le worker produit exclusivement `mespa-industrial-v1` pour une photographie v2. Les cas historiques sans `format` restent réservés aux petits exemples OPT-01/02/03 et HUM-01. Tout `format` inconnu est refusé ; le format industriel n’a aucun repli vers PuLP, le glouton ou `machineCount`.

Le format transporte des secondes entières relatives à `referenceDate`, les UUID d’opération, d’OF, de ressource et de slot, les phases, fenêtres, bornes externes, précédences min/max, profils, paramètres, réservations et règles de réglage. Les dates non entières en secondes sont refusées au lieu d’être arrondies.

Le modèle CP-SAT applique les règles suivantes :

- une présence et au plus un slot éligible par opération ; placement partiel uniquement si `allowPartial = true` ;
- des intervalles de travail optionnels dans les fenêtres et une enveloppe par opération et slot, avec `NoOverlap` en bornes semi-ouvertes ;
- pour une opération interruptible, une enveloppe du premier au dernier fragment qui interdit tout entrelacement sur ce slot ; la somme des phases est conservée et le réglage n’est compté qu’une fois ;
- des réservations fixes pour les travaux hors sélection, encours, verrous et engagements externes ; une opération fixe incohérente est non placée avec `LOCK_CONFLICT`, sans déplacement silencieux ;
- des contraintes de précédence sur la fin réelle et le premier début, y compris les maximums et les bornes externes en temps écoulé ; les cycles sont détectés avant optimisation ;
- un circuit par slot dont les arcs identifient le voisin immédiatement précédent ; l’état initial du slot et les règles `fromSetupKey`/`toSetupKey` déterminent le réglage, y compris pour un voisin fixe ;
- des segments triés et indexés avec ressource, slot et répartition `setup`/`startup`/`run`/`unallocated`.

`unallocated` est explicite lorsqu’un reste validé ou calculé ne permet pas de démontrer sa répartition par phase. Cette information n’est jamais transformée arbitrairement en marche. Elle ajoute `remaining-phase-allocation` aux contraintes non prises en charge.

L’objectif industrialise la priorité demandée : OF incomplets, retard pondéré, coût des réglages, puis `makespan`. Des poids bornés séparent strictement ces niveaux. `status` conserve `OPTIMAL`, `FEASIBLE`, `INFEASIBLE` ou `UNKNOWN` ; `solutionKind` distingue `COMPLETE`, `PARTIAL`, `INFEASIBLE` et `UNKNOWN`. La borne, l’écart, le temps et les paramètres accompagnent le résultat.

La migration additive `0009_contraintes_cpsat` ajoute `resource_slot.initial_setup_key`. La photographie ajoute aussi l’UUID de ressource des engagements externes afin de ne jamais deviner la correspondance slot/ressource.

## Validation et engagement

La CLI Python valide chaque résultat avec un vérificateur indépendant du modèle. L’adaptateur Node valide le schéma de sortie, appelle le vérificateur de domaine pour les contraintes communes puis contrôle les extensions industrielles : phases, enveloppes, délais maximaux, réservations et réglages. Le processus est borné, annulable par `AbortSignal` et interrompu si le bail du worker est perdu.

Les capacités humaines par phase, l’allocation inconnue des restes, les profils de priorité et les déplacements en zone limitée sont transportés puis déclarés dans `unsupportedConstraints` lorsqu’ils ne sont pas modélisés à ce jalon. `verificationScope = supported-constraints` évite de présenter cette preuve partielle comme une validation MES-024 complète.

Le worker fixe `engagementAllowed = false`. La lecture de résultat, la prévisualisation et l’application refusent tout format simplifié, résultat incomplet, contrainte non prise en charge ou preuve absente sur une photographie v2 courante. Les anciens résultats restent consultables mais ne peuvent pas contourner ce refus.

## Mise à jour MES-022

L'[ADR 0036](0036-personnel-phases.md) lève uniquement la limite `workforce-phases` : les besoins par phase et groupe sont désormais modélisés par des intervalles optionnels et des cumuls à capacité locale, avec explications et double vérification. Les restes sans répartition, les profils de priorité et les déplacements en zone limitée restent explicitement non pris en charge selon le cas. `engagementAllowed` demeure `false` et l'engagement attend MES-023 et MES-024.

## Compatibilité et retour arrière

Les exemples historiques et leurs contrats de sortie sont inchangés. Les nouveaux champs de photographie sont additifs et facultatifs à la lecture ; leur absence est refusée uniquement lorsqu’une exécution industrielle aurait besoin d’inventer une donnée. Aucune migration historique n’est réécrite.

En cas de régression, suspendre les calculs et engagements affectés, conserver les photographies et résultats en lecture seule, puis restaurer une version applicative compatible. Ne pas réactiver le modèle simplifié comme repli. Le `down` de `0009` ne doit être exécuté qu’après inventaire des états initiaux et des dépendances ; il supprime la colonne sans effacer les autres données.

## Preuves et condition de révision

Le [rapport OPT-04](../recette/MES-021-preuve.md) consigne les cas avant/après, les commandes, les environnements et les limites. Réviser cette décision lors de l’intégration des capacités humaines MES-022, des objectifs MES-023 et de la vérification originale complète MES-024, ou si le coût des circuits de voisinage empêche de tenir les volumes de recette.
