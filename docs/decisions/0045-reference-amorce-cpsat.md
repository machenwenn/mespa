# ADR 0045 · Référence topologique et amorce CP-SAT traçable

- Date : 2026-12-29
- Statut : acté pour MES-030, à consolider dans REC-02
- Missions : [MES-030](../missions/MES-030.md) et [MES-031](../missions/MES-031.md)

## Problème observable

La référence déterministe pouvait traiter un successeur avant son prédécesseur et calculer un réglage depuis la dernière opération traitée plutôt que depuis le voisin chronologique. Sur 1 000 opérations, les vérifications complètes répétées et les intervalles optionnels créés pour chaque fenêtre empêchaient le parcours de charge aboutir. Une première amorce a aussi masqué une précédence retirée volontairement par un consommateur : le résultat reprenait l’ancien placement et le défaut n’était plus détecté. La recette E2E-02 a ensuite exposé trois autres défauts : les délais maximaux étaient perdus dans la projection, les prédécesseurs absents de plusieurs successeurs protégés bloquaient toute la référence partielle, et un tableau `hintSegments` vide retombait sur l’ancienne référence. Enfin, l’ordre du tableau source et celui des identifiants produisaient des contraintes actives différentes entre Node et Python.

## Options évaluées

| Option | Preuve | Limite | Décision |
|---|---|---|---|
| Augmenter les timeouts sans changer le modèle | Aucun défaut métier corrigé | Masque les coûts et ne réduit pas la mémoire | Rejetée comme correction |
| Réduire calendriers, alternatives ou contraintes du profil | Campagne plus simple | Change la charge et assouplit les contraintes | Rejetée |
| Corriger l’ordre et compacter le modèle à contraintes identiques | Mêmes cardinalités et vérifications | Coût de développement et de recette | Retenue |
| Fixer les variables hintées pour obtenir un résultat | Retour rapide | Fausse une optimisation restreinte pour une optimalité globale | Rejetée |
| Conditionner l’amorce au fingerprint du cas | Une modification retire l’amorce | Doit être propagée par le worker | Retenue |

## Décision

1. **Référence déterministe.** Un tri topologique stable conserve les départages de priorité entre opérations prêtes. Le réglage est recalculé depuis le voisin chronologique du candidat en distinguant `baseSetupSeconds` du réglage observé. Les délais minimaux et maximaux sont propagés jusqu’au vérificateur. Les collisions et déficits certains sont filtrés sur les segments réels concernés, puis chaque placement accepté est confirmé par `verifierPlan` complet. Pendant la construction seulement, une violation initiale « prédécesseur absent » peut rester temporairement visible pour permettre de placer les prédécesseurs de plusieurs successeurs protégés ; toute nouvelle violation de délai, capacité, calendrier ou réglage reste bloquante et le plan final n’est pas déclaré valide sur cette seule exception. Le chargeur initial VUE/VOLUME applique la même vérification à chaque placement et au plan final ; comme le serveur, il filtre seulement `FROZEN_WINDOW` pour l’affectation initiale explicite à ces deux niveaux et refuse toute autre violation. L’analyse des effectifs utilise un balayage à événements avec projections et violations conservées.
2. **Modèle compact.** Une opération non interruptible utilise une enveloppe par slot, une sélection de fenêtre et des phases par slot au lieu de multiplier intervalles et variables pour chaque fenêtre. Les opérations interruptibles conservent leur modèle par fenêtre. Aucune contrainte dure n’est retirée.
3. **Amorce distincte.** `hintSegments` est facultatif et distinct de `referenceSegments` et `fixedSegments` : champ absent et tableau vide n’ont pas la même signification. `hintPlaced: false` explicite une opération non placée et `hintsEnabled: false` supprime toute amorce lorsque le fingerprint ne correspond pas. Les arcs ne sont hintés que si toutes les présences sont connues. Une réparation bornée peut compléter l’amorce dans un clone temporairement contraint, sans reporter ces contraintes dans le modèle d’optimisation ; les budgets mural et déterministe restent bornés. L’amorce ne fixe aucune variable du modèle résolu et ne transforme pas une solution restreinte en preuve d’optimalité.
4. **Fingerprint obligatoire.** Le worker transmet l’empreinte du cas construit depuis la photographie. L’adaptateur conserve l’amorce seulement si le cas effectivement résolu a la même empreinte ; sinon il la retire. Sans empreinte attendue, l’amorce est également retirée. Le test de suppression de précédence doit continuer à échouer avec `PREDECESSOR_NOT_SCHEDULABLE`.
5. **Preuve versionnée.** Le contrôleur passe à `VER-02-1.1.0`. Les preuves `VER-02-1.0.0` sont relues comme historiques mais refusées comme preuve courante avec `CONTROLLER_VERSION_STALE` ; aucune réécriture silencieuse n’est effectuée. La contrainte active d’un OF est choisie après tri canonique des `operationId`, identiques dans Node et Python, plutôt que selon l’ordre du tableau source.
6. **Seuils inchangés.** Un budget de préparation de 120 s ne démontre pas la cible `calculate-1000` de 60 s. Le worker de mesure est redémarré avec le budget strict et les rapports conservent les timeouts, statuts et ressources réelles.

## Conséquences

- La construction du cas CALCUL de 1 000 opérations est passée d’environ 124 s à environ 9 s sur le même host de diagnostic, sans changement de cardinalité. VUE et VOLUME peuvent utiliser cette référence pour préparer leur plan initial, avec vérification indépendante de chaque placement et du plan final ; ce mode est distinct du plan CP-SAT exigé pour CALCUL et son coût quadratique reste un écart de campagne à mesurer.
- Le modèle compact a évité le dépassement mémoire constaté avant correction ; cela ne démontre ni la cible de 60 s ni la capacité du site.
- Les résultats et objectifs de référence peuvent changer lorsque l’ancien ordre violait les précédences ou le voisin de réglage. REC-02 doit rejouer les comparaisons plutôt que réutiliser les anciens gains.
- Les anciens cas sans `hintSegments` restent acceptés ; un tableau vide explicite désormais une absence de segments hintés. Le retour arrière retire seulement l’amorce facultative ; il ne supprime ni historique ni résultat persisté.
- Sur le cas ATELIER restauré de 250 opérations, la correction de la référence partielle fait passer l’amorce de 16 à 246 segments. Le chemin applicatif direct retourne `FEASIBLE`, 246 segments et 4 non placées, avec double vérification `ACCEPTED` et aucune violation ; ce diagnostic de 42,9 s n’est pas une mesure PERF-02.

## Preuves et révision

Les tests de référence topologique, de délais maximaux, de successeurs protégés et d’insertion de réglage, les 154 tests domaine, les 40 tests Python, les 57 tests adaptateur et les 64 tests worker sur PostgreSQL sont requis. E2E-02 ATELIER doit rester vert sur le parcours complet et l’interruption CP-SAT. Réviser cet ADR si une amorce devient une contrainte du modèle résolu, si un fingerprint différent est accepté, si une ancienne preuve reste courante, ou si une campagne réduit les contraintes pour améliorer un percentile.
