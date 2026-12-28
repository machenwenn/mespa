# ADR 0038 · Vérification indépendante sur la photographie originale

- **Date** : 2026-12-28
- **Statut** : acté pour MES-024, preuve technique locale en revue
- **Lié à** : MES-024, VER-02, ADR 0022, ADR 0025, ADR 0026 et ADR 0034 à 0037

## Problème observable

L’adaptateur vérifiait une représentation reconstruite depuis le cas simplifié transmis à Python. Une contrainte perdue lors de cette projection pouvait donc manquer au contrôle. Sur le MICRO VER-02, la suppression du second prédécesseur dans la projection n’était pas signalée comme une violation de précédence : seuls des écarts dérivés apparaissaient. Une solution différente mais valide ne doit pas non plus être refusée par comparaison à un planning unique.

## Options évaluées

| Option | Avantages | Coûts et risques | Décision |
|---|---|---|---|
| Renforcer uniquement le contrôle de la projection | Modification localisée | Une donnée absente de la projection reste absente du contrôle | Rejetée |
| Comparer la sortie à un planning de référence unique | Oracle simple | Refuse des solutions différentes mais physiquement valides et ne prouve pas les contraintes | Rejetée |
| Faire confiance au drapeau Python `verified` | Aucun second calcul | Le drapeau et sa projection peuvent partager le même angle mort | Rejetée comme preuve suffisante |
| Contrôleur pur sur `SimulationInput`, preuve empreintée et revalidation à la consommation | Contrôle indépendant, diagnostics localisables, détection des altérations | Double calcul de référence et revalidations à maintenir | Retenue |
| Ajouter des colonnes relationnelles pour chaque violation | Requêtes SQL directes | Migration et dualité de formats pour un diagnostic déjà JSON | Rejetée à ce stade |

## Décision

`packages/domain/src/verificateur.ts` expose un contrôleur pur, sans SQL, Next, React ni client du solveur. Il lit la photographie validée, le résultat brut, l’instant de contrôle et le budget d’exécution explicite. Il recalcule les charges, les ensembles attendus, les calendriers et hypothèses, les précédences multiples et bornes externes, les phases, les réglages, les interruptions, les effectifs, les verrous, la stabilité, les priorités et les indicateurs. Les profils et zones sont résolus par section ; les engagements externes restent dans les ensembles complets.

La décision distingue :

- `physicalValid` : aucune contrainte physique violée ;
- `complete` : tous les OF et opérations attendus sont résolus et les explications sont complètes ;
- `solverStatus` et `optimalityDeclared` : déclaration du solveur, sans certification mathématique par ce contrôleur ;
- `engagementCandidate` : décision acceptée, résultat physiquement valide et complet, avec statut `OPTIMAL` ou `FEASIBLE` et preuve du solveur présente.

`optimalityCertified` vaut toujours `false`. Un résultat partiel physiquement valide peut être `ACCEPTED` avec `complete:false` et `engagementCandidate:false` ; il reste interdit à l’engagement. `UNKNOWN`, `INFEASIBLE`, une preuve absente ou une contrainte non prise en charge ne sont pas engageables.

Chaque violation porte un code stable, une entité, un identifiant, un intervalle lorsque pertinent, les valeurs attendue et observée et un détail français. Les violations sont dédupliquées et ordonnées. La preuve contient la version du contrôleur, la corrélation, les empreintes de l’entrée et du résultat exact et l’instant de contrôle.

## Adaptateur, worker et persistance

L’adaptateur transmet la photographie originale au contrôle avant d’accepter la sortie brute, puis contrôle à nouveau la forme normalisée. Le worker recompute indépendamment la décision, normalise les résultats acceptés en portée `original-snapshot` et empreinte la charge utile exacte persistée.

Un résultat refusé est conservé avec sa preuve dans `simulation_result.payload`. Le job passe à `FAILED`, terminal, sans nouvelle tentative automatique pour la même incohérence déterministe. L’audit `simulation.verification.refused` conserve la corrélation. Aucun jeton de prévisualisation, segment actif ou événement d’engagement n’est produit.

La prévisualisation et l’application relisent l’entrée et le résultat dans leur transaction. `verifyPersistedSolution` exige la portée `original-snapshot`, un contrat de preuve strict, la version courante du contrôleur, les empreintes exactes et l’égalité de tous les champs stables de la preuve. Seul l’instant du nouveau contrôle est exclu de cette comparaison. Une ancienne version, une entrée ou un résultat altéré, une corrélation modifiée ou une fausse certification d’optimalité est refusé.

Le stockage utilise les colonnes JSONB, l’erreur de job et l’audit existants. Aucune migration n’est ajoutée : les migrations restent `0001` à `0011`. Les anciens résultats restent consultables mais ne sont pas engageables sans une nouvelle vérification compatible.

## Coûts et compatibilité

Le contrôle ne lance pas CP-SAT. Il ajoute en revanche des constructions de référence et des balayages à l’adaptateur, au worker et à chaque consommation engageable. Les tests vérifient son exactitude fonctionnelle ; son coût temporel reste à mesurer sur CALCUL/VOLUME sans le confondre avec une preuve d’optimalité. Les diagnostics refusés occupent le JSONB déjà prévu pour le résultat ; une volumétrie excessive devra être mesurée sur CALCUL/VOLUME avant toute évolution du schéma.

Les petits cas historiques conservent leur adaptateur dédié. Le format industriel porte désormais le profil dans ses paramètres bruts. Les consommateurs qui exigent une preuve refusent explicitement les anciens formats au lieu de substituer des segments artificiels.

## Retour arrière

Suspendre les calculs et les engagements industriels, conserver les photographies, les résultats et le dernier plan validé en lecture, puis restaurer une version applicative compatible. Ne pas supprimer les diagnostics ni accepter silencieusement les anciennes preuves comme solution de repli. Aucune migration `down` n’est nécessaire pour cette décision ; une évolution ultérieure vers des colonnes dédiées devra fournir son propre aller-retour et préserver les preuves existantes.

## Preuves et condition de révision

Le [rapport VER-02](../recette/MES-024-preuve.md) consigne le défaut avant/après, les mutations par famille, les exécutions domaine/adaptateur/worker/PostgreSQL/HTTP, les refus sans mutation et les contrôles communs. Réviser cette décision lors de l’ajout d’un type de contrainte, d’un changement de contrat de preuve, d’un besoin de certification mathématique d’optimalité ou d’une mesure montrant un coût incompatible avec les budgets CALCUL/VOLUME. Toute évolution de l’algorithme de contrôle impose une nouvelle version et une nouvelle vérification avant usage.
