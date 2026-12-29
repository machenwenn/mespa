# Gantt, stabilité et engagement

## REQ-GANTT-001 et 002 · Vue de section

Virtualiser lignes et colonnes par horizon. Charger séparément le détail d’OF. Afficher les slots, équipes, fermetures, dépendances inter-sections, encours, charge, retards et verrous. Afficher les opérations non planifiées avec motifs dans une liste filtrable. Permettre l’affectation initiale d’une opération non placée par une commande distincte. Prévoir clavier, saisie de date, confirmations, focus visible et information redondante à la couleur. Cible WCAG 2.2 AA.

## REQ-GANTT-003 · Translation temporelle stricte

L’unité déplacée est **l’opération entière**. L’utilisateur choisit uniquement le nouvel instant de début. Le serveur calcule le décalage entre les deux premiers débuts en secondes UTC. Pour chaque segment [a,b[, proposer [a+δ,b+δ[. Conserver machine, slot, ordre, nombre, durées et écarts de tous les segments ainsi que quantité, efficience et temps de chaque phase.

Par exemple, les segments 08 h–10 h et 11 h–12 h deviennent 09 h–11 h et 12 h–13 h pour +1 h, si tout reste compatible. Un segment déplacé sur une fermeture, une capacité indisponible ou une précédence violée entraîne le rejet de **toute** la commande. Aucun redécoupage automatique, redimensionnement, changement de poste ni déplacement silencieux des voisins. Si la règle de pause ou de réglage impose une autre géométrie, proposer une nouvelle simulation distincte.

L’interface n’affiche aucune poignée de redimensionnement. Le serveur rejette aussi les champs interdits transmis directement. Une prévisualisation hors ligne de la faisabilité reste indicative. Un déplacement réussi crée une version et invalide les scénarios affectés. Une option explicite permet de verrouiller dans la même transaction.

## REQ-GANTT-004 · Stabilité et verrous

Bornes configurables par section, ordonnées strictement et versionnées. Valeurs initiales à éprouver, mesurées depuis l’instant de référence du scénario :

| Zone | Valeurs initiales | Effet proposé |
|---|---|---|
| Gelée | [0 h, 24 h[ | Conserver les engagements. Aucun déplacement automatique ou manuel ordinaire. |
| Limitée | [24 h, 72 h[ | Pénaliser chaque modification, montrer son coût et demander confirmation lors de l’engagement. |
| Libre | À partir de 72 h | Optimisation libre sous contraintes et verrous. |

Appliquer la zone la plus restrictive touchée par les anciens ou nouveaux segments. Un travail commencé ou verrouillé reste fixé même si son début est passé. Pour les créneaux libres dans la zone gelée, seule la commande distincte d’affectation initiale explicite et confirmée est autorisée, après revalidation sans effet sur les engagements existants ; le solveur et la translation ordinaire n’y créent aucun segment. Le contexte web relit les zones du dernier profil et les segments actifs comme références. Recalculer les zones à l’application. Une entrée dans le gel empêchant le changement rend le scénario obsolète.

Un verrou mémorise auteur, horodatage, motif, périmètre et version. Une personne habilitée peut le retirer avec audit. Un déplacement manuel sans verrou ne crée pas une immobilisation permanente. Les nouveaux calculs respectent toujours les trois zones. Une indisponibilité incompatible avec un verrou déclenche un conflit à traiter.

### Interface interactive et concurrence · GNT-02

La vue virtualise les lignes et les colonnes, conserve la colonne des ressources et synchronise période, zoom et défilement pour les futures comparaisons. Le rafraîchissement restaure la plus récente ancre et le focus, sans laisser une requête ancienne écraser une intention plus récente. Les segments d’une même opération sont reliés ; réglage, marche, retard, démarré, verrou et sélection sont identifiables par texte. Les dépendances externes restent en lecture seule.

La préparation relit tous les segments de l’opération, y compris hors écran. Flèches, glissement horizontal et saisie ISO produisent le même delta entier en secondes UTC ; Échap annule sans requête d’écriture. Le cas de référence est vérifié dans `Europe/Paris` : **08–10 h et 11–12 h deviennent 09–11 h et 12–13 h**, au clavier et à la souris, sur le même slot. Une fermeture sur 12–13 h refuse toute la translation. Deux libellés locaux identiques pendant le retour à l’heure d’hiver restent deux timestamps UTC distincts, séparés par une heure écoulée.

Après un conflit, l’état courant est relu et l’intention reste visible. Une opération déjà placée utilise une nouvelle confirmation de translation ; une opération non placée conserve son formulaire d’affectation initiale. La ressource sans plage ouverte affiche `Capacité absente` et ne reçoit aucun décalage implicite. Les agrégats sont coupés à la fenêtre et ne modifient jamais les bornes persistées.

Les lectures chaudes groupent les opérations, slots et segments par `Map` plutôt que de reparcourir les tableaux pour chaque élément. Cette optimisation préserve les violations et la revalidation complète dans la transaction. Les mesures Chromium et les limites sont consignées dans l’[ADR 0041](../decisions/0041-gantt-interactif.md) et la [preuve GNT-02](../recette/MES-027-preuve.md).

## REQ-GANTT-005 et REQ-APS-008 · Application partielle

1. L’ordonnanceur sélectionne des OF entiers et réalisables. Calculer le plan résultant en remplaçant seulement les opérations des OF retenus. Les OF écartés ou impossibles gardent tous leurs engagements. Les raisons restent dans le scénario.
2. Revalider sur ce plan recomposé les prédécesseurs, successeurs, délais, réglages voisins, personnel partagé, machines, plages, verrous, gel et droits. Les segments conservent leur répartition `setup/startup/run/unallocated` dans l'historique et la projection active ; les cumuls sont recalculés par phase et groupe sur chaque intervalle élémentaire. Si B suppose que A libère son créneau, refuser B seul et proposer d’inclure A ou de recalculer.
3. Afficher les OF, le nombre de modifications, les différences d’indicateurs et les exclusions. Lier la confirmation à la sélection exacte, à la version et au résultat de la prévisualisation. Ne jamais étendre la sélection sans confirmation.
4. Dans **une seule transaction**, contrôler l’idempotence et verrouiller la simulation, les versions de section et les groupes partagés concernés dans un ordre stable, puis relire permissions, statut, versions, empreinte et contraintes. Tous les chemins d’écriture prennent les mêmes protections, y compris les changements de calendrier et de personnel. Contrôler les nouvelles réservations concurrentes, même lorsque le créneau était vide.
5. Écrire atomiquement la sélection confirmée, la version du planning, l’audit, le résultat de commande et les événements de sortie. Au premier conflit, tout annuler. Répondre 409 pour obsolescence métier et 412 pour précondition HTTP échouée. Conserver une trace du refus hors de la transaction annulée.
6. Un nouvel essai identique restitue le résultat initial. Après application partielle, la proposition initiale est consommée avec la liste exacte des OF appliqués. Pour le reliquat, créer une nouvelle variante sur la nouvelle référence.

## Protocole ENG-02 · Résultat persisté et révisions vivantes

Depuis MES-025, la prévisualisation et l’application relisent le résultat exact et reconstruisent la photographie vivante avec le même client PostgreSQL. Le jeton lie l’acteur, la sélection canonique, le résultat, le profil, les empreintes, le résumé affiché et une expiration. Le plan recomposé est contrôlé par MES-024 ; toute exclusion est refusée sans jeton et tout reliquat exige une variante explicite.

L’ordre de verrouillage est documenté dans l’[ADR 0039](../decisions/0039-engagement-resultat-persiste.md) : reçu et droits, simulation ou cible, sections triées, groupes partagés triés, versions triées. Les chemins de déplacement, maintenance, personnel, avancement, verrou, profil et restauration participent au même protocole. Une version HTTP périmée produit 412, une révision métier 409, une commande invalide 422 et une précondition absente 428. Le reçu est recherché avant le refus d’un jeton consommé et les droits sont revérifiés avant sa restitution.

## REQ-HIST-001 · Historique

Chaque version conserve son parent, sa portée, les modifications avant et après, sa source manuelle ou APS, le profil utilisé, l’acteur, l’heure et le motif. Permettre lecture à date, comparaison et export autorisé. Restaurer en créant une proposition fondée sur une ancienne version puis une nouvelle version validée avec les contraintes actuelles. Aucun effacement de l’historique ni réécriture du réalisé. La restauration d’une base relève de la procédure d’exploitation.

Depuis CMP-02, l’historique expose aussi les paramètres et le profil du scénario appliqué. Une restauration réussie invalide les brouillons dont la référence change. Les phases historiques absentes ne sont pas converties en zéro : seule l’allocation d’une opération à un segment unique dont les phases vivantes totalisent exactement la durée peut être rétablie sans ambiguïté ; un multisegment ou une divergence reste refusé. Une maintenance apparue après la prévisualisation impose une nouvelle proposition et ne modifie pas l’historique. Voir l’[ADR 0042](../decisions/0042-scenarios-comparaison.md).
