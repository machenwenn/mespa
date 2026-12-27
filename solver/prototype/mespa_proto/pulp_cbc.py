"""Alternative libre : PuLP + CBC (formulation MILP indexée sur le temps).

Comparaison avec CP-SAT sur les mêmes cas. Le temps est discrétisé en
pas de `bucket_sec` secondes (par défaut 60 s, diviseur des durées du cas).
Objectif identique : somme des retards pondérés.
"""

from __future__ import annotations

import time

import pulp

from .model import Assignment, Problem, Solution, UnplacedJob, evaluate


def solve(
    problem: Problem,
    time_limit_sec: float = 30.0,
    threads: int = 1,
    seed: int = 0,
    bucket_sec: int = 60,
) -> Solution:
    start_wall = time.perf_counter()
    steps = problem.horizon // bucket_sec
    if problem.horizon % bucket_sec:
        raise ValueError("l'horizon doit être un multiple du pas de temps")
    for job in problem.jobs:
        if job.duration % bucket_sec or job.release % bucket_sec:
            raise ValueError(f"durée ou libération de {job.id} non multiple du pas de temps")

    model = pulp.LpProblem(f"mespa_{problem.case_id}", pulp.LpMinimize)

    # x[job, t] = 1 si le travail démarre au pas t.
    x = {}
    for job in problem.jobs:
        for t in range(0, steps - job.duration // bucket_sec + 1):
            if (t + job.duration // bucket_sec) * bucket_sec <= problem.horizon and t * bucket_sec >= job.release:
                x[job.id, t] = pulp.LpVariable(f"x_{job.id}_{t}", cat="Binary")
        model += pulp.lpSum(x[job.id, t] for t in range(steps) if (job.id, t) in x) == 1, f"un_debut_{job.id}"

    # Machines identiques : au plus machineCount travaux simultanés.
    for t in range(steps):
        occ = []
        for job in problem.jobs:
            duree = job.duration // bucket_sec
            for s in range(max(0, t - duree + 1), min(t, steps - duree) + 1):
                if (job.id, s) in x:
                    occ.append(x[job.id, s])
        if occ:
            model += pulp.lpSum(occ) <= problem.machine_count, f"occ_t{t}"

    # Effectif cumulé par fenêtre glissante.
    if problem.workforce_capacity is not None:
        for t in range(steps):
            demande = []
            for job in problem.jobs:
                if job.workers <= 0:
                    continue
                duree = job.duration // bucket_sec
                for s in range(max(0, t - duree + 1), min(t, steps - duree) + 1):
                    if (job.id, s) in x:
                        demande.append(job.workers * x[job.id, s])
            if demande:
                model += pulp.lpSum(demande) <= problem.workforce_capacity, f"eff_t{t}"

    # Objectif lexicographique : retard pondéré d'abord (poids BIG), puis
    # somme des fins comme départage secondaire.
    big = problem.horizon * (len(problem.jobs) + 1) + 1
    objective = []
    for job in problem.jobs:
        fin = pulp.lpSum(
            ((t + job.duration // bucket_sec) * bucket_sec) * x[job.id, t]
            for t in range(steps)
            if (job.id, t) in x
        )
        if job.due is not None and job.weight > 0:
            retard = pulp.LpVariable(f"r_{job.id}", lowBound=0)
            model += retard >= fin - job.due, f"retard_{job.id}"
            objective.append(big * job.weight * retard)
        objective.append(fin)
    if objective:
        model += pulp.lpSum(objective)
    else:
        model += 0

    solver = pulp.PULP_CBC_CMD(timeLimit=time_limit_sec, threads=threads, msg=False)
    status_code = model.solve(solver)
    solve_time = time.perf_counter() - start_wall

    pulp_status = {
        pulp.LpStatusOptimal: "OPTIMAL",
        pulp.LpStatusNotSolved: "UNKNOWN",
        pulp.LpStatusInfeasible: "INFEASIBLE",
        pulp.LpStatusUnbounded: "UNKNOWN",
        pulp.LpStatusUndefined: "UNKNOWN",
    }
    status_name = pulp_status.get(status_code, "UNKNOWN")
    # CBC ne distingue pas "solution trouvée sous limite de temps" de l'optimal
    # que par le statut ; on reste prudent.
    if status_name == "OPTIMAL" and solve_time >= time_limit_sec:
        status_name = "FEASIBLE"

    assignments: list[Assignment] = []
    unplaced: list[UnplacedJob] = []
    if status_name in ("OPTIMAL", "FEASIBLE"):
        for job in problem.jobs:
            chosen = [t for t in range(steps) if (job.id, t) in x and pulp.value(x[job.id, t]) > 0.5]
            if not chosen:
                unplaced.append(UnplacedJob(job.id, "TIME_LIMIT"))
                continue
            start = chosen[0] * bucket_sec
            end = start + job.duration
            machine = next(
                (
                    m
                    for m in range(problem.machine_count)
                    if all(end <= a.start or start >= a.end for a in assignments if a.machine == m)
                ),
                0,
            )
            assignments.append(Assignment(job.id, machine, start, end))
        assignments.sort(key=lambda a: (a.start, a.job_id))
    else:
        reason = "OUTSIDE_HORIZON" if status_name == "INFEASIBLE" else "TIME_LIMIT"
        unplaced = [UnplacedJob(job.id, reason) for job in problem.jobs]

    tardiness, makespan = evaluate(problem, tuple(assignments))
    return Solution(
        case_id=problem.case_id,
        solver="pulp-cbc",
        solver_version=pulp.__version__,
        status=status_name,
        assignments=tuple(assignments),
        unplaced=tuple(unplaced),
        weighted_tardiness=tardiness,
        makespan=makespan,
        parameters={"seed": seed, "threads": threads, "timeLimitSec": time_limit_sec, "bucketSec": bucket_sec},
        wall_time_sec=time.perf_counter() - start_wall,
        solve_time_sec=solve_time,
    )
