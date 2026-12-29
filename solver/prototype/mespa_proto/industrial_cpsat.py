from __future__ import annotations

import time
from dataclasses import dataclass

import ortools
from ortools.sat.python import cp_model

from .model import (
    FixedSegment,
    IndustrialOperation,
    IndustrialOperationState,
    IndustrialProblem,
    IndustrialSegment,
    IndustrialSolution,
    PhaseSeconds,
    Window,
    operation_references,
)
from .workforce import project_workforce, static_workforce_reasons


@dataclass
class WorkInterval:
    presence: object
    start: object
    end: object
    size: object
    first: object
    last: object
    window_start: int
    window_end: int


@dataclass
class PhaseInterval:
    phase: str
    presence: object
    start: object
    end: object
    size: object


@dataclass
class Node:
    key: str
    on: object
    start: object
    end: object
    setup_key: str | None
    setup_var: object
    operation: IndustrialOperation | None = None
    reservation: FixedSegment | None = None


def _setup_for_key(problem: IndustrialProblem, setup_key: str | None, base_setup: int, previous_key: str | None) -> int | None:
    if setup_key is None:
        return base_setup
    if previous_key is not None:
        for rule in problem.setup_rules:
            if rule.from_setup_key == previous_key and rule.to_setup_key == setup_key:
                return rule.setup_seconds
        return 0 if previous_key == setup_key else base_setup
    possible = {base_setup, 0}
    possible.update(rule.setup_seconds for rule in problem.setup_rules if rule.to_setup_key == setup_key)
    return possible.pop() if len(possible) == 1 else None


def _setup_duration(problem: IndustrialProblem, operation: IndustrialOperation, previous_key: str | None) -> int | None:
    return _setup_for_key(problem, operation.setup_key, operation.phases.setup, previous_key)


def _reservation_setup(problem: IndustrialProblem, reservation: FixedSegment, previous_key: str | None) -> int | None:
    base_setup = reservation.base_setup_seconds if reservation.base_setup_seconds is not None else reservation.setup_seconds
    return _setup_for_key(problem, reservation.setup_key, base_setup, previous_key)


def _max_setup(problem: IndustrialProblem, operation: IndustrialOperation) -> int:
    if operation.setup_key is None:
        return operation.phases.setup
    return max(
        [operation.phases.setup, 0]
        + [rule.setup_seconds for rule in problem.setup_rules if rule.to_setup_key == operation.setup_key]
    )


def _constant_bool(model: cp_model.CpModel, value: bool, name: str):
    variable = model.NewBoolVar(name)
    model.Add(variable == int(value))
    return variable


def _phase_segments(operation: IndustrialOperation, slot_id: str, resource_id: str, work: list[tuple[int, int]], setup: int) -> list[IndustrialSegment]:
    merged: list[tuple[int, int]] = []
    for start, end in work:
        if merged and merged[-1][1] == start:
            merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    work = merged
    remaining = {
        "setup": setup,
        "startup": operation.phases.startup,
        "run": operation.phases.run,
        "unallocated": operation.phases.unallocated,
    }
    segments = []
    for start, end in work:
        left = end - start
        allocation = {key: 0 for key in remaining}
        for phase in ("setup", "startup", "run", "unallocated"):
            taken = min(left, remaining[phase])
            allocation[phase] = taken
            remaining[phase] -= taken
            left -= taken
        if left != 0:
            raise ValueError(f"durée de travail incohérente pour {operation.id}")
        segments.append(IndustrialSegment(
            index=0,
            operation_id=operation.id,
            order_id=operation.order_id,
            slot_id=slot_id,
            resource_id=resource_id,
            start=start,
            end=end,
            phases=PhaseSeconds(**allocation),
            fixed=False,
        ))
    if any(value != 0 for value in remaining.values()):
        raise ValueError(f"phases non placées pour {operation.id}")
    return segments


def _indexed(segments: list[IndustrialSegment]) -> tuple[IndustrialSegment, ...]:
    ordered = sorted(segments, key=lambda segment: (segment.start, segment.end, segment.operation_id, segment.slot_id))
    return tuple(
        IndustrialSegment(
            index=index,
            operation_id=segment.operation_id,
            order_id=segment.order_id,
            slot_id=segment.slot_id,
            resource_id=segment.resource_id,
            start=segment.start,
            end=segment.end,
            phases=segment.phases,
            fixed=segment.fixed,
        )
        for index, segment in enumerate(ordered)
    )


def _static_reason(problem: IndustrialProblem, operation: IndustrialOperation) -> dict | None:
    slots = [slot for slot in problem.slots if slot.id in operation.eligible_slot_ids]
    if not slots:
        return {"code": "NO_ELIGIBLE_RESOURCE", "detail": "aucun slot éligible déclaré", "params": {"orderId": operation.order_id}}
    if all(not slot.windows for slot in slots):
        return {
            "code": "CALENDAR_CAPACITY",
            "detail": "aucune fenêtre ouverte sur les slots éligibles",
            "params": {"orderId": operation.order_id, "slotIds": ",".join(operation.eligible_slot_ids)},
        }
    release = max(operation.release, operation.zones[0] if operation.zones and not _is_fixed(operation) else operation.release)
    if release + operation.duration_seconds > problem.horizon:
        return {
            "code": "OUTSIDE_HORIZON",
            "detail": "la charge ne tient pas dans l'horizon depuis la borne avancée ou le gel",
            "params": {"orderId": operation.order_id, "release": release, "duration": operation.duration_seconds},
        }
    return None


def _unplaced_reasons(problem: IndustrialProblem, operation: IndustrialOperation, states: dict[str, IndustrialOperationState], status: str) -> list[dict]:
    reasons = []
    if operation.invalid_reason:
        reasons.append(operation.invalid_reason)
    static = _static_reason(problem, operation)
    if static:
        reasons.append(static)
    reasons.extend(static_workforce_reasons(problem, operation))
    for predecessor in operation.predecessors:
        predecessor_state = states.get(predecessor.operation_id)
        if predecessor_state is not None and not predecessor_state.placed and predecessor.completed_end_seconds is None:
            reasons.append({
                "code": "PREDECESSOR_NOT_SCHEDULABLE",
                "detail": f"prédécesseur {predecessor.operation_id} non placé",
                "params": {"predecessorId": predecessor.operation_id},
            })
        elif predecessor_state is None and predecessor.completed_end_seconds is None:
            reasons.append({
                "code": "PREDECESSOR_NOT_SCHEDULABLE",
                "detail": f"borne du prédécesseur {predecessor.operation_id} inconnue",
                "params": {"predecessorId": predecessor.operation_id},
            })
    if not reasons:
        if status == "INFEASIBLE":
            code = "SETUP_CONFLICT" if operation.setup_key and problem.setup_rules else "RESOURCE_CAPACITY"
            reasons.append({"code": code, "detail": "contrainte dure infaisable dans le modèle industriel", "params": {"orderId": operation.order_id}})
        elif status in ("FEASIBLE", "UNKNOWN"):
            reasons.append({"code": "TIME_LIMIT", "detail": "recherche interrompue avant placement de l'opération", "params": {"orderId": operation.order_id}})
        else:
            reasons.append({"code": "RESOURCE_CAPACITY", "detail": "aucun créneau global faisable dans l'optimum partiel", "params": {"orderId": operation.order_id}})
    if status == "FEASIBLE" and all(reason["code"] != "TIME_LIMIT" for reason in reasons):
        reasons.append({"code": "TIME_LIMIT", "detail": "solution interrompue sans preuve d'optimalité", "params": {"orderId": operation.order_id}})
    return reasons


