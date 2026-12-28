"""Candidat solveur : OR-Tools CP-SAT (Apache-2.0), processus Python isolé.

Modèle : intervalles optionnels par machine avec exclusion, capacité humaine
cumulée, retard pondéré en objectif. Secondes relatives à l'origine du cas.
Graine et nombre de fils fixés pour la reproductibilité du prototype.
"""

from __future__ import annotations

import time

import ortools
from ortools.sat.python import cp_model

from .model import Assignment, IndustrialProblem, IndustrialSolution, Problem, Solution, UnplacedJob, evaluate


def solve(
    problem: Problem,
    time_limit_sec: float = 30.0,
    threads: int = 1,
    seed: int = 0,
    hint: tuple[Assignment, ...] | None = None,
) -> Solution:
    start_wall = time.perf_counter()
    model = cp_model.CpModel()

    starts = {}
    ends = {}
    machine_intervals: list[list] = [[] for _ in range(problem.machine_count)]
    presence_by_job: dict[str, list] = {}
    workforce_intervals = []
    workforce_demands = []

    for job in problem.jobs:
        latest = problem.horizon - job.duration
        s = model.NewIntVar(job.release, latest, f"s_{job.id}")
        e = model.NewIntVar(job.release + job.duration, problem.horizon, f"e_{job.id}")
        model.Add(e == s + job.duration)
        starts[job.id] = s
        ends[job.id] = e

        presences = []
        for m in range(problem.machine_count):
            present = model.NewBoolVar(f"on_{job.id}_m{m}")
            iv = model.NewOptionalIntervalVar(s, job.duration, e, present, f"iv_{job.id}_m{m}")
            machine_intervals[m].append(iv)
            presences.append(present)
            if job.workers > 0:
                workforce_intervals.append(iv)
                workforce_demands.append(job.workers)
        presence_by_job[job.id] = presences
        if problem.machine_count == 1:
            model.Add(presences[0] == 1)
        else:
            model.Add(sum(presences) == 1)

    for m in range(problem.machine_count):
        model.AddNoOverlap(machine_intervals[m])

    if problem.workforce_capacity is not None and workforce_intervals:
        model.AddCumulative(workforce_intervals, workforce_demands, problem.workforce_capacity)

    # Objectif lexicographique : retard pondéré d'abord, puis compacité
    # (somme des fins) pour départager les égalités sans changer le niveau
    # supérieur. Le poids BIG isole strictement le premier niveau.
    big = problem.horizon * (len(problem.jobs) + 1) + 1
    objective_terms = []
    for job in problem.jobs:
        if job.due is not None and job.weight > 0:
            late = model.NewIntVar(0, problem.horizon, f"late_{job.id}")
            model.AddMaxEquality(late, [ends[job.id] - job.due, 0])
            objective_terms.append(big * job.weight * late)
        objective_terms.append(ends[job.id])
    if objective_terms:
        model.Minimize(sum(objective_terms))
    if hint:
        for a in hint:
            model.AddHint(starts[a.job_id], a.start)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_sec
    solver.parameters.num_search_workers = threads
    solver.parameters.random_seed = seed
    status = solver.Solve(model)
    solve_time = time.perf_counter() - start_wall

    names = {
        cp_model.OPTIMAL: "OPTIMAL",
        cp_model.FEASIBLE: "FEASIBLE",
        cp_model.INFEASIBLE: "INFEASIBLE",
        cp_model.MODEL_INVALID: "INFEASIBLE",
        cp_model.UNKNOWN: "UNKNOWN",
    }
    status_name = names.get(status, "UNKNOWN")

    assignments: list[Assignment] = []
    unplaced: list[UnplacedJob] = []
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        for job in problem.jobs:
            s = solver.Value(starts[job.id])
            machine = 0
            if problem.machine_count > 1:
                machine = next(
                    m for m, p in enumerate(presence_by_job[job.id]) if solver.Value(p)
                )
            assignments.append(Assignment(job.id, machine, s, s + job.duration))
        assignments.sort(key=lambda a: (a.start, a.job_id))
    else:
        reason = "OUTSIDE_HORIZON" if status_name == "INFEASIBLE" else "TIME_LIMIT"
        unplaced = [UnplacedJob(job.id, reason) for job in problem.jobs]

    tardiness, makespan = evaluate(problem, tuple(assignments))
    return Solution(
        case_id=problem.case_id,
        solver="ortools-cpsat",
        solver_version=ortools.__version__,
        status=status_name,
        assignments=tuple(assignments),
        unplaced=tuple(unplaced),
        weighted_tardiness=tardiness,
        makespan=makespan,
        parameters={"seed": seed, "threads": threads, "timeLimitSec": time_limit_sec, "hinted": hint is not None},
        wall_time_sec=time.perf_counter() - start_wall,
        solve_time_sec=solve_time,
    )


def solve_industrial(
    problem: IndustrialProblem,
    time_limit_sec: float = 30.0,
    threads: int = 1,
    seed: int = 0,
) -> IndustrialSolution:
    from .industrial_cpsat import solve

    return solve(problem, time_limit_sec=time_limit_sec, threads=threads, seed=seed)
