"""Référence gloutonne déterministe : premier créneau faisable.

Ordre de priorité : priorité décroissante, échéance croissante (absente en
dernier), identifiant croissant pour la stabilité. Chaque travail est placé
au plus tôt en respectant machines et effectif cumulé.
"""

from __future__ import annotations

import time

from .model import Assignment, Problem, Solution, UnplacedJob, evaluate


def _earliest(problem: Problem, job, placed: list[Assignment]) -> tuple[int, int] | None:
    """Plus tôt (début, machine) faisable, machine la plus basse d'abord."""
    candidates = {job.release}
    for a in placed:
        candidates.add(max(job.release, a.end))
    for start in sorted(candidates):
        end = start + job.duration
        if end > problem.horizon:
            continue
        load = job.workers
        if problem.workforce_capacity is not None and job.workers > 0:
            for a in placed:
                other = next(j for j in problem.jobs if j.id == a.job_id)
                if other.workers > 0 and a.start < end and start < a.end:
                    load += other.workers
            if load > problem.workforce_capacity:
                continue
        for m in range(problem.machine_count):
            if all(end <= a.start or start >= a.end for a in placed if a.machine == m):
                return start, m
    return None


def solve(problem: Problem, time_limit_sec: float = 60.0) -> Solution:
    start_wall = time.perf_counter()
    ordered = sorted(
        problem.jobs,
        key=lambda j: (-j.priority, j.due if j.due is not None else problem.horizon, j.id),
    )
    placed: list[Assignment] = []
    unplaced = []
    for job in ordered:
        found = _earliest(problem, job, placed)
        if found is None:
            unplaced.append((job.id, "OUTSIDE_HORIZON"))
        else:
            start, machine = found
            placed.append(Assignment(job.id, machine, start, start + job.duration))
    placed.sort(key=lambda a: (a.start, a.job_id))
    assignments = tuple(placed)
    tardiness, makespan = evaluate(problem, assignments)
    return Solution(
        case_id=problem.case_id,
        solver="greedy-reference",
        solver_version="0.1.0",
        status="FEASIBLE",
        assignments=assignments,
        unplaced=tuple(UnplacedJob(j, r) for j, r in unplaced),
        weighted_tardiness=tardiness,
        makespan=makespan,
        parameters={"order": [j.id for j in ordered]},
        wall_time_sec=time.perf_counter() - start_wall,
        solve_time_sec=time.perf_counter() - start_wall,
    )
