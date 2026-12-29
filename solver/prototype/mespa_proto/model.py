"""Modèle d'entrée et de sortie du prototype de solveur.

Temps en secondes relatives à l'origine du cas. Toutes les durées sont des
entiers positifs. Un travail non placé porte une raison exploitable.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field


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


INDUSTRIAL_FORMAT = "mespa-industrial-v1"


def _integer(value, label: str, minimum: int | None = None) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{label} : entier requis")
    if minimum is not None and value < minimum:
        raise ValueError(f"{label} : valeur minimale {minimum}")
    return value


def _identifier(value, label: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{label} : identifiant requis")
    return value


@dataclass(frozen=True)
class PhaseSeconds:
    setup: int = 0
    startup: int = 0
    run: int = 0
    unallocated: int = 0

    @classmethod
    def from_dict(cls, data: dict, label: str) -> "PhaseSeconds":
        return cls(
            setup=_integer(data.get("setup"), f"{label}.setup", 0),
            startup=_integer(data.get("startup"), f"{label}.startup", 0),
            run=_integer(data.get("run"), f"{label}.run", 0),
            unallocated=_integer(data.get("unallocated"), f"{label}.unallocated", 0),
        )

    @property
    def total(self) -> int:
        return self.setup + self.startup + self.run + self.unallocated

    @property
    def production(self) -> int:
        return self.startup + self.run + self.unallocated


@dataclass(frozen=True)
class Window:
    start: int
    end: int


@dataclass(frozen=True)
class IndustrialSlot:
    id: str
    resource_id: str
    windows: tuple[Window, ...]
    initial_setup_key: str | None


@dataclass(frozen=True)
class FixedSegment:
    operation_id: str
    order_id: str
    slot_id: str
    resource_id: str
    start: int
    end: int
    setup_key: str | None
    setup_seconds: int
    phases: PhaseSeconds | None = None
    base_setup_seconds: int | None = None


@dataclass(frozen=True)
class Precedence:
    operation_id: str
    min_delay_seconds: int
    max_delay_seconds: int | None = None
    completed_end_seconds: int | None = None


@dataclass(frozen=True)
class WorkforceNeed:
    pool_id: str
    setup: int
    startup: int
    run: int


@dataclass(frozen=True)
class IndustrialOperation:
    id: str
    order_id: str
    duration_seconds: int
    release: int
    due: int | None
    weight: int
    interruptible: bool
    eligible_slot_ids: tuple[str, ...]
    phases: PhaseSeconds
    predecessors: tuple[Precedence, ...]
    setup_key: str | None
    started: bool
    fixed_required: bool
    fixed_segments: tuple[FixedSegment, ...]
    invalid_reason: dict | None
    workforce_needs: tuple[WorkforceNeed, ...]
    priority_class: str = "standard"
    priority_class_rank: int = 99
    reference_segments: tuple[FixedSegment, ...] = ()
    hint_segments: tuple[FixedSegment, ...] | None = None
    hint_placed: bool | None = None
    zones: tuple[int, int] | None = None

    @property
    def production_seconds(self) -> int:
        return self.phases.production


def operation_references(operation: IndustrialOperation) -> tuple[FixedSegment, ...]:
    return operation.reference_segments if operation.hint_segments is None else operation.hint_segments


@dataclass(frozen=True)
class Reservation(FixedSegment):
    external: bool = True
    workforce_needs: tuple[WorkforceNeed, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class SetupRule:
    id: str
    section_id: str
    from_setup_key: str
    to_setup_key: str
    setup_seconds: int


@dataclass(frozen=True)
class StaffingWindow:
    pool_id: str
    start: int
    end: int
    headcount: int


@dataclass(frozen=True)
class IndustrialProblem:
    case_id: str
    horizon: int
    slots: tuple[IndustrialSlot, ...]
    operations: tuple[IndustrialOperation, ...]
    reservations: tuple[Reservation, ...]
    setup_rules: tuple[SetupRule, ...]
    workforce_pools: tuple[StaffingWindow, ...]
    parameters: dict
    profile: dict | None
    allow_partial: bool
    engagement_allowed: bool
    unsupported_constraints: tuple[str, ...]
    expected: dict | None = None
    orders: tuple[dict, ...] = ()
    reference_objective: dict = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: dict) -> "IndustrialProblem":
        if data.get("format") != INDUSTRIAL_FORMAT:
            raise ValueError("format mespa-industrial-v1 requis")
        if data.get("unit") != "second":
            raise ValueError("unit doit être 'second'")
        case_id = _identifier(data.get("caseId"), "caseId")
        horizon = _integer(data.get("horizon"), "horizon", 1)
        slots = []
        slot_map = {}
        for index, raw in enumerate(data.get("slots", [])):
            slot_id = _identifier(raw.get("id"), f"slots[{index}].id")
            if slot_id in slot_map:
                raise ValueError(f"slot dupliqué {slot_id}")
            resource_id = _identifier(raw.get("resourceId"), f"slots[{index}].resourceId")
            initial = raw.get("initialSetupKey")
            if initial is not None:
                initial = _identifier(initial, f"slots[{index}].initialSetupKey")
            windows = []
            previous_end = None
            for raw_window in raw.get("windows", []):
                start = _integer(raw_window.get("start"), f"fenêtre {slot_id}.start")
                end = _integer(raw_window.get("end"), f"fenêtre {slot_id}.end")
                if end <= start or (previous_end is not None and start < previous_end):
                    raise ValueError(f"fenêtres non triées ou chevauchantes pour {slot_id}")
                windows.append(Window(start, end))
                previous_end = end
            slot = IndustrialSlot(slot_id, resource_id, tuple(windows), initial)
            slots.append(slot)
            slot_map[slot_id] = slot

        def fixed_segment(raw: dict, label: str) -> FixedSegment:
            start = _integer(raw.get("start"), f"{label}.start")
            end = _integer(raw.get("end"), f"{label}.end")
            if end <= start:
                raise ValueError(f"{label} : durée non positive")
            setup_key = raw.get("setupKey")
            if setup_key is not None:
                setup_key = _identifier(setup_key, f"{label}.setupKey")
            setup_seconds = _integer(raw.get("setupSeconds"), f"{label}.setupSeconds", 0)
            base_setup_seconds = _integer(raw.get("baseSetupSeconds", setup_seconds), f"{label}.baseSetupSeconds", 0)
            return FixedSegment(
                operation_id=_identifier(raw.get("operationId"), f"{label}.operationId"),
                order_id=_identifier(raw.get("orderId"), f"{label}.orderId"),
                slot_id=_identifier(raw.get("slotId"), f"{label}.slotId"),
                resource_id=_identifier(raw.get("resourceId"), f"{label}.resourceId"),
                start=start,
                end=end,
                setup_key=setup_key,
                setup_seconds=setup_seconds,
                phases=PhaseSeconds.from_dict(raw["phases"], f"{label}.phases") if raw.get("phases") is not None else None,
                base_setup_seconds=base_setup_seconds,
            )

        def validate_needs(raw_needs: list, label: str) -> tuple[WorkforceNeed, ...]:
            needs = tuple(
                WorkforceNeed(
                    pool_id=_identifier(value.get("poolId"), f"groupe de {label}"),
                    setup=_integer(value.get("setup"), f"besoin setup de {label}", 0),
                    startup=_integer(value.get("startup"), f"besoin startup de {label}", 0),
                    run=_integer(value.get("run"), f"besoin run de {label}", 0),
                )
                for value in raw_needs
            )
            pool_ids = [need.pool_id for need in needs]
            if len(set(pool_ids)) != len(pool_ids):
                raise ValueError(f"groupe dupliqué pour {label}")
            return needs

        def validate_fixed_phases(segments: tuple[FixedSegment, ...], needs: tuple[WorkforceNeed, ...], label: str) -> None:
            positive = any(need.setup + need.startup + need.run > 0 for need in needs)
            for segment in segments:
                if (positive and segment.phases is None) or (
                    segment.phases is not None
                    and (segment.phases.total != segment.end - segment.start or segment.phases.setup != segment.setup_seconds)
                ):
                    raise ValueError(f"répartition de phases absente ou incohérente pour {label}")

        operations = []
        operation_map = {}
        for index, raw in enumerate(data.get("operations", [])):
            operation_id = _identifier(raw.get("id"), f"operations[{index}].id")
            if operation_id in operation_map:
                raise ValueError(f"opération dupliquée {operation_id}")
            order_id = _identifier(raw.get("orderId"), f"operations[{index}].orderId")
            phase = PhaseSeconds.from_dict(raw.get("phases", {}), f"operations[{index}].phases")
            duration = _integer(raw.get("durationSeconds"), f"operations[{index}].durationSeconds", 1)
            if duration != phase.total:
                raise ValueError(f"durée incohérente avec les phases pour {operation_id}")
            due = raw.get("due")
            if due is not None:
                due = _integer(due, f"operations[{index}].due")
            weight = _integer(raw.get("weight"), f"poids de {operation_id}", 1)
            if weight > 1_000_000:
                raise ValueError(f"poids borné requis pour {operation_id}")
            priority_class = raw.get("priorityClass", "standard")
            if not isinstance(priority_class, str) or not priority_class:
                raise ValueError(f"classe de priorité invalide pour {operation_id}")
            priority_class_rank = _integer(raw.get("priorityClassRank", 99), f"rang de classe de {operation_id}", 0)
            zones = None
            if raw.get("zones") is not None:
                frozen = _integer(raw["zones"].get("frozenUntilSeconds"), f"gel de {operation_id}", 0)
                limited = _integer(raw["zones"].get("limitedUntilSeconds"), f"zone limitée de {operation_id}", 1)
                if limited <= frozen:
                    raise ValueError(f"bornes de stabilité non ordonnées pour {operation_id}")
                zones = (frozen, limited)
            eligible = tuple(_identifier(value, f"slot éligible de {operation_id}") for value in raw.get("eligibleSlotIds", []))
            if not eligible or len(set(eligible)) != len(eligible):
                raise ValueError(f"slots éligibles requis et uniques pour {operation_id}")
            for slot_id in eligible:
                if slot_id not in slot_map:
                    raise ValueError(f"slot {slot_id} absent pour {operation_id}")
            reference_segments = tuple(
                fixed_segment(value, f"segment de référence de {operation_id}")
                for value in raw.get("referenceSegments", [])
            )
            for segment in reference_segments:
                slot = slot_map.get(segment.slot_id)
                if (
                    segment.operation_id != operation_id
                    or segment.order_id != order_id
                    or segment.slot_id not in eligible
                    or slot is None
                    or slot.resource_id != segment.resource_id
                    or segment.end > horizon
                ):
                    raise ValueError(f"segment de référence incohérent pour {operation_id}")
            hint_segments = None if raw.get("hintSegments") is None else tuple(
                fixed_segment(value, f"segment d’amorce de {operation_id}")
                for value in raw["hintSegments"]
            )
            for segment in hint_segments or ():
                slot = slot_map.get(segment.slot_id)
                if (
                    segment.operation_id != operation_id
                    or segment.order_id != order_id
                    or segment.slot_id not in eligible
                    or slot is None
                    or slot.resource_id != segment.resource_id
                    or segment.end > horizon
                ):
                    raise ValueError(f"segment d’amorce incohérent pour {operation_id}")
            hint_placed = raw.get("hintPlaced")
            if hint_placed is not None and not isinstance(hint_placed, bool):
                raise ValueError(f"hintPlaced booléen requis pour {operation_id}")
            if hint_placed is False and hint_segments:
                raise ValueError(f"amorce placée et non placée contradictoire pour {operation_id}")
            predecessors = []
            for raw_predecessor in raw.get("predecessors", []):
                minimum = _integer(raw_predecessor.get("minDelaySeconds"), f"délai minimal de {operation_id}", 0)
                maximum = raw_predecessor.get("maxDelaySeconds")
                if maximum is not None:
                    maximum = _integer(maximum, f"délai maximal de {operation_id}", 0)
                    if maximum < minimum:
                        raise ValueError(f"délais incohérents pour {operation_id}")
                completed = raw_predecessor.get("completedEndSeconds")
                if completed is not None:
                    completed = _integer(completed, f"borne de {operation_id}")
                predecessors.append(Precedence(
                    operation_id=_identifier(raw_predecessor.get("operationId"), f"prédécesseur de {operation_id}"),
                    min_delay_seconds=minimum,
                    max_delay_seconds=maximum,
                    completed_end_seconds=completed,
                ))
            fixed = tuple(fixed_segment(value, f"segment fixe de {operation_id}") for value in raw.get("fixedSegments", []))
            for segment in fixed:
                slot = slot_map.get(segment.slot_id)
                if (
                    segment.operation_id != operation_id
                    or segment.order_id != order_id
                    or segment.slot_id not in eligible
                    or slot is None
                    or slot.resource_id != segment.resource_id
                    or segment.end > horizon
                ):
                    raise ValueError(f"segment fixe incohérent pour {operation_id}")
            needs = validate_needs(raw.get("workforceNeeds", []), operation_id)
            validate_fixed_phases(fixed, needs, operation_id)
            validate_fixed_phases(reference_segments, needs, operation_id)
            validate_fixed_phases(hint_segments or (), needs, operation_id)
            setup_key = raw.get("setupKey")
            if setup_key is not None:
                setup_key = _identifier(setup_key, f"setupKey de {operation_id}")
            invalid_reason = raw.get("invalidReason")
            operation = IndustrialOperation(
                id=operation_id,
                order_id=order_id,
                duration_seconds=duration,
                release=_integer(raw.get("release"), f"release de {operation_id}", 0),
                due=due,
                weight=weight,
                interruptible=raw.get("interruptible") is True,
                eligible_slot_ids=eligible,
                phases=phase,
                predecessors=tuple(predecessors),
                setup_key=setup_key,
                started=raw.get("started") is True,
                fixed_required=raw.get("fixedRequired") is True,
                fixed_segments=fixed,
                invalid_reason=invalid_reason,
                workforce_needs=needs,
                priority_class=priority_class,
                priority_class_rank=priority_class_rank,
                reference_segments=reference_segments,
                hint_segments=hint_segments,
                hint_placed=hint_placed,
                zones=zones,
            )
            operations.append(operation)
            operation_map[operation_id] = operation

        operations_by_order = {}
        for operation in operations:
            operations_by_order.setdefault(operation.order_id, []).append(operation)
        for order_id, group in operations_by_order.items():
            first = group[0]
            if any(
                operation.due != first.due
                or operation.weight != first.weight
                or operation.priority_class != first.priority_class
                for operation in group[1:]
            ):
                raise ValueError(f"critères incohérents entre opérations de {order_id}")

        visiting = set()
        visited = set()

        def visit(operation_id: str) -> None:
            if operation_id in visited or operation_id not in operation_map:
                return
            if operation_id in visiting:
                raise ValueError(f"cycle de précédence détecté sur {operation_id}")
            visiting.add(operation_id)
            for predecessor in operation_map[operation_id].predecessors:
                visit(predecessor.operation_id)
            visiting.remove(operation_id)
            visited.add(operation_id)

        for operation_id in operation_map:
            visit(operation_id)

        reservations = []
        for index, raw in enumerate(data.get("reservations", [])):
            segment = fixed_segment(raw, f"reservations[{index}]")
            slot = slot_map.get(segment.slot_id)
            if slot is None or slot.resource_id != segment.resource_id or segment.end > horizon:
                raise ValueError(f"réservation {index} hors ressource ou horizon")
            if not isinstance(raw.get("external"), bool):
                raise ValueError(f"origine de réservation invalide pour {segment.operation_id}")
            needs = validate_needs(raw.get("workforceNeeds", []), f"réservation {segment.operation_id}")
            validate_fixed_phases((segment,), needs, f"réservation {segment.operation_id}")
            reservations.append(Reservation(
                operation_id=segment.operation_id,
                order_id=segment.order_id,
                slot_id=segment.slot_id,
                resource_id=segment.resource_id,
                start=segment.start,
                end=segment.end,
                setup_key=segment.setup_key,
                setup_seconds=segment.setup_seconds,
                phases=segment.phases,
                base_setup_seconds=segment.base_setup_seconds,
                external=raw["external"],
                workforce_needs=needs,
            ))

        setup_rules = tuple(
            SetupRule(
                id=_identifier(raw.get("id"), "setupRule.id"),
                section_id=_identifier(raw.get("sectionId"), "setupRule.sectionId"),
                from_setup_key=_identifier(raw.get("fromSetupKey"), "setupRule.fromSetupKey"),
                to_setup_key=_identifier(raw.get("toSetupKey"), "setupRule.toSetupKey"),
                setup_seconds=_integer(raw.get("setupSeconds"), "setupRule.setupSeconds", 0),
            )
            for raw in data.get("setupRules", [])
        )
        workforce_pools = tuple(
            StaffingWindow(
                pool_id=_identifier(raw.get("poolId"), "workforcePool.poolId"),
                start=_integer(raw.get("start"), "workforcePool.start"),
                end=_integer(raw.get("end"), "workforcePool.end"),
                headcount=_integer(raw.get("headcount"), "workforcePool.headcount", 0),
            )
            for raw in data.get("workforcePools", [])
        )
        for plage in workforce_pools:
            if plage.end <= plage.start:
                raise ValueError(f"plage d'effectif invalide pour {plage.pool_id}")
        pool_ids = {plage.pool_id for plage in workforce_pools}
        for pool_id in pool_ids:
            windows = sorted((plage for plage in workforce_pools if plage.pool_id == pool_id), key=lambda plage: (plage.start, plage.end))
            for previous, current in zip(windows, windows[1:]):
                if current.start < previous.end:
                    raise ValueError(f"chevauchement ambigu des plages d'effectif pour {pool_id}")
        parameters = data.get("parameters")
        if not isinstance(parameters, dict):
            raise ValueError("parameters requis")
        _integer(parameters.get("seed"), "parameters.seed", 0)
        _integer(parameters.get("threads"), "parameters.threads", 1)
        _integer(parameters.get("timeBudgetSeconds"), "parameters.timeBudgetSeconds", 1)
        if not isinstance(data.get("allowPartial"), bool) or not isinstance(data.get("engagementAllowed"), bool):
            raise ValueError("allowPartial et engagementAllowed explicites requis")
        unsupported = data.get("unsupportedConstraints")
        if not isinstance(unsupported, list) or any(not isinstance(code, str) or not code for code in unsupported):
            raise ValueError("unsupportedConstraints explicite requis")
        unsupported_set = set(unsupported)
        if any(operation.phases.unallocated > 0 for operation in operations):
            unsupported_set.add("remaining-phase-allocation")
        profile = data.get("profile")
        if profile is not None and not isinstance(profile, dict):
            raise ValueError("profile invalide")
        expected = data.get("expected")
        if expected is not None and not isinstance(expected, dict):
            raise ValueError("expected invalide")
        raw_orders = data.get("orders", [])
        if not isinstance(raw_orders, list):
            raise ValueError("orders invalide")
        order_ids = set()
        for order in raw_orders:
            if not isinstance(order, dict):
                raise ValueError("OF industriel invalide")
            order_id = _identifier(order.get("id"), "orders.id")
            if order_id in order_ids:
                raise ValueError(f"OF dupliqué {order_id}")
            order_ids.add(order_id)
            _integer(order.get("score"), f"score de {order_id}", 0)
            _integer(order.get("weight"), f"poids de {order_id}", 1)
            _integer(order.get("startingRank"), f"rang de {order_id}", 1)
            _identifier(order.get("priorityClass"), f"classe de {order_id}")
            _integer(order.get("priorityClassRank"), f"rang de classe de {order_id}", 0)
            if not isinstance(order.get("criteria"), list) or not isinstance(order.get("urgency"), dict):
                raise ValueError(f"explications incomplètes pour {order_id}")
        reference_objective = data.get("referenceObjective", {})
        if not isinstance(reference_objective, dict):
            raise ValueError("referenceObjective invalide")
        return cls(
            case_id=case_id,
            horizon=horizon,
            slots=tuple(sorted(slots, key=lambda slot: slot.id)),
            operations=tuple(sorted(operations, key=lambda operation: operation.id)),
            reservations=tuple(sorted(reservations, key=lambda segment: (segment.start, segment.operation_id, segment.slot_id))),
            setup_rules=setup_rules,
            workforce_pools=workforce_pools,
            parameters=parameters,
            profile=profile,
            allow_partial=data["allowPartial"],
            engagement_allowed=data["engagementAllowed"],
            unsupported_constraints=tuple(sorted(unsupported_set)),
            expected=expected,
            orders=tuple(raw_orders),
            reference_objective=reference_objective,
        )


@dataclass(frozen=True)
class IndustrialSegment:
    index: int
    operation_id: str
    order_id: str
    slot_id: str
    resource_id: str
    start: int
    end: int
    phases: PhaseSeconds | None
    fixed: bool

    def to_dict(self) -> dict:
        return {
            "index": self.index,
            "operationId": self.operation_id,
            "orderId": self.order_id,
            "slotId": self.slot_id,
            "resourceId": self.resource_id,
            "start": self.start,
            "end": self.end,
            "phases": asdict(self.phases) if self.phases is not None else None,
            "fixed": self.fixed,
        }


@dataclass(frozen=True)
class IndustrialOperationState:
    operation_id: str
    order_id: str
    placed: bool
    setup_seconds: int
    duration_seconds: int
    phases: PhaseSeconds
    slot_id: str | None = None
    first_start: int | None = None
    real_end: int | None = None

    def to_dict(self) -> dict:
        result = {
            "operationId": self.operation_id,
            "orderId": self.order_id,
            "placed": self.placed,
            "setupSeconds": self.setup_seconds,
            "durationSeconds": self.duration_seconds,
            "phases": asdict(self.phases),
        }
        if self.slot_id is not None:
            result["slotId"] = self.slot_id
        if self.first_start is not None:
            result["firstStart"] = self.first_start
        if self.real_end is not None:
            result["realEnd"] = self.real_end
        return result


@dataclass(frozen=True)
class IndustrialSolution:
    case_id: str
    solver: str
    solver_version: str
    status: str
    solution_kind: str
    complete: bool
    engageable: bool
    segments: tuple[IndustrialSegment, ...]
    reservations: tuple[IndustrialSegment, ...]
    operation_states: tuple[IndustrialOperationState, ...]
    unplaced: tuple[dict, ...]
    incomplete_orders: int
    weighted_tardiness: int
    setup_seconds: int
    makespan: int
    parameters: dict
    unsupported_constraints: tuple[str, ...]
    workforce: tuple[dict, ...]
    wall_time_sec: float = 0.0
    solve_time_sec: float = 0.0
    bound: float | None = None
    optimality_gap: float | None = None
    objective: tuple[dict, ...] = ()
    level_reached: int = 0
    order_explanations: tuple[dict, ...] = ()
    stability: tuple[dict, ...] = ()
    max_tardiness: int = 0
    late_urgent_orders: int = 0
    limited_moves: int = 0
    absolute_shift_seconds: int = 0

    def to_dict(self) -> dict:
        placed = sum(1 for state in self.operation_states if state.placed)
        return {
            "format": INDUSTRIAL_FORMAT,
            "caseId": self.case_id,
            "solver": {"name": self.solver, "version": self.solver_version},
            "status": self.status,
            "solutionKind": self.solution_kind,
            "complete": self.complete,
            "engageable": self.engageable,
            "verificationScope": "supported-constraints",
            "parameters": self.parameters,
            "segments": [segment.to_dict() for segment in self.segments],
            "reservations": [segment.to_dict() for segment in self.reservations],
            "operationStates": [state.to_dict() for state in self.operation_states],
            "unplaced": list(self.unplaced),
            "workforce": list(self.workforce),
            "objective": list(self.objective),
            "levelReached": self.level_reached,
            "orderExplanations": list(self.order_explanations),
            "stability": list(self.stability),
            "indicators": {
                "incompleteOrders": self.incomplete_orders,
                "weightedTardinessSeconds": self.weighted_tardiness,
                "maxTardinessSeconds": self.max_tardiness,
                "lateUrgentOrders": self.late_urgent_orders,
                "limitedMoves": self.limited_moves,
                "absoluteShiftSeconds": self.absolute_shift_seconds,
                "setupSeconds": self.setup_seconds,
                "makespan": self.makespan,
                "placedOperations": placed,
                "unplacedOperations": len(self.operation_states) - placed,
            },
            "unsupportedConstraints": list(self.unsupported_constraints),
            "timing": {"wallTimeSec": round(self.wall_time_sec, 6), "solveTimeSec": round(self.solve_time_sec, 6)},
            **({"bound": self.bound} if self.bound is not None else {}),
            **({"optimalityGap": self.optimality_gap} if self.optimality_gap is not None else {}),
        }
