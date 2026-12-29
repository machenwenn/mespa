# ADR 0046 · Classification et traçabilité de REC-02

- Date : 2026-12-29
- Statut : acté pour MES-031
- Missions : [MES-031](../missions/MES-031.md), consolidation de [MES-018](../missions/MES-018.md) à [MES-030](../missions/MES-030.md)

## Problème observable

La recette peut confondre un objectif de service non atteint avec une violation de contrainte dure, sélectionner silencieusement une exécution favorable parmi des doublons, ou considérer une chaîne vide et un ancien rapport comme une preuve candidate. Le premier hash d’un ancien document est parfois le commit de départ plutôt que le commit testé. Une matrice qui ne nomme ni responsable ni critère de sortie ne permet pas de traiter les écarts.

## Options évaluées

| Option | Preuve | Limite | Décision |
|---|---|---|---|
| Tout échec critique rend l’avis défavorable | Simple | Confond performance, preuve absente et défaut métier | Rejetée |
| Réutiliser le dernier rapport vert disponible | Dossier rapidement complet | Mélange des commits et masque les chemins non rejoués | Rejetée |
| Classer chaque échec et exiger une exécution candidate complète | Défauts et manques distingués | Ne mesure pas les prérequis humains du site | Retenue |
| Laisser l’outil signer PIL-01 | Automatisation apparente | La décision appartient au commanditaire | Rejetée |

## Décision

1. Les statuts de cas restent `réussi`, `échoué`, `non exécuté` et `hors périmètre motivé`. Tout succès est rattaché au commit candidat et comporte un artefact, une commande, un résultat observable non vide, zéro test ignoré, les changements évalués et un run CI.
2. Les identifiants inconnus et les doublons sont refusés. Une preuve historique reste visible séparément ; seul un libellé explicite `Commit testé` fournit son hash, jamais le premier hash rencontré.
3. Une violation de contrainte dure, une perte de données, un accès indu, un calcul incorrect, un écrasement concurrent ou un double engagement porte une classe de défaut correspondante et rend l’avis `défavorable`. La classe doit être justifiée par le résultat observable ; elle ne peut pas être choisie pour obtenir un avis favorable.
4. Une preuve absente, un résultat non vérifié, une reprise non démontrée ou un objectif de service non atteint sans décision documentée maintient l’avis `suspendu`. Un échec sans classification reste suspendu et visible au lieu d’être deviné.
5. Chaque écart indique le test ou la preuve à compléter, le rôle responsable et le critère de sortie. Les tâches correctives sont ordonnées dans le bilan de mission.
6. Lorsque tous les contrôles techniques sont complets, l’outil propose seulement une revue humaine. La décision de démarrer PIL-01 reste `en attente` et la production reste `hors périmètre`.

## Conséquences

- PERF-02 ne devient pas défavorable sur le seul dépassement d’un seuil ; son échec et ses cellules manquantes empêchent néanmoins toute proposition de revue humaine tant qu’ils ne sont pas résolus ou explicitement décidés par le site.
- Un rapport local ne reçoit pas artificiellement l’identifiant d’un job CI qui ne l’a pas exécuté.
- Les changements documentaires postérieurs au commit de code testé sont distingués du candidat applicatif dans la preuve de mission.
- Aucun seuil, calendrier, effectif, nombre d’alternatives ou budget de test n’est réduit pour modifier le classement.

## Compatibilité et retour arrière

Le format d’exécution accepte les champs historiques et conserve les cas absents comme `non exécuté`. Le retour arrière retire l’outil de matrice sans modifier les rapports sources ni les décisions humaines. Toute classification nouvelle doit être ajoutée à la liste validée avec son test de non-régression.

## Preuves et révision

Les tests de `scripts/rec-02-traceability.test.mjs` couvrent doublons, identifiants inconnus, champs vides, commit historique, classification PERF-02/défaut dur et critères de sortie. Réviser cet ADR si une décision humaine est automatisée, si une preuve ancienne valide un autre commit ou si une nouvelle catégorie de défaut modifie les critères d’arrêt de MES-031.
