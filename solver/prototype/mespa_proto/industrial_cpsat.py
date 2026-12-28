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
    return _setup_for_key(problem, reservation.setup_key, reservation.setup_seconds, previous_key)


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
    if operation.release + operation.duration_seconds > problem.horizon:
        return {
            "code": "OUTSIDE_HORIZON",
            "detail": "la charge ne tient pas dans l'horizon depuis la borne avancée",
            "params": {"orderId": operation.order_id, "release": operation.release, "duration": operation.duration_seconds},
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
        fixed = operation.fixed_required or bool(operation.fixed_segments)
        if fixed:
            if not operation.fixed_segments:
                raise ValueError(f"placement fixe absent pour {operation.id}")
            fixed_slots = {segment.slot_id for segment in operation.fixed_segments}
            if len(fixed_slots) != 1:
                raise ValueError(f"opération fixe multislot interdite pour {operation.id}")
            if sum(segment.end - segment.start for segment in operation.fixed_segments) < operation.duration_seconds:
                raise ValueError(f"segments fixes plus courts que la charge de {operation.id}")

    for operation in problem.operations:
        fixed = not operation.invalid_reason and (operation.fixed_required or bool(operation.fixed_segments))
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
            fixed_slot = operation.fixed_segments[0].slot_id
            first = min(segment.start for segment in operation.fixed_segments)
            last = max(segment.end for segment in operation.fixed_segments)
            start = model.NewIntVar(first, first, f"start_{operation.id}")
            end = model.NewIntVar(last, last, f"end_{operation.id}")
            model.Add(duration <= sum(segment.end - segment.start for segment in operation.fixed_segments))
            presences[operation.id] = {fixed_slot: presence}
            work_intervals[operation.id] = []
            node = Node(operation.id, presence, start, end, operation.setup_key, setup, operation=operation)
            nodes_by_slot[fixed_slot].append(node)
            envelopes_by_slot[fixed_slot].append(model.NewIntervalVar(start, last - first, end, f"envelope_{operation.id}"))
            totals = fixed_phase_totals(operation.fixed_segments, operation.id)
            if totals is not None:
                model.Add(setup == totals.setup)
                for phase in ("startup", "run", "unallocated"):
                    if getattr(totals, phase) != getattr(operation.phases, phase):
                        raise ValueError(f"total de phase {phase} incohérent pour {operation.id}")
                register_fixed_demands(operation.fixed_segments, operation.workforce_needs, operation.id)
        else:
            presence = model.NewBoolVar(f"placed_{operation.id}")
            start = model.NewIntVar(operation.release, problem.horizon, f"start_{operation.id}")
            end = model.NewIntVar(0, problem.horizon, f"end_{operation.id}")
            model.Add(start == operation.release).OnlyEnforceIf(presence.Not())
            model.Add(end == operation.release).OnlyEnforceIf(presence.Not())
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
                for window_index, window in enumerate(work_windows(slot, operation.interruptible)):
                    window_start = max(0, window.start)
                    window_end = min(problem.horizon, window.end)
                    if window_end <= window_start:
                        continue
                    work_presence = model.NewBoolVar(f"work_{operation.id}_{slot_id}_{window_index}")
                    model.Add(work_presence <= on_slot)
                    work_start = model.NewIntVar(window_start, window_end - 1, f"work_start_{operation.id}_{slot_id}_{window_index}")
                    work_end = model.NewIntVar(window_start + 1, window_end, f"work_end_{operation.id}_{slot_id}_{window_index}")
                    if operation.interruptible:
                        interval_size = model.NewIntVar(1, window_end - window_start, f"work_size_{operation.id}_{slot_id}_{window_index}")
                        maximum_size = window_end - window_start
                    else:
                        interval_size = duration
                        maximum_size = maximum_setup + operation.production_seconds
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
            arcs.append((0, index, first_arc))
            initial_setup = _setup_duration(problem, node.operation, slot.initial_setup_key) if node.operation else _reservation_setup(problem, node.reservation, slot.initial_setup_key)
            if initial_setup is None:
                model.Add(first_arc == 0)
            else:
                model.Add(node.setup_var == initial_setup).OnlyEnforceIf(first_arc)
            last_arc = model.NewBoolVar(f"last_arc_{slot.id}_{node.key}_{index}")
            arcs.append((index, 0, last_arc))
            for other_index, other in enumerate(nodes, start=1):
                if index == other_index:
                    continue
                arc = model.NewBoolVar(f"arc_{slot.id}_{index}_{other_index}")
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

    order_ids = sorted({operation.order_id for operation in problem.operations})
    incomplete = {}
    for order_id in order_ids:
        variable = model.NewBoolVar(f"incomplete_{order_id}")
        incomplete[order_id] = variable
        for operation in problem.operations:
            if operation.order_id == order_id:
                model.Add(variable >= 1 - placed[operation.id])

    tardiness_terms = []
    maximum_tardiness = 0
    for operation in problem.operations:
        if operation.due is None:
            continue
        late = model.NewIntVar(0, problem.horizon, f"late_{operation.id}")
        model.Add(late >= effective_ends[operation.id] - operation.due)
        weight = int(operation.weight)
        tardiness_terms.append(weight * late)
        maximum_tardiness += weight * problem.horizon
    setup_total = sum(setup_vars[operation.id] for operation in problem.operations)
    maximum_setup_total = sum(_max_setup(problem, operation) for operation in problem.operations)
    makespan = model.NewIntVar(0, problem.horizon, "makespan")
    for operation in problem.operations:
        model.Add(makespan >= effective_ends[operation.id])
    setup_weight = problem.horizon + 1
    tardiness_weight = maximum_setup_total * setup_weight + problem.horizon + 1
    incomplete_weight = maximum_tardiness * tardiness_weight + maximum_setup_total * setup_weight + problem.horizon + 1
    objective = incomplete_weight * sum(incomplete.values()) + tardiness_weight * sum(tardiness_terms) + setup_weight * setup_total + makespan
    model.Minimize(objective)

    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit_sec
    solver.parameters.num_search_workers = threads
    solver.parameters.random_seed = seed
    status = solver.Solve(model)
    solve_time = time.perf_counter() - started_wall
    names = {
        cp_model.OPTIMAL: "OPTIMAL",
        cp_model.FEASIBLE: "FEASIBLE",
        cp_model.INFEASIBLE: "INFEASIBLE",
        cp_model.MODEL_INVALID: "INFEASIBLE",
        cp_model.UNKNOWN: "UNKNOWN",
    }
    status_name = names.get(status, "UNKNOWN")
    has_solution = status in (cp_model.OPTIMAL, cp_model.FEASIBLE)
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
            fixed = operation.fixed_required or bool(operation.fixed_segments)
            if fixed:
                slot_id = operation.fixed_segments[0].slot_id
                first = min(segment.start for segment in operation.fixed_segments)
                last = max(segment.end for segment in operation.fixed_segments)
                for segment in operation.fixed_segments:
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
    incomplete_count = len({operation.order_id for operation in problem.operations if not states[operation.id].placed})
    weighted_tardiness = sum(
        int(operation.weight) * max(0, states[operation.id].real_end - operation.due)
        for operation in problem.operations
        if operation.due is not None and states[operation.id].placed
    )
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
            "objective": ["incompleteOrders", "weightedTardiness", "setupCost", "makespan"],
        },
        unsupported_constraints=problem.unsupported_constraints,
        workforce=workforce,
        wall_time_sec=time.perf_counter() - started_wall,
        solve_time_sec=solve_time,
        bound=bound,
        optimality_gap=gap,
    )