def _zone(start: int, end: int, zones: tuple[int, int] | None) -> str:
    if zones is None:
        return "libre"
    frozen, limited = zones
    if end > 0 and start < frozen:
        return "gelee"
    if end > frozen and start < limited:
        return "limitee"
    return "libre"


def _zone_deplacement(operation: IndustrialOperation, proposed: list[tuple[int, int]]) -> str:
    zones = [_zone(segment.start, segment.end, operation.zones) for segment in operation.reference_segments]
    zones.extend(_zone(start, end, operation.zones) for start, end in proposed)
    if "gelee" in zones:
        return "gelee"
    if "limitee" in zones:
        return "limitee"
    return "libre"


def _fixed_segments(operation: IndustrialOperation) -> tuple[FixedSegment, ...]:
    if operation.fixed_segments:
        return operation.fixed_segments
    if operation.fixed_required and operation.reference_segments:
        return operation.reference_segments
    if any(_zone(segment.start, segment.end, operation.zones) == "gelee" for segment in operation.reference_segments):
        return operation.reference_segments
    return ()


def _is_fixed(operation: IndustrialOperation) -> bool:
    return operation.fixed_required or bool(_fixed_segments(operation))


def _objective_passes(problem: IndustrialProblem) -> list[dict]:
    raw = problem.parameters.get("objective", {})
    levels = raw.get("levels", []) if isinstance(raw, dict) else []
    if not levels:
        levels = [{"name": name, "weight": 1} for name in ("incompleteOrders", "weightedTardiness", "limitedMoves", "setupCost", "makespan")]
    names = set()
    result = []
    for level in levels:
        name = level.get("name")
        weight = level.get("weight")
        if name not in ("incompleteOrders", "weightedTardiness", "limitedMoves", "setupCost", "makespan") or name in names:
            raise ValueError(f"objectif inconnu ou dupliqué : {name}")
        if isinstance(weight, bool) or not isinstance(weight, int) or weight <= 0 or weight > 1000:
            raise ValueError(f"poids entier borné requis pour {name}")
        names.add(name)
        result.append({"name": name, "weight": weight})
    return result


def _complete_solution_hint(
    model: cp_model.CpModel,
    deadline: float,
    deterministic_budget: float | None,
    threads: int,
    seed: int,
) -> float:
    proto = model.Proto()
    hint = proto.solution_hint
    prefixes = ("placed_", "on_", "start_", "end_", "setup_", "empty_", "first_arc_", "last_arc_", "arc_")
    if not any(proto.variables[index].name.startswith(prefixes) for index in hint.vars):
        return 0
    repair = model.Clone()
    for index, value in zip(hint.vars, hint.values):
        repair.Add(repair.get_int_var_from_proto_index(index) == value)
    repair.ClearHints()
    repair.ClearObjective()
    remaining = deadline - time.perf_counter()
    if remaining <= 0:
        model.clear_hints()
        return 0
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = remaining
    solver.parameters.num_search_workers = threads
    solver.parameters.random_seed = seed
    if deterministic_budget is not None:
        solver.parameters.max_deterministic_time = deterministic_budget
    status = solver.Solve(repair)
    consumed = solver.deterministic_time
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        model.clear_hints()
        return consumed
    model.clear_hints()
    for index in range(len(proto.variables)):
        variable = model.get_int_var_from_proto_index(index)
        repair_variable = repair.get_int_var_from_proto_index(index)
        model.add_hint(variable, solver.Value(repair_variable))
    return consumed


