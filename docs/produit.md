# Produit et parcours pilote

**MESPA** cible un premier site sur son infrastructure locale, avec déploiements indépendants sur d’autres sites à terme. Un ordre de fabrication (OF) décrit ce qu’il faut produire. Sa gamme décrit comment le produire. Le moteur APS propose une affectation datée des opérations. L’ordonnanceur choisit ce qui devient le planning engagé.

## Qui fait quoi

| Rôle initial | Parcours |
|---|---|
| Administrateur | Configurer les comptes locaux, permissions, sections, postes, horaires, effectifs et gammes. L’administration ne donne pas implicitement le droit d’engager un plan. |
| Ordonnanceur | Rechercher un OF, examiner charge et retards, simuler, comparer, déplacer, verrouiller et appliquer selon ses droits. |
| Superviseur | Déclarer une indisponibilité, corriger l’avancement avec motif et consulter les écarts sur son périmètre. |
| Lecteur | Consulter le planning autorisé, ses explications et son historique. |

## État de validation

La tranche ci-dessous décrit la cible. [Le lot 2](plan.md) doit démontrer son intégration sur données synthétiques. Le [bilan préalable](missions/MES-031.md) et la décision sur site sont deux étapes distinctes.

## Tranche pilote

1. Créer une section, des machines et groupes d’alternatives, un calendrier avec exception, un effectif partagé et une gamme révisée. Créer ou charger des OF fictifs et les libérer.
2. Afficher les opérations placées et non placées sur le Gantt. Filtrer par OF, machine et horizon. Voir l’effectif et la capacité machine séparément.
3. Lancer une optimisation avec les contraintes du jour. Comparer le plan en vigueur à une variante avec panne, urgence ou heures supplémentaires. Les hypothèses restent dans le scénario. L’engagement exige que les conditions retenues soient effectives et autorisées.
4. Expliquer une attente, une impossibilité ou un retard. Décaler l’opération et poser un verrou. Montrer dans une seconde session l’invalidation du brouillon affecté.
5. Recalculer, sélectionner des OF entiers, afficher les conséquences puis confirmer. Retrouver la version précédente et simuler sa restauration.
6. Rejouer des journées de production en parallèle de l’outil existant. Mesurer les retards, changements, interventions manuelles et temps de préparation. L’ordonnanceur documente les écarts avant toute bascule.

## Périmètre réparti par lot

**Premier jalon.** Une section pilote, dépendances externes visibles et contraintes de frontière saisies, configuration minimale des modules, autorisations locales, API REST, SSE, calcul de charge, effectifs par plage, changements de série simples, optimisation, simulations multiples, historique, audit et restauration. Utiliser une saisie d’avancement minimale pendant le pilote. Un délai de sous-traitance peut être représenté par un intervalle fixe.

**Lots suivants.** SSO, autres sites et coordination complète entre sections, interfaces ERP vers les flux SOAP existants, badgeage, séquenceur, compétences et affectations nominatives, sous-traitance détaillée, stocks et matière, qualité, traçabilité étendue, machines, OEE, mobile et hors ligne. Prévoir des ports de lecture pour ces capacités. Une contrainte non suivie doit être signalée dans le résultat.

## Mesures à recueillir

Les effectifs disponibles pour le projet, le matériel de référence, les pointes d’utilisateurs, les volumes réels, la rétention et les seuils définitifs de recette restent à établir. Aucun calendrier de livraison ferme. Documenter les responsabilités produit, exploitation et maintenance avant le pilote. Le choix de licence du dépôt reste distinct de sa visibilité. Ne pas intégrer les coordonnées des responsables dans ce dépôt.
