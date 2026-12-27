"""Vérificateur métier indépendant d'un plan proposé.

Ne partage aucun code avec les solveurs : il relit la solution et le cas et
rejette toute violation de contrainte dure (chevauchement machine, effectif
cumulé, fenêtre de libération, horizon, durée).
"""

from __future__ import annotations

from .model import Assignment, Problem


def validate(problem: Problem, assignments: tuple[Assignment, ...]) -> list[str]:
    errors: list[str] = []
    by_job = {job.id: job for job in problem.jobs}
    seen: set[str] = set()

    for a in assignments:
        if a.job_id not in by_job:
            errors.append(f"travail inconnu {a.job_id}")
            continue
        if a.job_id in seen:
            errors.append(f"travail placé deux fois : {a.job_id}")
        seen.add(a.job_id)
        job = by_job[a.job_id]
        if a.end - a.start != job.duration:
            errors.append(f"{a.job_id} : durée {a.end - a.start} != {job.duration}")
        if a.start < job.release:
            errors.append(f"{a.job_id} : début {a.start} avant libération {job.release}")
        if a.end > problem.horizon:
            errors.append(f"{a.job_id} : fin {a.end} hors horizon {problem.horizon}")
        if not 0 <= a.machine < problem.machine_count:
            errors.append(f"{a.job_id} : machine {a.machine} inexistante")

    for m in range(problem.machine_count):
        on_machine = sorted((a for a in assignments if a.machine == m), key=lambda a: a.start)
        for prev, nxt in zip(on_machine, on_machine[1:]):
            if nxt.start < prev.end:
                errors.append(f"chevauchement sur M{m + 1} : {prev.job_id} et {nxt.job_id}")

    if problem.workforce_capacity is not None:
        events: list[tuple[int, int, str]] = []
        for a in assignments:
            job = by_job[a.job_id]
            if job.workers > 0:
                events.append((a.start, job.workers, a.job_id))
                events.append((a.end, -job.workers, a.job_id))
        events.sort()
        load = 0
        for _, delta, job_id in events:
            load += delta
            if load > problem.workforce_capacity:
                errors.append(f"effectif dépassé ({load} > {problem.workforce_capacity}) autour de {job_id}")
                break

    return errors