def solve(problem: IndustrialProblem, time_limit_sec: float = 30.0, threads: int = 1, seed: int = 0) -> IndustrialSolution:
    started_wall = time.perf_counter()
    model = cp_model.CpModel()
    operations = {operation.id: operation for operation in problem.operations}
    slots = {slot.id: slot for slot in problem.slots}
    placed = {}
    starts = {}
    ends = {}
    effective_ends = {}
    setup_vars = {}
    duration_vars = {}
    work_intervals = {}
    presences = {}
    nodes_by_slot = {slot.id: [] for slot in problem.slots}
    envelopes_by_slot = {slot.id: [] for slot in problem.slots}
    first_arcs_by_slot: dict[str, dict[int, object]] = {slot.id: {} for slot in problem.slots}
    last_arcs_by_slot: dict[str, dict[int, object]] = {slot.id: {} for slot in problem.slots}
    arc_vars_by_slot: dict[str, dict[tuple[int, int], object]] = {slot.id: {} for slot in problem.slots}
    workforce_intervals: dict[str, list] = {}
    workforce_demands: dict[str, list[int]] = {}

    def register_demand(pool_id: str, interval, count: int) -> None:
        if count <= 0:
            return
        workforce_intervals.setdefault(pool_id, []).append(interval)
        workforce_demands.setdefault(pool_id, []).append(count)

    def fixed_phase_totals(segments: tuple[FixedSegment, ...], label: str) -> PhaseSeconds | None:
        if all(segment.phases is None for segment in segments):
            return None
        totals = {"setup": 0, "startup": 0, "run": 0, "unallocated": 0}
        for segment in segments:
            if segment.phases is None or segment.phases.total != segment.end - segment.start:
                raise ValueError(f"répartition de phases absente ou incohérente pour {label}")
            for phase in ("setup", "startup", "run", "unallocated"):
                totals[phase] += getattr(segment.phases, phase)
        return PhaseSeconds(**totals)

    def register_fixed_demands(segments: tuple[FixedSegment, ...], needs, label: str) -> None:
        for segment in segments:
            if segment.phases is None:
                continue
            cursor = segment.start
            for phase in ("setup", "startup", "run", "unallocated"):
                duration = getattr(segment.phases, phase)
                start = cursor
                end = cursor + duration
                cursor = end
                if duration == 0 or phase == "unallocated":
                    continue
                for need in needs:
                    count = getattr(need, phase)
                    if count <= 0:
                        continue
                    interval = model.NewIntervalVar(start, duration, end, f"fixed_{label}_{need.pool_id}_{phase}_{start}")
                    register_demand(need.pool_id, interval, count)

    capacity_points = sorted({
        point
        for window in problem.workforce_pools
        for point in (window.start, window.end)
    })

    def work_windows(slot, interruptible: bool) -> list[Window]:
        if not interruptible:
            return list(slot.windows)
        result = []
        for window in slot.windows:
            cuts = [window.start, *(point for point in capacity_points if window.start < point < window.end), window.end]
            for start, end in zip(cuts, cuts[1:]):
                if end > start:
                    result.append(Window(start, end))
        return result

    for operation in problem.operations:
        if operation.invalid_reason:
            continue
        if operation.phases.unallocated and operation.setup_key is not None:
            raise ValueError(f"répartition du reste inconnue incompatible avec le réglage séquentiel de {operation.id}")
        fixed_segments = _fixed_segments(operation)
        if _is_fixed(operation):
            if not fixed_segments:
                raise ValueError(f"placement fixe absent pour {operation.id}")
            fixed_slots = {segment.slot_id for segment in fixed_segments}
            if len(fixed_slots) != 1:
                raise ValueError(f"opération fixe multislot interdite pour {operation.id}")
            if sum(segment.end - segment.start for segment in fixed_segments) < operation.duration_seconds:
                raise ValueError(f"segments fixes plus courts que la charge de {operation.id}")

    for operation in problem.operations:
        fixed_segments = _fixed_segments(operation)
        fixed = not operation.invalid_reason and _is_fixed(operation)
        maximum_setup = _max_setup(problem, operation)
        setup = model.NewIntVar(0, maximum_setup, f"setup_{operation.id}")
        duration = model.NewIntVar(operation.production_seconds, maximum_setup + operation.production_seconds, f"duration_{operation.id}")
        model.Add(duration == setup + operation.production_seconds)
        setup_vars[operation.id] = setup
        duration_vars[operation.id] = duration
        if operation.setup_key is None:
            model.Add(setup == operation.phases.setup)

        if fixed:
            presence = _constant_bool(model, True, f"placed_{operation.id}")
            fixed_slot = fixed_segments[0].slot_id
            first = min(segment.start for segment in fixed_segments)
            last = max(segment.end for segment in fixed_segments)
            start = model.NewIntVar(first, first, f"start_{operation.id}")
            end = model.NewIntVar(last, last, f"end_{operation.id}")
            model.Add(duration <= sum(segment.end - segment.start for segment in fixed_segments))
            presences[operation.id] = {fixed_slot: presence}
            work_intervals[operation.id] = []
            node = Node(operation.id, presence, start, end, operation.setup_key, setup, operation=operation)
            nodes_by_slot[fixed_slot].append(node)
            envelopes_by_slot[fixed_slot].append(model.NewIntervalVar(start, last - first, end, f"envelope_{operation.id}"))
            totals = fixed_phase_totals(fixed_segments, operation.id)
            if totals is not None:
                model.Add(setup == totals.setup)
                for phase in ("startup", "run", "unallocated"):
                    if getattr(totals, phase) != getattr(operation.phases, phase):
                        raise ValueError(f"total de phase {phase} incohérent pour {operation.id}")
                register_fixed_demands(fixed_segments, operation.workforce_needs, operation.id)
        else:
            presence = model.NewBoolVar(f"placed_{operation.id}")
            raw_release = max(operation.release, operation.zones[0] if operation.zones else operation.release)
            release = min(problem.horizon, raw_release)
            start = model.NewIntVar(release, problem.horizon, f"start_{operation.id}")
            end = model.NewIntVar(0, problem.horizon, f"end_{operation.id}")
            model.Add(start == release).OnlyEnforceIf(presence.Not())
            model.Add(end == release).OnlyEnforceIf(presence.Not())
            if raw_release + operation.production_seconds > problem.horizon:
                model.Add(presence == 0)
            model.Add(end >= start + duration).OnlyEnforceIf(presence)
            model.Add(setup == 0).OnlyEnforceIf(presence.Not())
            if not problem.allow_partial and not operation.invalid_reason:
                model.Add(presence == 1)
            if operation.invalid_reason:
                model.Add(presence == 0)
            operation_presences = {}
            operation_work = []
            operation_phase_intervals: list[PhaseInterval] = []
            phase_sizes_by_slot: dict[str, dict[str, list]] = {}
            for slot_id in operation.eligible_slot_ids:
                slot = slots[slot_id]
                on_slot = model.NewBoolVar(f"on_{operation.id}_{slot_id}")
                operation_presences[slot_id] = on_slot
                size = model.NewIntVar(0, problem.horizon, f"envelope_size_{operation.id}_{slot_id}")
                model.Add(size == end - start)
                envelope = model.NewOptionalIntervalVar(start, size, end, on_slot, f"envelope_{operation.id}_{slot_id}")
                envelopes_by_slot[slot_id].append(envelope)
                nodes_by_slot[slot_id].append(Node(operation.id, on_slot, start, end, operation.setup_key, setup, operation=operation))
                phase_sizes_by_slot[slot_id] = {phase: [] for phase in ("setup", "startup", "run", "unallocated")}
                if not operation.interruptible:
                    maximum_size = maximum_setup + operation.production_seconds
                    model.Add(end == start + duration).OnlyEnforceIf(on_slot)
                    window_presences = []
                    for window_index, window in enumerate(work_windows(slot, False)):
                        window_start = max(0, window.start)
                        window_end = min(problem.horizon, window.end)
                        if window_end <= window_start:
                            continue
                        window_presence = model.NewBoolVar(f"window_{operation.id}_{slot_id}_{window_index}")
                        window_presences.append(window_presence)
                        model.Add(start >= window_start).OnlyEnforceIf(window_presence)
                        model.Add(end <= window_end).OnlyEnforceIf(window_presence)
                    model.Add(sum(window_presences) == on_slot)
                    work_size = model.NewIntVar(0, maximum_size, f"active_work_size_{operation.id}_{slot_id}")
                    model.Add(work_size == duration).OnlyEnforceIf(on_slot)
                    model.Add(work_size == 0).OnlyEnforceIf(on_slot.Not())
                    operation_work.append(WorkInterval(on_slot, start, end, work_size, on_slot, on_slot, 0, problem.horizon))
                    work_phase_sizes = []
                    for phase in ("setup", "startup", "run", "unallocated"):
                        maximum_phase = maximum_setup if phase == "setup" else getattr(operation.phases, phase)
                        if maximum_phase == 0:
                            continue
                        phase_presence = model.NewBoolVar(f"phase_{operation.id}_{slot_id}_{phase}")
                        model.Add(phase_presence <= on_slot)
                        phase_start = model.NewIntVar(0, problem.horizon, f"phase_start_{operation.id}_{slot_id}_{phase}")
                        phase_end = model.NewIntVar(0, problem.horizon, f"phase_end_{operation.id}_{slot_id}_{phase}")
                        phase_size = model.NewIntVar(0, maximum_phase, f"phase_size_{operation.id}_{slot_id}_{phase}")
                        model.Add(phase_size >= 1).OnlyEnforceIf(phase_presence)
                        model.Add(phase_size == 0).OnlyEnforceIf(phase_presence.Not())
                        model.Add(phase_start >= start).OnlyEnforceIf(phase_presence)
                        model.Add(phase_end <= end).OnlyEnforceIf(phase_presence)
                        phase_interval = model.NewOptionalIntervalVar(
                            phase_start,
                            phase_size,
                            phase_end,
                            phase_presence,
                            f"phase_iv_{operation.id}_{slot_id}_{phase}",
                        )
                        item = PhaseInterval(phase, phase_presence, phase_start, phase_end, phase_size)
                        operation_phase_intervals.append(item)
                        phase_sizes_by_slot[slot_id][phase].append(phase_size)
                        work_phase_sizes.append(phase_size)
                        for need in operation.workforce_needs:
                            register_demand(need.pool_id, phase_interval, getattr(need, phase, 0))
                    model.Add(work_size == sum(work_phase_sizes))
                else:
                    for window_index, window in enumerate(work_windows(slot, True)):
                        window_start = max(0, window.start)
                        window_end = min(problem.horizon, window.end)
                        if window_end <= window_start:
                            continue
                        work_presence = model.NewBoolVar(f"work_{operation.id}_{slot_id}_{window_index}")
                        model.Add(work_presence <= on_slot)
                        work_start = model.NewIntVar(window_start, window_end - 1, f"work_start_{operation.id}_{slot_id}_{window_index}")
                        work_end = model.NewIntVar(window_start + 1, window_end, f"work_end_{operation.id}_{slot_id}_{window_index}")
                        interval_size = model.NewIntVar(1, window_end - window_start, f"work_size_{operation.id}_{slot_id}_{window_index}")
                        maximum_size = window_end - window_start
                        work_size = model.NewIntVar(0, maximum_size, f"active_work_size_{operation.id}_{slot_id}_{window_index}")
                        model.Add(work_size == interval_size).OnlyEnforceIf(work_presence)
                        model.Add(work_size == 0).OnlyEnforceIf(work_presence.Not())
                        interval = model.NewOptionalIntervalVar(work_start, interval_size, work_end, work_presence, f"work_iv_{operation.id}_{slot_id}_{window_index}")
                        model.Add(work_start >= start).OnlyEnforceIf(work_presence)
                        model.Add(work_end <= end).OnlyEnforceIf(work_presence)
                        first = model.NewBoolVar(f"first_{operation.id}_{slot_id}_{window_index}")
                        last = model.NewBoolVar(f"last_{operation.id}_{slot_id}_{window_index}")
                        model.Add(first <= work_presence)
                        model.Add(last <= work_presence)
                        model.Add(start == work_start).OnlyEnforceIf(first)
                        model.Add(end == work_end).OnlyEnforceIf(last)
                        operation_work.append(WorkInterval(work_presence, work_start, work_end, work_size, first, last, window_start, window_end))
                        work_phase_sizes = []
                        for phase in ("setup", "startup", "run", "unallocated"):
                            maximum_phase = maximum_setup if phase == "setup" else getattr(operation.phases, phase)
                            if maximum_phase == 0:
                                continue
                            phase_presence = model.NewBoolVar(f"phase_{operation.id}_{slot_id}_{window_index}_{phase}")
                            model.Add(phase_presence <= work_presence)
                            phase_start = model.NewIntVar(window_start, window_end, f"phase_start_{operation.id}_{slot_id}_{window_index}_{phase}")
                            phase_end = model.NewIntVar(window_start, window_end, f"phase_end_{operation.id}_{slot_id}_{window_index}_{phase}")
                            phase_size = model.NewIntVar(0, maximum_phase, f"phase_size_{operation.id}_{slot_id}_{window_index}_{phase}")
                            model.Add(phase_size >= 1).OnlyEnforceIf(phase_presence)
                            model.Add(phase_size == 0).OnlyEnforceIf(phase_presence.Not())
                            model.Add(phase_start >= work_start).OnlyEnforceIf(phase_presence)
                            model.Add(phase_end <= work_end).OnlyEnforceIf(phase_presence)
                            phase_interval = model.NewOptionalIntervalVar(
                                phase_start,
                                phase_size,
                                phase_end,
                                phase_presence,
                                f"phase_iv_{operation.id}_{slot_id}_{window_index}_{phase}",
                            )
                            item = PhaseInterval(phase, phase_presence, phase_start, phase_end, phase_size)
                            operation_phase_intervals.append(item)
                            phase_sizes_by_slot[slot_id][phase].append(phase_size)
                            work_phase_sizes.append(phase_size)
                            for need in operation.workforce_needs:
                                register_demand(need.pool_id, phase_interval, getattr(need, phase, 0))
                        model.Add(work_size == sum(work_phase_sizes))
                for phase in ("setup", "startup", "run", "unallocated"):
                    total = sum(phase_sizes_by_slot[slot_id][phase])
                    target = setup if phase == "setup" else getattr(operation.phases, phase)
                    model.Add(total == target).OnlyEnforceIf(on_slot)
                    model.Add(total == 0).OnlyEnforceIf(on_slot.Not())
            phase_rank = {phase: index for index, phase in enumerate(("setup", "startup", "run", "unallocated"))}
            for earlier in operation_phase_intervals:
                for later in operation_phase_intervals:
                    if phase_rank[earlier.phase] < phase_rank[later.phase]:
                        model.Add(earlier.end <= later.start).OnlyEnforceIf([earlier.presence, later.presence])
            model.Add(sum(operation_presences.values()) == presence)
            presences[operation.id] = operation_presences
            work_intervals[operation.id] = operation_work
            maximum_duration = maximum_setup + operation.production_seconds
            work_total = model.NewIntVar(0, maximum_duration, f"work_total_{operation.id}")
            model.Add(work_total == duration).OnlyEnforceIf(presence)
            model.Add(work_total == 0).OnlyEnforceIf(presence.Not())
            if operation_work:
                model.Add(sum(item.size for item in operation_work) == work_total)
                model.Add(sum(item.first for item in operation_work) == presence)
                model.Add(sum(item.last for item in operation_work) == presence)
                if not operation.interruptible:
                    model.Add(sum(item.presence for item in operation_work) == presence)
            else:
                model.Add(presence == 0)
        placed[operation.id] = presence
        starts[operation.id] = start
        ends[operation.id] = end
        effective_end = model.NewIntVar(0, problem.horizon, f"effective_end_{operation.id}")
        model.Add(effective_end == end).OnlyEnforceIf(presence)
        model.Add(effective_end == 0).OnlyEnforceIf(presence.Not())
        effective_ends[operation.id] = effective_end

    for reservation in problem.reservations:
        presence = _constant_bool(model, True, f"reservation_{reservation.operation_id}_{reservation.start}")
        setup = model.NewIntVar(reservation.setup_seconds, reservation.setup_seconds, f"reservation_setup_{reservation.operation_id}_{reservation.start}")
        start = model.NewIntVar(reservation.start, reservation.start, f"reservation_start_{reservation.operation_id}_{reservation.start}")
        end = model.NewIntVar(reservation.end, reservation.end, f"reservation_end_{reservation.operation_id}_{reservation.start}")
        nodes_by_slot[reservation.slot_id].append(Node(reservation.operation_id, presence, start, end, reservation.setup_key, setup, reservation=reservation))
        envelopes_by_slot[reservation.slot_id].append(model.NewIntervalVar(start, reservation.end - reservation.start, end, f"reservation_iv_{reservation.operation_id}_{reservation.start}"))
        totals = fixed_phase_totals((reservation,), f"réservation {reservation.operation_id}")
        if totals is not None:
            if totals.setup != reservation.setup_seconds:
                raise ValueError(f"réglage incohérent pour la réservation {reservation.operation_id}")
            register_fixed_demands((reservation,), reservation.workforce_needs, f"réservation {reservation.operation_id}")

    workforce_pool_ids = {window.pool_id for window in problem.workforce_pools}
    workforce_pool_ids.update(need.pool_id for operation in problem.operations for need in operation.workforce_needs)
    workforce_pool_ids.update(need.pool_id for reservation in problem.reservations for need in reservation.workforce_needs)
    for pool_id in sorted(workforce_pool_ids):
        intervals = workforce_intervals.get(pool_id, [])
        demands = workforce_demands.get(pool_id, [])
        if not intervals:
            continue
        windows = [window for window in problem.workforce_pools if window.pool_id == pool_id]
        maximum_demand = max(
            [getattr(need, phase) for operation in problem.operations for need in operation.workforce_needs if need.pool_id == pool_id for phase in ("setup", "startup", "run")]
            + [getattr(need, phase) for reservation in problem.reservations for need in reservation.workforce_needs if need.pool_id == pool_id for phase in ("setup", "startup", "run")]
            + [0]
        )
        capacity = max([window.headcount for window in windows] + ([maximum_demand] if not windows else [0]))
        points = {0, problem.horizon}
        for window in windows:
            points.add(max(0, min(problem.horizon, window.start)))
            points.add(max(0, min(problem.horizon, window.end)))
        ordered = sorted(points)
        for start, end in zip(ordered, ordered[1:]):
            if end <= start:
                continue
            middle = start + (end - start) / 2
            covering = [window for window in windows if window.start <= middle < window.end]
            local_capacity = covering[0].headcount if len(covering) == 1 else None
            unavailable = capacity - local_capacity if local_capacity is not None else capacity
            if unavailable <= 0:
                continue
            interval = model.NewIntervalVar(start, end - start, end, f"unavailable_{pool_id}_{start}")
            intervals.append(interval)
            demands.append(unavailable)
        model.AddCumulative(intervals, demands, capacity)

    for operation in problem.operations:
        for predecessor in operation.predecessors:
            successor_placed = placed[operation.id]
            successor_start = starts[operation.id]
            predecessor_operation = operations.get(predecessor.operation_id)
            if predecessor_operation is not None:
                predecessor_placed = placed[predecessor.operation_id]
                predecessor_end = ends[predecessor.operation_id]
                model.Add(predecessor_placed == 1).OnlyEnforceIf(successor_placed)
                model.Add(successor_start >= predecessor_end + predecessor.min_delay_seconds).OnlyEnforceIf(successor_placed)
                if predecessor.max_delay_seconds is not None:
                    model.Add(successor_start <= predecessor_end + predecessor.max_delay_seconds).OnlyEnforceIf(successor_placed)
            elif predecessor.completed_end_seconds is not None:
                model.Add(successor_start >= predecessor.completed_end_seconds + predecessor.min_delay_seconds).OnlyEnforceIf(successor_placed)
                if predecessor.max_delay_seconds is not None:
                    model.Add(successor_start <= predecessor.completed_end_seconds + predecessor.max_delay_seconds).OnlyEnforceIf(successor_placed)
            else:
                model.Add(successor_placed == 0)

    for slot in problem.slots:
        nodes = nodes_by_slot[slot.id]
        if envelopes_by_slot[slot.id]:
            model.AddNoOverlap(envelopes_by_slot[slot.id])
        if not nodes:
            continue
        arcs = []
        empty = model.NewBoolVar(f"empty_{slot.id}")
        model.Add(sum(node.on for node in nodes) == 0).OnlyEnforceIf(empty)
        model.Add(sum(node.on for node in nodes) > 0).OnlyEnforceIf(empty.Not())
        arcs.append((0, 0, empty))
        for index, node in enumerate(nodes, start=1):
            arcs.append((index, index, node.on.Not()))
            first_arc = model.NewBoolVar(f"first_arc_{slot.id}_{node.key}_{index}")
            first_arcs_by_slot[slot.id][index] = first_arc
            arcs.append((0, index, first_arc))
            initial_setup = _setup_duration(problem, node.operation, slot.initial_setup_key) if node.operation else _reservation_setup(problem, node.reservation, slot.initial_setup_key)
            if initial_setup is None:
                model.Add(first_arc == 0)
            else:
                model.Add(node.setup_var == initial_setup).OnlyEnforceIf(first_arc)
            last_arc = model.NewBoolVar(f"last_arc_{slot.id}_{node.key}_{index}")
            last_arcs_by_slot[slot.id][index] = last_arc
            arcs.append((index, 0, last_arc))
            for other_index, other in enumerate(nodes, start=1):
                if index == other_index:
                    continue
                arc = model.NewBoolVar(f"arc_{slot.id}_{index}_{other_index}")
                arc_vars_by_slot[slot.id][index, other_index] = arc
                arcs.append((index, other_index, arc))
                model.Add(node.end <= other.start).OnlyEnforceIf(arc)
                if other.operation:
                    expected = _setup_duration(problem, other.operation, node.setup_key)
                else:
                    expected = _reservation_setup(problem, other.reservation, node.setup_key)
                if expected is None:
                    model.Add(arc == 0)
                else:
                    model.Add(other.setup_var == expected).OnlyEnforceIf(arc)
        model.AddCircuit(arcs)
        hinted_nodes = []
        complete_hints = True
        for index, node in enumerate(nodes, start=1):
            if node.operation is None:
                reservation = node.reservation
                if reservation is None:
                    complete_hints = False
                    break
                hinted_nodes.append((index, node, True, reservation.start, reservation.end))
                continue
            references = operation_references(node.operation)
            if _is_fixed(node.operation):
                fixed = _fixed_segments(node.operation)
                hinted_nodes.append((index, node, True, min(segment.start for segment in fixed), max(segment.end for segment in fixed)))
                continue
            if node.operation.hint_placed is False:
                hinted_nodes.append((index, node, False, 0, 0))
                continue
            if not references or len({segment.slot_id for segment in references}) != 1:
                complete_hints = False
                break
            present = references[0].slot_id == slot.id
            hinted_nodes.append((
                index,
                node,
                present,
                min(segment.start for segment in references),
                max(segment.end for segment in references),
            ))
        if complete_hints:
            present_nodes = sorted(
                (item for item in hinted_nodes if item[2]),
                key=lambda item: (item[3], item[4], item[1].key),
            )
            present_indices = [item[0] for item in present_nodes]
            successors = dict(zip(present_indices, present_indices[1:]))
            model.AddHint(empty, int(not present_indices))
            for index, node, present, _, _ in hinted_nodes:
                model.AddHint(first_arcs_by_slot[slot.id][index], int(present_indices[:1] == [index]))
                model.AddHint(last_arcs_by_slot[slot.id][index], int(present_indices[-1:] == [index]))
                for other_index in range(1, len(nodes) + 1):
                    if index == other_index:
                        continue
                    model.AddHint(arc_vars_by_slot[slot.id][index, other_index], int(successors.get(index) == other_index))

    order_operations: dict[str, list[IndustrialOperation]] = {}
    for operation in problem.operations:
        order_operations.setdefault(operation.order_id, []).append(operation)
    order_info = {}
    for order_id, operations in order_operations.items():
        first = operations[0]
        for other in operations[1:]:
            if other.due != first.due or other.weight != first.weight or other.priority_class != first.priority_class:
                raise ValueError(f"critères incohérents entre opérations de l'OF {order_id}")
        order_info[order_id] = {
            "due": first.due,
            "weight": first.weight,
            "class": first.priority_class,
            "class_rank": first.priority_class_rank,
        }
    raw_order_map = {order["id"]: order for order in problem.orders}
    for order_id, raw in raw_order_map.items():
        if order_id in order_info and (
            raw["weight"] != order_info[order_id]["weight"]
            or raw["priorityClass"] != order_info[order_id]["class"]
        ):
            raise ValueError(f"explications incohérentes avec les opérations de {order_id}")

    incomplete = {}
    order_ends = {}
    order_lates = {}
    for order_id, operations in order_operations.items():
        variable = model.NewBoolVar(f"incomplete_{order_id}")
        incomplete[order_id] = variable
        order_end = model.NewIntVar(0, problem.horizon, f"order_end_{order_id}")
        order_ends[order_id] = order_end
        model.AddMaxEquality(variable, [1 - placed[operation.id] for operation in operations])
        model.AddMaxEquality(order_end, [effective_ends[operation.id] for operation in operations] + [problem.horizon * (1 - placed[operation.id]) for operation in operations])
        due = order_info[order_id]["due"]
        if due is not None:
            late = model.NewIntVar(0, max(0, problem.horizon - due), f"late_{order_id}")
            model.AddMaxEquality(late, [order_end - due, 0])
            order_lates[order_id] = late

    limited_model = {}
    for operation in problem.operations:
        if not operation.reference_segments or _is_fixed(operation):
            continue
        references = operation.reference_segments
        reference_start = min(segment.start for segment in references)
        reference_end = max(segment.end for segment in references)
        reference_slot = sorted(segment.slot_id for segment in references)[0]
        on_reference = presences[operation.id].get(reference_slot)
        if on_reference is None:
            on_reference = _constant_bool(model, False, f"no_reference_{operation.id}")
        slot_changed = model.NewBoolVar(f"slot_changed_{operation.id}")
        model.Add(slot_changed == 1 - on_reference)
        same_start = model.NewBoolVar(f"same_start_{operation.id}")
        model.Add(starts[operation.id] == reference_start).OnlyEnforceIf(same_start)
        model.Add(starts[operation.id] != reference_start).OnlyEnforceIf(same_start.Not())
        same_end = model.NewBoolVar(f"same_end_{operation.id}")
        model.Add(ends[operation.id] == reference_end).OnlyEnforceIf(same_end)
        model.Add(ends[operation.id] != reference_end).OnlyEnforceIf(same_end.Not())
        changed = model.NewBoolVar(f"changed_{operation.id}")
        model.Add(changed == 1).OnlyEnforceIf(placed[operation.id].Not())
        model.Add(changed == 1).OnlyEnforceIf(slot_changed)
        model.Add(changed == 1).OnlyEnforceIf(same_start.Not())
        model.Add(changed == 1).OnlyEnforceIf(same_end.Not())
        model.AddBoolAnd([placed[operation.id], on_reference, same_start, same_end]).OnlyEnforceIf(changed.Not())
        maximum_shift = max(
            1,
            abs(problem.horizon - reference_start),
            abs(reference_start),
            abs(problem.horizon - reference_end),
            abs(reference_end),
        )
        signed_shift = model.NewIntVar(-maximum_shift, maximum_shift, f"signed_shift_{operation.id}")
        model.Add(signed_shift == starts[operation.id] - reference_start).OnlyEnforceIf(placed[operation.id])
        model.Add(signed_shift == maximum_shift).OnlyEnforceIf(placed[operation.id].Not())
        shift = model.NewIntVar(0, maximum_shift, f"shift_{operation.id}")
        model.AddAbsEquality(shift, signed_shift)
        before_limited = model.NewBoolVar(f"before_limited_{operation.id}")
        after_frozen = model.NewBoolVar(f"after_frozen_{operation.id}")
        new_limited = model.NewBoolVar(f"new_limited_{operation.id}")
        if operation.zones:
            frozen, limited = operation.zones
            model.Add(starts[operation.id] < limited).OnlyEnforceIf(before_limited)
            model.Add(starts[operation.id] >= limited).OnlyEnforceIf(before_limited.Not())
            model.Add(ends[operation.id] > frozen).OnlyEnforceIf(after_frozen)
            model.Add(ends[operation.id] <= frozen).OnlyEnforceIf(after_frozen.Not())
        else:
            model.Add(before_limited == 0)
            model.Add(after_frozen == 0)
        model.AddBoolAnd([placed[operation.id], before_limited, after_frozen]).OnlyEnforceIf(new_limited)
        model.AddBoolOr([placed[operation.id].Not(), before_limited.Not(), after_frozen.Not()]).OnlyEnforceIf(new_limited.Not())
        old_limited = _constant_bool(
            model,
            _zone_deplacement(operation, []) == "limitee",
            f"old_limited_{operation.id}",
        )
        exposed = model.NewBoolVar(f"limited_exposed_{operation.id}")
        model.AddBoolOr([old_limited, new_limited]).OnlyEnforceIf(exposed)
        model.AddBoolAnd([old_limited.Not(), new_limited.Not()]).OnlyEnforceIf(exposed.Not())
        operation_penalty = model.NewBoolVar(f"operation_penalty_{operation.id}")
        model.AddBoolAnd([exposed, changed]).OnlyEnforceIf(operation_penalty)
        model.AddBoolOr([exposed.Not(), changed.Not()]).OnlyEnforceIf(operation_penalty.Not())
        slot_penalty = model.NewIntVar(0, 10, f"slot_penalty_{operation.id}")
        model.Add(slot_penalty == 10 * slot_changed).OnlyEnforceIf(exposed)
        model.Add(slot_penalty == 0).OnlyEnforceIf(exposed.Not())
        shift_penalty = model.NewIntVar(0, maximum_shift, f"shift_penalty_{operation.id}")
        model.Add(shift_penalty == shift).OnlyEnforceIf(exposed)
        model.Add(shift_penalty == 0).OnlyEnforceIf(exposed.Not())
        limited_model[operation.id] = operation_penalty + slot_penalty + shift_penalty

    setup_total = sum(setup_vars[operation.id] for operation in problem.operations)
    makespan = model.NewIntVar(0, problem.horizon, "makespan")
    model.AddMaxEquality(makespan, [effective_ends[operation.id] for operation in problem.operations])
    for order_id, operations in order_operations.items():
        reference_segments = [operation_references(operation) for operation in operations]
        complete_reference = all(references for references in reference_segments)
        reference_end = max(
            (segment.end for references in reference_segments for segment in references),
            default=0,
        ) if complete_reference else problem.horizon
        model.AddHint(incomplete[order_id], int(not complete_reference))
        model.AddHint(order_ends[order_id], reference_end)
        due = order_info[order_id]["due"]
        if order_id in order_lates and due is not None:
            model.AddHint(order_lates[order_id], max(0, reference_end - due))
    model.AddHint(makespan, max(
        (segment.end for operation in problem.operations for segment in operation_references(operation)),
        default=0,
    ))

    passes = []
    for level_index, level in enumerate(_objective_passes(problem), start=1):
        name = level["name"]
        weight = level["weight"]
        if name == "incompleteOrders":
            classes = sorted(
                {operation.priority_class for operation in problem.operations},
                key=lambda code: (
                    min(order_info[order_id]["class_rank"] for order_id, info in order_info.items() if info["class"] == code),
                    code,
                ),
            )
            for class_code in classes:
                order_ids = sorted(order_id for order_id, info in order_info.items() if info["class"] == class_code)
                expression = weight * sum(incomplete[order_id] for order_id in order_ids)
                passes.append({
                    "name": name,
                    "weight": weight,
                    "level": level_index,
                    "class": class_code,
                    "expression": expression,
                    "referenceKey": f"{name}:{class_code}",
                })
        elif name == "weightedTardiness":
            expression = weight * sum(
                order_info[order_id]["weight"] * late
                for order_id, late in order_lates.items()
            )
            passes.append({"name": name, "weight": weight, "level": level_index, "expression": expression, "referenceKey": name})
        elif name == "limitedMoves":
            expression = weight * sum(limited_model.values())
            passes.append({"name": name, "weight": weight, "level": level_index, "expression": expression, "referenceKey": name})
        elif name == "setupCost":
            passes.append({"name": name, "weight": weight, "level": level_index, "expression": weight * setup_total, "referenceKey": name})
        elif name == "makespan":
            passes.append({"name": name, "weight": weight, "level": level_index, "expression": weight * makespan, "referenceKey": name})

    for operation in problem.operations:
        if operation.hint_placed is False:
            model.AddHint(placed[operation.id], 0)
            continue
        references = operation_references(operation)
        if not references or _is_fixed(operation):
            continue
        reference_start = min(segment.start for segment in references)
        reference_end = max(segment.end for segment in references)
        reference_slot = sorted(segment.slot_id for segment in references)[0]
        reference_setup = sum(segment.phases.setup if segment.phases else 0 for segment in references)
        model.AddHint(placed[operation.id], 1)
        model.AddHint(starts[operation.id], reference_start)
        model.AddHint(ends[operation.id], reference_end)
        model.AddHint(setup_vars[operation.id], reference_setup)
        for slot_id, presence in presences[operation.id].items():
            model.AddHint(presence, int(slot_id == reference_slot))

    deadline = started_wall + time_limit_sec
    deterministic_budget = problem.parameters.get("deterministicTimeBudget")
    if deterministic_budget is not None and (isinstance(deterministic_budget, bool) or not isinstance(deterministic_budget, (int, float)) or deterministic_budget <= 0):
        raise ValueError("deterministicTimeBudget positif requis")
    hints_enabled = problem.parameters.get("hintsEnabled", True)
    if not isinstance(hints_enabled, bool):
        raise ValueError("hintsEnabled booléen requis")
    if not hints_enabled:
        model.clear_hints()
    pass_deterministic_budget = deterministic_budget / len(passes) if deterministic_budget is not None else None
    repair_deadline = time.perf_counter() + max(0, (deadline - time.perf_counter()) / 2)
    repair_deterministic = _complete_solution_hint(
        model,
        repair_deadline,
        pass_deterministic_budget / 2 if pass_deterministic_budget is not None else None,
        threads,
        seed,
    )
    names = {
        cp_model.OPTIMAL: "OPTIMAL",
        cp_model.FEASIBLE: "FEASIBLE",
        cp_model.INFEASIBLE: "INFEASIBLE",
        cp_model.MODEL_INVALID: "INFEASIBLE",
        cp_model.UNKNOWN: "UNKNOWN",
    }
    solver = cp_model.CpSolver()
    best_solver = None
    best_status = "UNKNOWN"
    best_pass_index = -1
    status_name = "UNKNOWN"
    objective_results = []
    level_reached = 0
    for pass_index, objective_pass in enumerate(passes):
        remaining = deadline - time.perf_counter()
        if remaining <= 0:
            break
        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = remaining
        solver.parameters.num_search_workers = threads
        solver.parameters.random_seed = seed
        if pass_deterministic_budget is not None:
            pass_budget = pass_deterministic_budget
            if pass_index == 0:
                pass_budget = max(pass_deterministic_budget / 2, pass_deterministic_budget - repair_deterministic)
            solver.parameters.max_deterministic_time = pass_budget
        model.Minimize(objective_pass["expression"])
        status = solver.Solve(model)
        status_name = names.get(status, "UNKNOWN")
        has_solution = status in (cp_model.OPTIMAL, cp_model.FEASIBLE)
        value = int(round(solver.ObjectiveValue())) if has_solution else None
        bound_value = solver.BestObjectiveBound() if has_solution else None
        gap_value = abs(solver.ObjectiveValue() - bound_value) / max(1.0, abs(solver.ObjectiveValue())) if has_solution else None
        result = {
            "name": objective_pass["name"],
            "weight": objective_pass["weight"],
            "value": value,
            "status": status_name,
            "level": objective_pass["level"],
            "pass": pass_index + 1,
        }
        if objective_pass.get("class") is not None:
            result["class"] = objective_pass["class"]
        reference_key = objective_pass["referenceKey"]
        if reference_key in problem.reference_objective:
            result["referenceValue"] = problem.reference_objective[reference_key]
        elif objective_pass["name"] in problem.reference_objective:
            result["referenceValue"] = problem.reference_objective[objective_pass["name"]]
        if bound_value is not None:
            result["bound"] = bound_value
        if gap_value is not None:
            result["optimalityGap"] = gap_value
        objective_results.append(result)
        if has_solution:
            best_solver = solver
            best_status = status_name
            best_pass_index = pass_index
            level_reached = pass_index + 1
        if status == cp_model.OPTIMAL:
            model.Add(objective_pass["expression"] == value)
            model.clear_hints()
            for variable_index in range(len(model.Proto().variables)):
                variable = model.get_int_var_from_proto_index(variable_index)
                model.add_hint(variable, solver.Value(variable))
            continue
        break

    has_solution = best_solver is not None
    if has_solution:
        solver = best_solver
        status_name = "OPTIMAL" if best_status == "OPTIMAL" and best_pass_index == len(passes) - 1 and len(objective_results) == len(passes) else "FEASIBLE"
    solve_time = time.perf_counter() - started_wall
    states = {}
    segments = []

    if has_solution:
        for operation in problem.operations:
            is_placed = bool(solver.Value(placed[operation.id]))
            setup_value = solver.Value(setup_vars[operation.id]) if is_placed else 0
            if not is_placed:
                states[operation.id] = IndustrialOperationState(
                    operation_id=operation.id,
                    order_id=operation.order_id,
                    placed=False,
                    setup_seconds=0,
                    duration_seconds=operation.duration_seconds,
                    phases=operation.phases,
                )
                continue
            fixed_segments = _fixed_segments(operation)
            if _is_fixed(operation):
                slot_id = fixed_segments[0].slot_id
                first = min(segment.start for segment in fixed_segments)
                last = max(segment.end for segment in fixed_segments)
                for segment in fixed_segments:
                    segments.append(IndustrialSegment(
                        index=0,
                        operation_id=operation.id,
                        order_id=operation.order_id,
                        slot_id=segment.slot_id,
                        resource_id=segment.resource_id,
                        start=segment.start,
                        end=segment.end,
                        phases=segment.phases,
                        fixed=True,
                    ))
                actual_phases = PhaseSeconds(setup_value, operation.phases.startup, operation.phases.run, operation.phases.unallocated)
                states[operation.id] = IndustrialOperationState(
                    operation_id=operation.id,
                    order_id=operation.order_id,
                    placed=True,
                    slot_id=slot_id,
                    first_start=first,
                    real_end=last,
                    setup_seconds=setup_value,
                    duration_seconds=setup_value + operation.production_seconds,
                    phases=actual_phases,
                )
                continue
            slot_id = next(slot for slot, presence in presences[operation.id].items() if solver.Value(presence))
            work = sorted(
                (solver.Value(item.start), solver.Value(item.end))
                for item in work_intervals[operation.id]
                if solver.Value(item.presence)
            )
            if not work:
                raise ValueError(f"solution sans segment de travail pour {operation.id}")
            resource_id = slots[slot_id].resource_id
            segments.extend(_phase_segments(operation, slot_id, resource_id, work, setup_value))
            actual_phases = PhaseSeconds(setup_value, operation.phases.startup, operation.phases.run, operation.phases.unallocated)
            states[operation.id] = IndustrialOperationState(
                operation_id=operation.id,
                order_id=operation.order_id,
                placed=True,
                slot_id=slot_id,
                first_start=work[0][0],
                real_end=work[-1][1],
                setup_seconds=setup_value,
                duration_seconds=setup_value + operation.production_seconds,
                phases=actual_phases,
            )
    else:
        for operation in problem.operations:
            states[operation.id] = IndustrialOperationState(
                operation_id=operation.id,
                order_id=operation.order_id,
                placed=False,
                setup_seconds=0,
                duration_seconds=operation.duration_seconds,
                phases=operation.phases,
            )

    reservation_segments = [
        IndustrialSegment(
            index=0,
            operation_id=reservation.operation_id,
            order_id=reservation.order_id,
            slot_id=reservation.slot_id,
            resource_id=reservation.resource_id,
            start=reservation.start,
            end=reservation.end,
            phases=reservation.phases,
            fixed=True,
        )
        for reservation in problem.reservations
    ]
    unplaced = [
        {"operationId": operation.id, "reasons": _unplaced_reasons(problem, operation, states, status_name)}
        for operation in problem.operations
        if not states[operation.id].placed
    ]
    incomplete_count = sum(
        1 for operations in order_operations.values()
        if any(not states[operation.id].placed for operation in operations)
    )
    weighted_tardiness = 0
    max_tardiness = 0
    late_urgent_orders = 0
    for order_id, operations in order_operations.items():
        complete_order = all(states[operation.id].placed for operation in operations)
        real_end = max(states[operation.id].real_end for operation in operations) if complete_order else problem.horizon
        due = order_info[order_id]["due"]
        if due is None:
            continue
        tardiness = max(0, real_end - due)
        weighted_tardiness += order_info[order_id]["weight"] * tardiness
        max_tardiness = max(max_tardiness, tardiness)
        raw = raw_order_map.get(order_id)
        if raw and raw["urgency"].get("active") is True and tardiness > 0:
            late_urgent_orders += 1
    setup_seconds = sum(state.setup_seconds for state in states.values() if state.placed)
    makespan_value = max((state.real_end for state in states.values() if state.placed and state.real_end is not None), default=0)
    complete = not unplaced and not problem.unsupported_constraints and has_solution
    if not has_solution:
        solution_kind = "INFEASIBLE" if status_name == "INFEASIBLE" else "UNKNOWN"
    else:
        solution_kind = "COMPLETE" if complete else "PARTIAL"
    engageable = bool(complete and problem.engagement_allowed and status_name in ("OPTIMAL", "FEASIBLE"))
    bound = solver.BestObjectiveBound() if has_solution else None
    objective_value = solver.ObjectiveValue() if has_solution else None
    gap = abs(objective_value - bound) / max(1.0, abs(objective_value)) if has_solution else None
    indexed_segments = _indexed(segments)
    indexed_reservations = _indexed(reservation_segments)
    workforce = project_workforce(problem, indexed_segments, indexed_reservations)
    stability = _stability_explanations(problem, states)
    order_explanations = _order_explanations(problem, states, unplaced, order_info, status_name)
    limited_moves = sum(1 for item in stability if item["changed"] and item["zone"] == "limitee")
    absolute_shift = sum(item["shiftSeconds"] for item in stability if item["changed"])
    return IndustrialSolution(
        case_id=problem.case_id,
        solver="ortools-cpsat",
        solver_version=ortools.__version__,
        status=status_name,
        solution_kind=solution_kind,
        complete=complete,
        engageable=engageable,
        segments=indexed_segments,
        reservations=indexed_reservations,
        operation_states=tuple(states[operation.id] for operation in problem.operations),
        unplaced=tuple(unplaced),
        incomplete_orders=incomplete_count,
        weighted_tardiness=weighted_tardiness,
        setup_seconds=setup_seconds,
        makespan=makespan_value,
        parameters={
            "seed": seed,
            "threads": threads,
            "timeLimitSec": time_limit_sec,
            "allowPartial": problem.allow_partial,
            "model": "mespa-industrial-v1",
            "objective": [objective_pass["name"] for objective_pass in passes],
            "profile": problem.profile,
            **({"deterministicTimeBudget": deterministic_budget} if deterministic_budget is not None else {}),
        },
        unsupported_constraints=problem.unsupported_constraints,
        workforce=workforce,
        wall_time_sec=time.perf_counter() - started_wall,
        solve_time_sec=solve_time,
        bound=bound,
        optimality_gap=gap,
        objective=tuple(objective_results),
        level_reached=level_reached,
        order_explanations=tuple(order_explanations),
        stability=tuple(stability),
        max_tardiness=max_tardiness,
        late_urgent_orders=late_urgent_orders,
        limited_moves=limited_moves,
        absolute_shift_seconds=absolute_shift,
    )


