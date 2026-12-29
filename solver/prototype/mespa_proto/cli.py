"""Ligne de commande du prototype de solveur MES-002.

Lit un cas JSON, exécute le solveur demandé, vérifie le résultat avec le
vérificateur indépendant puis écrit la sortie structurée sur stdout ou dans
un fichier.

Exemples :
    python -m mespa_proto.cli --case ../../examples/solver.json --solver cpsat
    python -m mespa_proto.cli --case cases/hum-01.json --solver greedy
"""

from __future__ import annotations

import argparse
import json
import resource
import sys
import time
from pathlib import Path

from . import cpsat, greedy, pulp_cbc
from .industrial_validate import validate_industrial
from .model import INDUSTRIAL_FORMAT, IndustrialProblem, Problem
from .validate import validate

SOLVERS = {
    "cpsat": cpsat.solve,
    "pulp": pulp_cbc.solve,
    "greedy": lambda problem, time_limit_sec, threads, seed: greedy.solve(problem, time_limit_sec),
}


def write_metrics(path: str | None, started: float) -> None:
    if path is None:
        return
    usage = resource.getrusage(resource.RUSAGE_SELF)
    payload = {
        "solverWallTimeMs": (time.perf_counter() - started) * 1000,
        "userCpuMs": usage.ru_utime * 1000,
        "systemCpuMs": usage.ru_stime * 1000,
        "maxRssKb": usage.ru_maxrss,
    }
    Path(path).write_text(json.dumps(payload) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="mespa_proto", description="Prototype de solveur APS (MES-002)")
    parser.add_argument("--case", required=True, help="chemin du cas JSON")
    parser.add_argument("--solver", choices=sorted(SOLVERS), default="cpsat")
    parser.add_argument("--time-limit", type=float, default=30.0, help="budget en secondes")
    parser.add_argument("--threads", type=int, default=1, help="fils de recherche (1 = déterministe)")
    parser.add_argument("--seed", type=int, default=0, help="graine")
    parser.add_argument("--output", help="fichier de sortie JSON (stdout sinon)")
    parser.add_argument("--metrics-output", help="fichier technique de mesures d'exécution")
    args = parser.parse_args(argv)
    started = time.perf_counter()

    try:
        raw = json.loads(Path(args.case).read_text(encoding="utf-8"))
        industrial = raw.get("format") == INDUSTRIAL_FORMAT
        if raw.get("format") is not None and not industrial:
            raise ValueError(f"format de cas non pris en charge : {raw.get('format')}")
        if industrial:
            if args.solver != "cpsat":
                raise ValueError("le format industriel exige CP-SAT, sans repli implicite")
            problem = IndustrialProblem.from_dict(raw)
            solution = cpsat.solve_industrial(problem, args.time_limit, args.threads, args.seed)
            errors = validate_industrial(problem, solution)
        else:
            problem = Problem.from_dict(raw)
            if args.solver == "cpsat":
                hint = greedy.solve(problem).assignments
                solution = cpsat.solve(problem, args.time_limit, args.threads, args.seed, hint=hint)
            else:
                solution = SOLVERS[args.solver](problem, args.time_limit, args.threads, args.seed)
            errors = validate(problem, solution.assignments)
    except (ValueError, KeyError, TypeError) as error:
        print(f"entrée ou modèle industriel refusé : {error}", file=sys.stderr)
        write_metrics(args.metrics_output, started)
        return 3

    if errors and (industrial or solution.status in ("OPTIMAL", "FEASIBLE")):
        print("échec de la vérification indépendante :", file=sys.stderr)
        for error in errors:
            print(" -", error, file=sys.stderr)
        write_metrics(args.metrics_output, started)
        return 2

    payload = solution.to_dict()
    payload["verified"] = not errors
    text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    write_metrics(args.metrics_output, started)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
