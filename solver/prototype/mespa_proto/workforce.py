from __future__ import annotations

from .model import IndustrialOperation, IndustrialProblem, IndustrialSegment, PhaseSeconds

PHASES = ("setup", "startup", "run", "unallocated")


def _demands(problem: IndustrialProblem, segments, reservations) -> dict[str, list[dict]]:
    operations = {operation.id: operation for operation in problem.operations}
    reservation_map = {
        (item.operation_id, item.slot_id, item.start, item.end): item
        for item in problem.reservations
    }
    demands: dict[str, list[dict]] = {}
    for collection_name, collection in (("segments", segments), ("reservations", reservations)):
        for segment in collection:
            if collection_name == "reservations":
                reservation = reservation_map.get((segment.operation_id, segment.slot_id, segment.start, segment.end))
                needs = reservation.workforce_needs if reservation else ()
                committed = True
            else:
                operation = operations.get(segment.operation_id)
                needs = operation.workforce_needs if operation else ()
                committed = bool(operation and (operation.fixed_required or operation.fixed_segments))
            if segment.phases is None:
                continue
            cursor = segment.start
            for phase in PHASES:
                duration = getattr(segment.phases, phase)
                start = cursor
                end = cursor + duration
                cursor = end
                if phase == "unallocated" or duration == 0:
                    continue
                for need in needs:
                    count = getattr(need, phase)
                    if count == 0:
                        continue
                    demands.setdefault(need.pool_id, []).append({
                        "start": start,
                        "end": end,
                        "count": count,
                        "operationId": segment.operation_id,
                        "committed": committed,
                    })
    return demands


def project_workforce(problem: IndustrialProblem, segments, reservations) -> tuple[dict, ...]:
    demands = _demands(problem, segments, reservations)
    pool_ids = {window.pool_id for window in problem.workforce_pools}
    pool_ids.update(need.pool_id for operation in problem.operations for need in operation.workforce_needs)
    pool_ids.update(need.pool_id for reservation in problem.reservations for need in reservation.workforce_needs)
    groups = []
    for pool_id in sorted(pool_ids):
        windows = sorted(
            (window for window in problem.workforce_pools if window.pool_id == pool_id),
            key=lambda window: (window.start, window.end),
        )
        pool_demands = demands.get(pool_id, [])
        points = sorted({
            point
            for point in [
                *(point for demand in pool_demands for point in (demand["start"], demand["end"])),
                *(point for window in windows for point in (window.start, window.end)),
            ]
        })
        intervals = []
        peak = 0
        for start, end in zip(points, points[1:]):
            if end <= start:
                continue
            middle = start + (end - start) / 2
            active = [demand for demand in pool_demands if demand["start"] <= middle < demand["end"]]
            demand = sum(item["count"] for item in active)
            if demand == 0:
                continue
            committed = sum(item["count"] for item in active if item["committed"])
            covering = [window for window in windows if window.start <= middle < window.end]
            available = covering[0].headcount if len(covering) == 1 else None
            deficit = max(0, demand - available) if available is not None else None
            intervals.append({
                "start": start,
                "end": end,
                "demand": demand,
                "committed": committed,
                "available": available,
                "deficit": deficit,
                "binding": available is None or demand >= available,
            })
            peak = max(peak, demand)
        groups.append({"poolId": pool_id, "peak": peak, "intervals": intervals})
    return tuple(groups)


def static_workforce_reasons(problem: IndustrialProblem, operation: IndustrialOperation) -> list[dict]:
    reasons = []
    slots = [slot for slot in problem.slots if slot.id in operation.eligible_slot_ids]
    for need in operation.workforce_needs:
        for phase in ("setup", "startup", "run"):
            count = getattr(need, phase)
            duration = getattr(operation.phases, phase)
            if count <= 0 or duration <= 0:
                continue
            windows = sorted(
                (window for window in problem.workforce_pools if window.pool_id == need.pool_id),
                key=lambda window: (window.start, window.end),
            )
            points = {operation.release, problem.horizon}
            for slot in slots:
                for window in slot.windows:
                    points.add(max(operation.release, window.start))
                    points.add(min(problem.horizon, window.end))
            for window in windows:
                points.add(max(operation.release, window.start))
                points.add(min(problem.horizon, window.end))
            ordered = sorted(point for point in points if operation.release <= point <= problem.horizon)
            feasible = False
            unknown = False
            insufficient = False
            for start, end in zip(ordered, ordered[1:]):
                if end <= start:
                    continue
                middle = start + (end - start) / 2
                machine_open = any(
                    window.start <= middle < window.end
                    for slot in slots
                    for window in slot.windows
                )
                if not machine_open:
                    continue
                covering = [window for window in windows if window.start <= middle < window.end]
                if not covering:
                    unknown = True
                elif covering[0].headcount >= count:
                    feasible = True
                else:
                    insufficient = True
            if feasible:
                continue
            code = "WORKFORCE_UNKNOWN" if unknown or not windows else "WORKFORCE_CAPACITY"
            if not unknown and not insufficient and windows:
                continue
            reasons.append({
                "code": code,
                "detail": f"aucune plage utilisable pour le groupe {need.pool_id} pendant la phase {phase}",
                "params": {"poolId": need.pool_id, "phase": phase, "need": count},
            })
    return reasons
