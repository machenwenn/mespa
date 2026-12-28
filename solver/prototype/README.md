# Prototype de solveur APS (MES-002)

Prototype exécutable du candidat solveur d'optimisation à capacité finie, dans
le périmètre de [MES-002](../../docs/plan.md). Il compare deux options libres
(OR-Tools CP-SAT et PuLP/CBC) à la référence gloutonne sur les cas de recette
[OPT-01](../../examples/solver.json) et HUM-01. L'arbitrage est consigné dans
[l'ADR 0006](../../docs/decisions/0006-solveur.md).

Aucune dépendance n'est ajoutée au manifeste racine : ce prototype vit hors du
workspace pnpm, avec son propre environnement Python reproductible.

## Installation (environnement vierge)

Depuis ce dossier, avec Python ≥ 3.11 :

```sh
python -m venv .venv
# Windows :  .venv\Scripts\pip install -r requirements.txt
# Linux/macOS : .venv/bin/pip install -r requirements.txt
```

`.venv/` est ignoré par git. Les versions sont épinglées dans
[requirements.txt](requirements.txt) (OR-Tools 9.15.6755, Apache-2.0 ;
PuLP 3.3.0 avec CBC embarqué).

## Commandes reproductibles

Depuis ce dossier (`solver/prototype`) :

```sh
# Tests unitaires (OPT-01, HUM-01, OPT-04, HUM-02, infaisabilité, vérification indépendante)
.venv/Scripts/python -m unittest discover -s tests -v

# Cas discriminant OPT-01 : solveur CP-SAT, référence gloutonne, alternative CBC
.venv/Scripts/python -m mespa_proto.cli --case ../../examples/solver.json --solver cpsat
.venv/Scripts/python -m mespa_proto.cli --case ../../examples/solver.json --solver greedy
.venv/Scripts/python -m mespa_proto.cli --case ../../examples/solver.json --solver pulp

# Cas à deux opérateurs HUM-01 (trois machines, deux personnes, trois travaux)
.venv/Scripts/python -m mespa_proto.cli --case cases/hum-01.json --solver cpsat
.venv/Scripts/python -m mespa_proto.cli --case cases/hum-01.json --solver greedy
.venv/Scripts/python -m mespa_proto.cli --case cases/hum-01.json --solver pulp
```

Options : `--time-limit` (budget en secondes, 30 par défaut), `--threads`
(1 par défaut, déterministe), `--seed` (0 par défaut), `--output` (fichier JSON).
Chaque exécution vérifie le plan avec le [vérificateur indépendant](mespa_proto/validate.py)
et échoue (code 2) si une contrainte dure est violée. Les sorties de
référence sont dans [examples/](examples/).

## Contrat de sortie

```json
{
  "caseId": "OPT-01",
  "solver": {"name": "ortools-cpsat", "version": "9.15.6755"},
  "status": "OPTIMAL | FEASIBLE | INFEASIBLE | UNKNOWN",
  "parameters": {"seed": 0, "threads": 1, "timeLimitSec": 30.0},
  "assignments": [{"jobId": "B", "machine": "M1", "start": 0, "end": 1800}],
  "unplaced": [{"jobId": "…", "reason": "OUTSIDE_HORIZON | TIME_LIMIT"}],
  "indicators": {"weightedTardiness": 0, "makespan": 7200, "placedJobs": 2, "unplacedJobs": 0},
  "timing": {"wallTimeSec": 0.01, "solveTimeSec": 0.01},
  "verified": true
}
```

Temps en secondes relatives à l'origine du cas. `OPTIMAL` n'est émis qu'avec
preuve CP-SAT ; `INFEASIBLE` est une impossibilité démontrée du modèle.

## Formats et limites

Les petits cas historiques sans `format` conservent le modèle à machines identiques. PuLP/CBC y discrétise le temps en pas de 60 s ; CP-SAT travaille en secondes entières. Ce format historique ne doit pas être utilisé pour une photographie industrielle.

Le format `mespa-industrial-v1` est réservé à CP-SAT et refuse tout repli implicite. Il modélise les slots UUID et leurs fenêtres, l'éligibilité, les opérations continues ou interruptibles, les réservations, les précédences min/max et les réglages par voisin immédiat. Les intervalles optionnels et circuits évitent une variable binaire par seconde. Les segments de sortie portent les phases et les motifs structurés.

Les effectifs humains par phase et groupe sont modélisés par des intervalles optionnels et une cumulative à capacité locale. La sortie `workforce` expose les pics, demandes, occupations engagées, disponibilités et déficits par intervalle. Les restes sans répartition de phases démontrable, les profils de priorité et les déplacements en zone limitée restent déclarés dans `unsupportedConstraints` lorsqu'ils ne sont pas modélisés. La vérification est limitée à `supported-constraints` et l'engagement reste interdit avant MES-023 et MES-024. Le prototype ne touche à aucune base de données.

Depuis la racine, après build des paquets et du worker :

```sh
MESPA_PYTHON=solver/prototype/.venv/bin/python node --test scripts/opt-04.test.mjs
MESPA_PYTHON=solver/prototype/.venv/bin/python node --test scripts/hum-02.test.mjs
```

Ces scénarios joignent l'entrée métier, le JSON transmis, les segments retournés et, pour HUM-02, le tableau des capacités 8/5/2. Les choix de modèle et de retour arrière sont documentés dans les [ADR 0035](../../docs/decisions/0035-contraintes-cpsat.md) et [ADR 0036](../../docs/decisions/0036-personnel-phases.md).