def _stability_explanations(problem: IndustrialProblem, states: dict[str, IndustrialOperationState]) -> list[dict]:
    result = []
    for operation in problem.operations:
        references = operation.reference_segments
        if not references:
            continue
        state = states[operation.id]
        reference_start = min(segment.start for segment in references)
        reference_end = max(segment.end for segment in references)
        reference_slot = sorted(segment.slot_id for segment in references)[0]
        placed = state.placed
        proposed = [(state.first_start, state.real_end)] if placed else []
        zone = _zone_deplacement(operation, proposed)
        changed = not placed or state.slot_id != reference_slot or state.first_start != reference_start or state.real_end != reference_end
        slot_changed = not placed or state.slot_id != reference_slot
        maximum_shift = max(
            1,
            abs(problem.horizon - reference_start),
            abs(reference_start),
            abs(problem.horizon - reference_end),
            abs(reference_end),
        )
        shift = abs(state.first_start - reference_start) if placed else maximum_shift
        limited = zone == "limitee"
        operation_penalty = int(changed and limited)
        slot_penalty = 10 * int(slot_changed and limited)
        shift_penalty = shift if limited else 0
        item = {
            "operationId": operation.id,
            "orderId": operation.order_id,
            "zone": zone,
            "changed": changed,
            "slotChanged": slot_changed,
            "shiftSeconds": shift,
            "operationPenalty": operation_penalty,
            "slotPenalty": slot_penalty,
            "shiftPenalty": shift_penalty,
            "totalPenalty": operation_penalty + slot_penalty + shift_penalty,
            "referenceSlotId": reference_slot,
            "referenceStart": reference_start,
            "referenceEnd": reference_end,
        }
        if placed:
            item.update({
                "proposedSlotId": state.slot_id,
                "proposedStart": state.first_start,
                "proposedEnd": state.real_end,
            })
        result.append(item)
    return result


