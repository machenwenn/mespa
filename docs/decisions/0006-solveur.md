# 0006 · Prototype de solveur APS (MES-002)

- **Date** : 2026-12-27
- **Statut** : Acté pour le prototype ; le moteur définitif reste à confirmer en MES-009
- **Lié à** : [plan](../plan.md) MES-002, [spécification APS](../specs/aps.md) REQ-APS-004/005, [recette OPT-01 et HUM-01](../recette/README.md), [cas discriminant](../../examples/solver.json), ADR 0006 (registre), ADR 0011

## Problème observable

Le premier jalon exige un solveur d'optimisation à capacité finie, pas seulement
une heuristique gloutonne. Il faut choisir un moteur libre, installable sur
site, capable de contraintes cumulatives (machines et effectif), rapide et
reproductible, et le comparer à la référence gloutonne sur des cas vérifiables.

## Options évaluées

Trois options exécutées dans [`solver/prototype`](../../solver/prototype/README.md),
commandes reproductibles documentées :

| Critère | OR-Tools CP-SAT 9.15 (Apache-2.0) | PuLP 3.3 + CBC embarqué (BSD-3 / EPL-2.0) | Référence gloutonne (Python pur) |
|---|---|---|---|
| Licence | Apache-2.0, roue binaire, installation hors ligne reproductible | Licences libres compatibles, roue binaire embarquée | Aucune dépendance |
| Installation sur site | `pip install -r requirements.txt` épinglé, venv isolé hors workspace pnpm | Idem | Aucune |
| Contraintes cumulatives | Natives : intervalles optionnels, `NoOverlap`, `Cumulative` | Par discrétisation temporelle (pas de 60 s) : explosion des binaires | Parcours de points candidats |
| Preuve de statut | `OPTIMAL` prouvé, `INFEASIBLE` démontré, borne et écart sous limite | Pas de preuve sous limite de temps ; une solution rendue à la limite de 20 s sur BENCH-60 a échoué au vérificateur indépendant | Aucun statut prouvé (`FEASIBLE`) |
| Temps mesuré (moyenne 3 essais) | OPT-01 ~5 ms, HUM-01 ~10 ms, BENCH-60 (60 travaux, 4 machines, effectif 5, budget 10 s) ~10,0 s | OPT-01 ~249 ms, HUM-01 ~895 ms, BENCH-60 ~38,7 s (limite atteinte) | OPT-01 <1 ms, HUM-01 <1 ms, BENCH-60 ~143 ms |
| Reproductibilité | Graine et 1 fil fixés : sorties identiques (test `test_reproductibilite_cpsat`) | Graine enregistrée, pas de garantie bit à bit | Déterministe par construction |

## Décision

**Retenir OR-Tools CP-SAT comme candidat solveur du jalon**, en processus
Python isolé piloté par le worker Node.js (REQ-APS-004), avec la référence
gloutonne comme point de comparaison obligatoire et comme amorce (`AddHint`) du
modèle CP-SAT. PuLP/CBC reste l'alternative libre documentée si CP-SAT venait à
bloquer ; le glouton pur ne clôture pas la tâche APS.

## Conséquences

- Le prototype vit dans `solver/prototype`, hors du workspace pnpm : aucune
  modification du manifeste racine, aucune dépendance ajoutée au lockfile.
- Toute solution, y compris celle d'un solveur, passe le vérificateur
  indépendant (`mespa_proto/validate.py`) avant d'être émise ; la CLI échoue
  (code 2) sinon. C'est ce contrôle qui a détecté la solution CBC non vérifiée
  sous limite de temps.
- Statuts émis : `OPTIMAL` (preuve CP-SAT), `FEASIBLE`, `INFEASIBLE` (modèle),
  `UNKNOWN`. Un travail non placé porte une raison (`OUTSIDE_HORIZON`,
  `TIME_LIMIT`).
- Objectif lexicographique du prototype : retard pondéré (poids isolé), puis
  somme des fins comme départage.

## Preuves mesurées (2026-12-27, Windows, Python 3.13, Node v22.19.0)

- OPT-01 : CP-SAT `OPTIMAL` ordre [B, A], retard pondéré 0 (preuve) ; glouton
  [A, B] à 5 400 s, conforme à `expected` ; PuLP `OPTIMAL` 0. Sorties dans
  [`solver/prototype/examples/opt-01.cpsat.json`](../../solver/prototype/examples/opt-01.cpsat.json).
- HUM-01 : CP-SAT, PuLP et glouton placent deux travaux à 0 et le troisième
  à 3 600 s (deux départs à 6 h, troisième à 7 h), tous vérifiés.
- `python -m unittest discover -s tests` : 10 tests au vert (OPT-01, HUM-01,
  infaisabilité démontrée, refus d'entrée hors horizon, rejet d'une solution
  invalide, reproductibilité).
- BENCH-60 (60 travaux, 4 machines, effectif 5, horizon 12 h, graine 42) :
  glouton 0 s de retard en ~143 ms ; CP-SAT amorcé atteint 0 en 10 s de budget
  (`FEASIBLE`, sans preuve dans le budget) ; PuLP atteint la limite sans
  solution vérifiée.

## Compatibilité

Aucune dépendance du domaine ni du web vers le solveur : le prototype échange
du JSON sérialisé. Le manifeste racine et le lockfile pnpm sont inchangés.

## Retour arrière

Supprimer la branche `feat/MES-002-solveur` et le dossier `solver/prototype` ;
l'ADR 0006 du registre reste « choix du moteur ouvert ». Passer à PuLP/CBC
nécessite de réécrire le modèle en MILP indexé sur le temps et de renforcer le
vérificateur de statut.

## Condition de révision

Reouvrir si CP-SAT ne tient pas les volumes de la recette (jusqu'à 20 000
opérations) dans le budget de 60 s de simulation, si sa licence ou sa
disponibilité hors ligne change, ou si MES-009 invalide l'objectif
lexicographique proposé.
