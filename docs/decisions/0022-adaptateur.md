# 0022 · Adaptateur du solveur du premier jalon (MES-009)

- **Date** : 2026-12-27
- **Statut** : Acté pour le premier jalon
- **Lié à** : [plan](../plan.md) MES-009, [spécification APS](../specs/aps.md) REQ-APS-004 à 008, ADR 0006, cas OPT-01/02/03

> Portée de la preuve · Cette décision couvre le modèle du lot 1. La validation sur données industrielles complètes relève de [MES-024](../missions/MES-024.md).

## Problème observable

MES-002 a retenu CP-SAT dans un prototype Python. MES-009 doit brancher ce solveur
derrière un adaptateur propre : processus isolé piloté par le worker Node.js,
entrées/sorties sérialisées, vérification indépendante de chaque solution, variantes de
scénarios explicables — sans accès direct à la base.

## Options évaluées

| Critère | Adaptateur Node → processus Python (retenu) | Solveur embarqué en WASM | Double implémentation TS |
|---|---|---|---|
| Fidélité au prototype mesuré | identique (même code CP-SAT) | réécriture, écart de preuve | divergence de résultats |
| Preuve d'optimalité | oui (CP-SAT) | incertaine | non |
| Coût | spawn par job, borné | licence/taille Wasm | maintenance double |

## Décision

**Adaptateur `solver/adapter` (`@mespa/solver-adapter`)** : le cas JSON est validé
(`INPUT_REJECTED` si un travail dépasse l'horizon), écrit dans un répertoire temporaire,
transmis au CLI `python -m mespa_proto.cli` (budget, threads=1, graine fixés), et la
sortie est revérifiée par le vérificateur du domaine (capacité machine, horizon,
effectif agrégé) avant émission. Une solution invalide fait échouer l'appel.
Les variantes (panne, urgence, heures supplémentaires) sont des transformations pures
du cas, sans mutation du parent — aucun calcul ne modifie les engagements.

## Conséquences

- `solver/*` rejoint le workspace pnpm ; le domaine reste indépendant du solveur.
- CI : job `solveur` installe `solver/prototype/requirements.txt` (versions épinglées,
  licences vérifiées en ADR 0006) et exécute les tests de l'adaptateur.
- Statuts émis : `OPTIMAL` (preuve), `FEASIBLE`, `INFEASIBLE`, `UNKNOWN`, plus
  `INPUT_REJECTED`/`FAILED`/`CANCELLED` pour le cycle de job.

## Compatibilité

Le prototype MES-002 est inchangé. L'interpréteur Python se résout via `MESPA_PYTHON`
puis le venv du prototype selon la plateforme.

## Retour arrière

Supprimer la branche, `solver/adapter` et la sortie `solver/*` du workspace ; revenir
au prototype CLI manuel de MES-002.

## Preuves mesurées

- 8 tests vitest au vert localement (venv Windows, ortools 9.15.6755) et en CI
  (ubuntu, python3 + requirements épinglés) : OPT-01 `OPTIMAL` [B, A] retard 0 prouvé ;
  OPT-02 reproductible graine 42, budget infime sans preuve, modèle impossible refusé,
  solution invalide rejetée ; OPT-03 variantes distinctes, parent intact ; HUM-01
  deux départs à 0, troisième à 3600.

## Condition de révision

Reouvrir si CP-SAT ne tient pas les volumes de la recette (20 000 opérations / 60 s)
ou si le processus isolé doit être remplacé (voir condition de révision ADR 0006).
