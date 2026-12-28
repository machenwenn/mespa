# ADR 0037 · Priorités configurables, stabilité et objectifs lexicographiques

- **Date** : 2026-12-28
- **Statut** : acté pour MES-023, preuve technique locale en revue
- **Lié à** : MES-023, PRI-02, ADR 0018, ADR 0024, ADR 0031 et ADR 0034 à 0036

## Problème observable

La projection imposait un poids uniforme, déclarait les profils et les déplacements limités non pris en charge et ne transportait ni explication par OF ni preuve par niveau. Les segments actifs n'étaient pas tous conservés comme référence. Les profils n'avaient ni publication conditionnelle, ni immuabilité, ni aperçu chiffré. Un encours ou un verrou pouvait donc être traité comme une préférence au lieu d'une contrainte dure.

## Options évaluées

| Option | Avantages | Coûts et risques | Décision |
|---|---|---|---|
| Additionner tous les critères dans un objectif CP-SAT unique | Modification limitée | Un grand coefficient peut annuler un niveau supérieur et rendre le compromis illisible | Rejetée |
| Conserver les poids uniformes historiques | Compatibilité immédiate | L'urgence et l'ancienneté ne sont pas configurables ni explicables | Rejetée |
| Scores bornés pour classer, puis passes CP-SAT lexicographiques | Préférences configurables, nombres d'OF et secondes séparés, preuve par passe | Double référence et double vérification à maintenir | Retenue |
| Réécrire le profil des brouillons lors d'une publication | Une seule version à lire | Modifierait des entrées déjà empreintées et leurs résultats | Rejetée |
| Autoriser le solveur à créer des affectations dans le gel | Taux de placement supérieur | Déplacerait des engagements sans confirmation | Rejetée ; seule la commande initiale explicite existante conserve cette possibilité |

## Scores, classes et protections

Les rangs 1 `started` et 2 `locked` restent des protections non pondérables. Les rangs 3 à 6 contiennent exactement `urgency`, `latenessRisk`, `dueDate` et `seniority`, dans un ordre et avec une activation configurables. Les poids sont des entiers de 0 à 100. Une urgence est active seulement si elle est déclarée et si sa date de validité est postérieure à l'instant de référence ; son motif, son auteur et son poids restent visibles, y compris lorsqu'elle est expirée.

Chaque valeur métier est normalisée entre 0 et 100. Pour un rang `r` de 3 à 6, le coefficient vaut `poids × (7 − r)`. La contribution est `valeur normalisée × coefficient`, multipliée par le poids d'urgence ou d'hypothèse pour le seul critère d'urgence. Le score est plafonné à 1 000 000 et le poids solveur vaut `max(1, score)`. Ce plafonnement borne les coefficients ; il ne sert pas à simuler la lexicographie.

La classe d'un OF est le premier critère activé de rang au moins 3 dont la valeur normalisée est positive. À défaut, elle vaut `standard`, de rang 99. Les classes sont optimisées par rang croissant puis par code stable. L'ordre de départ suit les rangs et les valeurs brutes des critères ; le score borné alimente le poids solveur. Il reste distinct de l'ordre optimisé par CP-SAT. L'UUID départage les ex æquo.

## Zones et référence

Les zones initiales sont `frozenUntilSeconds = 86400` et `limitedUntilSeconds = 259200`. La zone gelée est `[0, 24 h[`, la zone limitée `[24 h, 72 h[` et la zone libre commence à 72 h. Les bornes sont strictement ordonnées et configurables par profil ; la recette rejoue aussi 12/48 h. La zone d'un déplacement est la plus restrictive parmi les anciens et les nouveaux segments. Un segment qui traverse deux zones prend donc la plus restrictive.

Les segments actifs portés par la photographie deviennent des `referenceSegments`, avec leur slot, leurs dates et leurs phases. Les encours, verrous, engagements externes et références touchant le gel sont fixes. Le travail commencé dans le passé reste protégé même s'il déborde sur la référence. Une translation manuelle d'un encours ou d'un verrou est refusée. Une nouvelle affectation du solveur attend la fin du gel ; la commande distincte d'engagement initial explicite et confirmée demeure le seul chemin manuel permettant une affectation dans le gel, après revalidation de toutes les autres contraintes.

Le contexte web lit les zones du dernier profil de la section et les mêmes références actives. À défaut de profil, l'ancien défaut 24/72 h reste utilisé pour les sections historiques. Une maintenance incompatible avec un verrou produit `LOCK_CONFLICT` ; la réservation et le diagnostic sont conservés, sans déverrouillage ni suppression.

