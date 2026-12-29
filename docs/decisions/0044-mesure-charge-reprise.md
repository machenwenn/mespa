# ADR 0044 · Mesure de charge sur le trajet réel et reprise physique isolée

- Date : 2026-12-29
- Statut : acté pour MES-030, preuves partielles consignées dans le dossier de recette
- Mission : [MES-030](../missions/MES-030.md) · cas PERF-02 et OPS-02

## Problème observable

L’ancien PERF-01 chronométrait deux fonctions pures avec peu d’échantillons et ignorait les appels API absents de configuration tout en retournant un succès. Il ne mesurait ni pagination, ni navigateur, ni file, ni solveur, ni vérification, ni engagement. Un export logique cohérent ne démontrait pas davantage la perte maximale admissible : sans incident réel, couverture WAL et dernière transaction récupérée, le RPO restait inconnu.

## Options évaluées

| Option | Preuve apportée | Limite | Décision |
|---|---|---|---|
| Conserver les temps de fonctions du domaine | Mesure locale reproductible | Ne représente pas le parcours utilisateur | Rejetée comme preuve PERF-02 |
| Simuler API, solveur ou navigateur | Exécution rapide | Faux positifs sur les cibles critiques | Rejetée |
| Mesurer HTTP, PostgreSQL, Chromium, worker et CP-SAT réels | Trajet complet et étapes dominantes | Préparation et coût des campagnes | Retenue |
| Accepter un échantillon partiel favorable | Rapport rapidement disponible | Masque erreurs, timeouts et résultats invalides | Rejetée |
| Restaurer un export logique | Cohérence des tables à un instant | Aucun RPO WAL démontré | Conservée seulement comme diagnostic suspendu |
| Restauration physique sur instance distincte | WAL, incident et transaction récupérable | Arrêts destructifs contrôlés | Retenue pour OPS-02 |

## Décision

1. **Matrice stricte.** Les séries comportent trois échauffements puis au moins 30 mesures pour `plan-read`, `gantt-5000`, `local-gesture` et `validated-move`, et 20 pour `calculate-1000`. Le percentile est le rang `ceil(0,95 × n)` dans la série ordonnée. Erreurs, timeouts, conflits et résultats invalides restent visibles sur tous les essais ; un échantillon incomplet ne produit jamais de verdict favorable.
2. **Trajet complet.** La lecture suit toute la pagination. Le Gantt et le geste utilisent Chromium, avec défilement jusqu’à un segment réel avant mesure de la virtualisation. Le déplacement est vérifié dans les deux sens par `commanderDeplacement`, puis relit la version et mesure la commande et le délai SSE. Le calcul attend un résultat persisté accepté et compte les `operationStates` réellement transmis. Deux sessions peuvent être séquentielles ou réellement concurrentes, avec indices et conflits conservés. Les rapports conservent les tentatives brutes, p50/p95/maximum, dispersion, environnement, démarrage à froid séparé et couverture des étapes.
3. **Profils chargeables.** ATELIER conserve son manifeste historique sur deux sections et engage les gammes figées vérifiées. CALCUL, VUE et VOLUME utilisent un générateur versionné distinct avec gammes finies, groupes d’alternatives, effectifs et calendriers explicites. Le chargeur passe par les services d’administration puis `engagerVersionInitiale` et relit indépendamment les cardinalités. CALCUL exige une simulation CP-SAT persistée, complète et acceptée ; VUE et VOLUME engagent la référence déterministe seulement après `verifierPlan` complet. Le rapport `initialPlan` distingue ces modes. Aucune opération, durée ou solution n’est substituée dans le parcours applicatif.
4. **Métriques additives.** La migration 0016 ajoute `simulation_result.metrics JSONB NOT NULL DEFAULT '{}'` avec contrôle de type objet. Le worker y enregistre file, modèle, solveur, vérification et persistance ; l’adaptateur mesure temps mural, CPU et RSS maximal. Les anciens résultats restent lisibles avec `{}` et ces mesures ne changent ni empreintes métier ni droits d’engagement.
5. **Reprise physique probante.** La source et la cible sont loopback et distinctes. Une restauration physique conserve le même nom de base sur les deux instances ; le mode logique conserve des noms `_ops02_source` et `_ops02_target` distincts. Les confirmations et approbations explicites sont obligatoires. Un message WAL transactionnel technique de couverture puis un marqueur de dernière transaction sont écrits dans deux segments distincts, sans ajouter de ligne métier ; un segment de couverture identique au marqueur invalide la preuve.
6. **Verdict OPS-02 strict.** Le succès exige incident injecté, segments WAL archivés, marqueur récupéré, RPO/RTO mesurés, instantanés identiques, worker redémarré, bail expiré terminé avec succès, absence de double effet, lecture et déplacement worker arrêté, retour de l’artefact précédent avec projection active non vide et refus de mutation base arrêtée. Tout élément absent laisse le rapport `suspendu` ; un dépassement de cible ou une différence métier le fait `échouer`.
7. **Preuves expurgées.** Les sauvegardes, identifiants, cookies et répertoires de données restent hors du dépôt. Seuls les rapports techniques expurgés sont versionnés. Une mesure locale ne devient jamais une capacité du site ni une autorisation de pilote.

## Conséquences

- Les campagnes peuvent terminer avec un rapport négatif complet : cela clôt la mesure, pas le passage au pilote.
- Les profils de charge plus réalistes exposent les coûts de vérification et de chargement au lieu de les masquer derrière des fonctions pures. Le coût quadratique de la référence a dépassé dix minutes sur une préparation VUE de diagnostic : VUE et VOLUME restent non mesurés tant que la préparation et les séries strictes n’aboutissent pas.
- La restauration physique impose une fenêtre destructive isolée et un nettoyage explicite des deux instances.
- Les consommateurs de résultat tolèrent l’absence de métriques ; aucun ancien résultat n’est réécrit.
- Les corrections de référence et le modèle CP-SAT compact sont tracés dans [ADR 0045](0045-reference-amorce-cpsat.md) ; ils ne modifient aucun seuil PERF-02.

## Compatibilité et retour arrière

La colonne 0016 est additive et son `down` retire seulement cette colonne. L’artefact applicatif précédent ignore les métriques et relit les résultats sans perte d’historique. PERF-01 devient un wrapper de compatibilité vers PERF-02 plutôt que de conserver un faux succès. Le retour arrière ne supprime ni versions, ni jobs, ni résultats métier.

## Preuves et révision

Les commandes sont dans les runbooks [PERF-02](../exploitation/perf-02-runbook.md) et [OPS-02](../exploitation/ops-02-runbook.md), avec les rapports dans [MES-030](../recette/MES-030-preuve.md). Réviser cet ADR si une mesure simulée rejoint le chemin critique, si un échantillon incomplet est déclaré favorable, si un export logique est présenté comme un RPO, ou si les métriques modifient une empreinte ou un droit métier.
