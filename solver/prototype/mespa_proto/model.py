"""Modèle d'entrée et de sortie du prototype de solveur.

Temps en secondes relatives à l'origine du cas. Toutes les durées sont des
entiers positifs. Un travail non placé porte une raison exploitable.
"""

from __future__ import annotations

from dataclasses import dataclass, field


STATUS = ("OPTIMAL", "FEASIBLE", "INFEASIBLE", "UNKNOWN")


@dataclass(frozen=True)
class Job:
    id: str
    duration: int
    priority: int = 1
    due: int | None = None
    weight: int = 1
    release: int = 0
    workers: int = 0


@dataclass(frozen=True)
class Problem:
    case_id: str
    horizon: int
    machine_count: int = 1
    workforce_capacity: int | None = None
    jobs: tuple[Job, ...] = field(default_factory=tuple)

    @classmethod
    def from_dict(cls, data: dict) -> "Problem":
        if data.get("unit") != "second":
            raise ValueError("unit doit être 'second'")
        workforce = data.get("workforce")
        jobs_list = []
        for job in data["jobs"]:
            duration = job["duration"]
            if isinstance(duration, bool) or not isinstance(duration, int):
                raise ValueError(f"durée entière requise pour {job['id']}")
            jobs_list.append(
                Job(
                    id=str(job["id"]),
                    duration=duration,
                    priority=int(job.get("priority", 1)),
                    due=int(job["due"]) if job.get("due") is not None else None,
                    weight=int(job.get("weight", 1)),
                    release=int(job.get("release", 0)),
                    workers=int(job.get("workers", 0)),
                )
            )
        jobs = tuple(jobs_list)
        for job in jobs:
            if job.duration <= 0:
                raise ValueError(f"durée non positive pour {job.id}")
            if job.release < 0 or job.release + job.duration > int(data["horizon"]):
                raise ValueError(f"travail {job.id} hors horizon")
            if workforce is None and job.workers > 0:
                raise ValueError(f"travail {job.id} demande du personnel sans capacité déclarée")
        if workforce is not None and any(job.workers < 0 for job in jobs):
            raise ValueError("besoin humain négatif")
        return cls(
            case_id=str(data.get("caseId", "CAS")),
            horizon=int(data["horizon"]),
            machine_count=int(data.get("machineCount", 1)),
            workforce_capacity=int(workforce["capacity"]) if workforce else None,
            jobs=jobs,
        )


@dataclass(frozen=True)
class Assignment:
    job_id: str
    machine: int
    start: int
    end: int


@dataclass(frozen=True)
class UnplacedJob:
    job_id: str
    reason: str


@dataclass(frozen=True)
class Solution:
    case_id: str
    solver: str
    solver_version: str
    status: str
    assignments: tuple[Assignment, ...]
    unplaced: tuple[UnplacedJob, ...] = field(default_factory=tuple)
    weighted_tardiness: int = 0
    makespan: int = 0
    parameters: dict = field(default_factory=dict)
    wall_time_sec: float = 0.0
    solve_time_sec: float = 0.0

    def to_dict(self) -> dict:
        return {
            "caseId": self.case_id,
            "solver": {"name": self.solver, "version": self.solver_version},
            "status": self.status,
            "parameters": self.parameters,
            "assignments": [
                {"jobId": a.job_id, "machine": f"M{a.machine + 1}", "start": a.start, "end": a.end}
                for a in sorted(self.assignments, key=lambda a: (a.start, a.job_id))
            ],
            "unplaced": [{"jobId": u.job_id, "reason": u.reason} for u in self.unplaced],
            "indicators": {
                "weightedTardiness": self.weighted_tardiness,
                "makespan": self.makespan,
                "placedJobs": len(self.assignments),
                "unplacedJobs": len(self.unplaced),
            },
            "timing": {"wallTimeSec": round(self.wall_time_sec, 6), "solveTimeSec": round(self.solve_time_sec, 6)},
        }


def evaluate(problem: Problem, assignments: tuple[Assignment, ...]) -> tuple[int, int]:
    """Retard pondéré cumulé et fin du dernier travail. Indépendant des solveurs."""
    by_job = {job.id: job for job in problem.jobs}
    tardiness = 0
    makespan = 0
    for a in assignments:
        job = by_job[a.job_id]
        if job.due is not None:
            tardiness += job.weight * max(0, a.end - job.due)
        makespan = max(makespan, a.end)
    return tardiness, makespan