def _order_explanations(
    problem: IndustrialProblem,
    states: dict[str, IndustrialOperationState],
    unplaced: list[dict],
    order_info: dict,
    status_name: str,
) -> list[dict]:
    if not problem.orders:
        return []
    order_operations: dict[str, list[IndustrialOperation]] = {}
    for operation in problem.operations:
        order_operations.setdefault(operation.order_id, []).append(operation)
    optimized = sorted(
        order_operations,
        key=lambda order_id: (
            any(not states[operation.id].placed for operation in order_operations[order_id]),
            min((states[operation.id].first_start for operation in order_operations[order_id] if states[operation.id].placed), default=problem.horizon),
            order_id,
        ),
    )
    ranks = {order_id: index + 1 for index, order_id in enumerate(optimized)}
    reasons = {entry["operationId"]: entry["reasons"] for entry in unplaced}
    result = []
    for raw in problem.orders:
        order_id = raw["id"]
        operations = order_operations.get(order_id, [])
        complete = bool(operations) and all(states[operation.id].placed for operation in operations)
        placed_states = [states[operation.id] for operation in operations if states[operation.id].placed]
        first_start = min((state.first_start for state in placed_states), default=None)
        real_end = max((state.real_end for state in placed_states), default=None) if complete else None
        effective_end = real_end if complete else problem.horizon
        due = order_info.get(order_id, {}).get("due")
        tardiness = max(0, effective_end - due) if due is not None else 0
        item = dict(raw)
        item.update({
            "optimizedRank": ranks.get(order_id),
            "placed": complete,
            "tardinessSeconds": tardiness,
        })
        if first_start is not None:
            item["firstStart"] = first_start
        if real_end is not None:
            item["realEnd"] = real_end
        if real_end is not None and raw.get("referenceEnd") is not None:
            item["referenceGapSeconds"] = real_end - raw["referenceEnd"]
        order_reasons = [reason for operation in operations for reason in reasons.get(operation.id, [])]
        if order_reasons:
            item["activeConstraint"] = order_reasons[0]
            item["causeType"] = "verified"
        elif item.get("referenceGapSeconds") not in (None, 0):
            item["activeConstraint"] = {
                "code": "OBJECTIVE_TRADEOFF",
                "detail": f"écart de {item['referenceGapSeconds']} s à la référence après arbitrage lexicographique",
                "params": {"orderId": order_id, "levelReached": status_name},
            }
            item["causeType"] = "verified" if status_name == "OPTIMAL" else "hypothesis"
        result.append(item)
    return result