## Objectifs et preuve

Cinq niveaux métier sont exécutés dans l'ordre :

1. `incompleteOrders` : **nombre non pondéré d'OF incomplets**, avec une passe par classe projetée ;
2. `weightedTardiness` : secondes de retard multipliées par le poids de l'OF, une opération non placée conservant une fin à l'horizon ;
3. `limitedMoves` : dans la zone limitée, `1` par opération changée, `10` par changement de slot et le décalage absolu en secondes, le tout multiplié par le poids du niveau ;
4. `setupCost` : secondes de réglage ;
5. `makespan` : fin du dernier segment placé.

Une passe par classe peut donc produire plus de cinq passes techniques sans changer les cinq niveaux métier. Chaque passe reçoit un budget déterministe partagé dans la limite du budget global. Seule une valeur prouvée `OPTIMAL` est figée avant la passe suivante. Une interruption conserve la meilleure solution réalisable déjà vérifiée, son niveau atteint, sa borne, son écart et ses temps. Le statut global n'est `OPTIMAL` que si toutes les passes sont prouvées ; sinon une solution est `FEASIBLE`, et une recherche sans solution est `UNKNOWN` avec des valeurs nulles.

La référence déterministe fournit `referenceValue` pour chaque passe, y compris zéro pour une classe dont tous les OF sont complets. Les indicateurs comptent séparément les OF incomplets et les secondes de retard. Les explications par OF exposent score, critères, rangs de départ et optimisé, placement, écart à la référence, retard et contrainte active. Les pénalités de stabilité sont détaillées par opération. Les causes non démontrées sont étiquetées `hypothesis`, jamais présentées comme des contraintes vérifiées.

Python et Node recalculent indépendamment les objectifs, indicateurs, stabilité et explications. Cette vérification du prototype reste limitée au format industriel et à `supported-constraints` ; l’ADR 0038 ajoute la confrontation complète à la photographie originale avant toute consommation engageable.

## Persistance et API

La migration additive `0011_priorites_stabilite` ajoute le parent, l'auteur, la date et le motif de publication. Des triggers valident les nouveaux profils et refusent toute modification ou suppression. Les permissions `aps.profile.read` et `aps.profile.publish` sont accordées selon les rôles ; seul `admin` publie dans le socle initial.

`GET /api/v1/sections/{id}/profiles` liste les versions autorisées. `POST /api/v1/sections/{id}/profiles` exige une clé d'idempotence, vérifie que `baseProfileId` est encore la dernière version, écrit profil, audit et reçu dans une transaction sérialisable, puis restitue le même résultat en cas de rejeu. `POST /api/v1/sections/{id}/profiles/preview` compare exactement deux OF avec un profil persisté ou candidat, sans créer de photographie, de job ou de résultat. Les deux corps sont limités à 64 Kio et les réponses strictement typées, correlation comprise.

Une publication ne modifie ni les photographies ni les brouillons existants. Les anciennes photographies restent lisibles ; une nouvelle exécution v2 exige un profil complet et des zones valides. L'engagement industriel reste désactivé (`engagementAllowed = false`).

## Compatibilité et retour arrière

Le format industriel conserve les petits cas historiques par leur adaptateur dédié, sans réintroduire de poids uniforme dans le parcours v2. Les fixtures de test qui utilisaient un profil vide doivent désormais déclarer les six critères et les cinq objectifs. Le `down` de `0011` retire les triggers, permissions et métadonnées de publication ; il préserve les lignes de profils mais efface les métadonnées ajoutées par cette migration. Un `up` suivant ne les reconstruit pas. Toute utilisation hors recette isolée exige donc inventaire, suspension des écritures et sauvegarde préalable.

En cas de régression applicative, suspendre les calculs et publications affectés, conserver les photographies et le dernier plan validé en lecture, puis restaurer une version compatible. Ne réactiver ni poids uniforme, ni déplacement d'encours, ni affectation automatique dans le gel comme solution de repli.

## Preuves et condition de révision

Le [rapport PRI-02](../recette/MES-023-preuve.md) consigne les défauts reproduits, les deux profils fictifs, le détail chiffré de l'arbitrage, les bornes, les tests Python/TypeScript, PostgreSQL/HTTP, le `down/up` et les contrôles communs. Réviser cette décision si l'atelier modifie les coefficients ou seuils, si le plafonnement masque des ex æquo métier, si le coût des passes dépasse le budget ou lors de l’intégration de la vérification originale MES-024 et de l’ADR 0038.
