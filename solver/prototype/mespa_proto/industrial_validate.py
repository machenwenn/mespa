from __future__ import annotations

from .model import IndustrialOperation, IndustrialProblem, IndustrialSolution
from .workforce import project_workforce


def _covered(start: int, end: int, windows) -> bool:
    remaining = end - start
    for window in windows:
        overlap = min(end, window.end) - max(start, window.start)
        if overlap > 0:
            remaining -= overlap
    return remaining <= 0


def _expected_setup(problem: IndustrialProblem, setup_key: str | None, base: int, previous_key: str | None) -> int | None:
    if setup_key is None:
        return base
    if previous_key is not None:
        for rule in problem.setup_rules:
            if rule.from_setup_key == previous_key and rule.to_setup_key == setup_key:
                return rule.setup_seconds
        return 0 if previous_key == setup_key else base
    possible = {base, 0}
    possible.update(rule.setup_seconds for rule in problem.setup_rules if rule.to_setup_key == setup_key)
    return next(iter(possible)) if len(possible) == 1 else None


def _zone(start: int, end: int, operation: IndustrialOperation) -> str:
    if operation.zones is None:
        return "libre"
    frozen, limited = operation.zones
    if end > 0 and start < frozen:
        return "gelee"
    if end > frozen and start < limited:
        return "limitee"
    return "libre"


def _fixed_segments(operation: IndustrialOperation):
    if operation.fixed_segments:
        return operation.fixed_segments
    if operation.fixed_required and operation.reference_segments:
        return operation.reference_segments
    if any(_zone(segment.start, segment.end, operation) == "gelee" for segment in operation.reference_segments):
        return operation.reference_segments
    return ()


def _is_fixed(operation: IndustrialOperation) -> bool:
    return operation.fixed_required or bool(_fixed_segments(operation))


def _zone_deplacement(operation: IndustrialOperation, proposed: list[tuple[int, int]]) -> str:
    zones = [_zone(segment.start, segment.end, operation) for segment in operation.reference_segments]
    zones.extend(_zone(start, end, operation) for start, end in proposed)
    if "gelee" in zones:
        return "gelee"
    if "limitee" in zones:
        return "limitee"
    return "libre"


def _order_info(problem: IndustrialProblem) -> dict:
    grouped = {}
    for operation in problem.operations:
        grouped.setdefault(operation.order_id, []).append(operation)
    result = {}
    for order_id, operations in grouped.items():
        first = operations[0]
        for other in operations[1:]:
            if other.due != first.due or other.weight != first.weight or other.priority_class != first.priority_class:
                raise ValueError(f"critères incohérents entre opérations de l'OF {order_id}")
        result[order_id] = {
            "operations": operations,
            "due": first.due,
            "weight": first.weight,
            "class": first.priority_class,
        }
    return result


def _expected_stability(problem: IndustrialProblem, solution: IndustrialSolution) -> list[dict]:
    states = {state.operation_id: state for state in solution.operation_states}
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


def validate_industrial(problem: IndustrialProblem, solution: IndustrialSolution) -> list[str]:
    errors: list[str] = []
    operations = {operation.id: operation for operation in problem.operations}
    slots = {slot.id: slot for slot in problem.slots}
    states = {state.operation_id: state for state in solution.operation_states}
    conflict_ids = {operation.id for operation in problem.operations if operation.invalid_reason and operation.invalid_reason.get("code") == "LOCK_CONFLICT"}
    if set(states) != set(operations) or len(states) != len(solution.operation_states):
        errors.append("états d'opérations absents ou dupliqués")
    segments_by_operation = {}
    for collection_name, collection in (("segments", solution.segments), ("reservations", solution.reservations)):
        for position, segment in enumerate(collection):
            if segment.index != position:
                errors.append(f"index de segment invalide dans {collection_name} à {position}")
            if segment.end <= segment.start:
                errors.append(f"segment non positif pour {segment.operation_id}")
            if segment.end > problem.horizon:
                errors.append(f"segment hors horizon pour {segment.operation_id}")
            slot = slots.get(segment.slot_id)
            if slot is None or slot.resource_id != segment.resource_id:
                errors.append(f"ressource invalide pour {segment.operation_id}")
                continue
            if not (collection_name == "reservations" and segment.operation_id in conflict_ids) and not _covered(max(0, segment.start), segment.end, slot.windows):
                errors.append(f"segment hors fenêtre pour {segment.operation_id}")
            if collection_name == "segments":
                operation = operations.get(segment.operation_id)
                if operation is None:
                    errors.append(f"opération inconnue {segment.operation_id}")
                    continue
                if segment.slot_id not in operation.eligible_slot_ids or segment.order_id != operation.order_id:
                    errors.append(f"affectation inéligible pour {segment.operation_id}")
                segments_by_operation.setdefault(segment.operation_id, []).append(segment)
                if segment.phases is None and not _is_fixed(operation):
                    errors.append(f"phases absentes pour {segment.operation_id}")
                elif segment.phases is not None and segment.phases.total != segment.end - segment.start:
                    errors.append(f"phases incohérentes avec le segment de {segment.operation_id}")

    for operation in problem.operations:
        state = states.get(operation.id)
        if state is None:
            continue
        segments = segments_by_operation.get(operation.id, [])
        if not state.placed:
            if segments:
                errors.append(f"segments présents pour une opération non placée {operation.id}")
            continue
        if state.slot_id not in operation.eligible_slot_ids:
            errors.append(f"slot d'état inéligible pour {operation.id}")
        if state.duration_seconds != state.setup_seconds + operation.production_seconds:
            errors.append(f"durée d'état incohérente pour {operation.id}")
        if state.phases.setup != state.setup_seconds or state.phases.startup != operation.phases.startup or state.phases.run != operation.phases.run or state.phases.unallocated != operation.phases.unallocated:
            errors.append(f"phases d'état incohérentes pour {operation.id}")
        fixed_segments = _fixed_segments(operation)
        if _is_fixed(operation):
            expected = sorted((segment.slot_id, segment.start, segment.end, repr(segment.phases)) for segment in fixed_segments)
            observed = sorted((segment.slot_id, segment.start, segment.end, repr(segment.phases)) for segment in segments)
            if observed != expected or any(not segment.fixed for segment in segments):
                errors.append(f"segments fixes modifiés pour {operation.id}")
            if sum(segment.end - segment.start for segment in segments) < state.duration_seconds:
                errors.append(f"marge fixe insuffisante pour {operation.id}")
        else:
            release = max(operation.release, operation.zones[0] if operation.zones else operation.release)
            if state.first_start < release:
                errors.append(f"borne avancée ou gel violé pour {operation.id}: FROZEN_WINDOW")
            if any(segment.fixed for segment in segments):
                errors.append(f"segment fixe inattendu pour {operation.id}")
            if sum(segment.end - segment.start for segment in segments) != state.duration_seconds:
                errors.append(f"somme des segments incohérente pour {operation.id}")
            if not operation.interruptible and len(segments) != 1:
                errors.append(f"opération continue multisegment pour {operation.id}")
            totals = {key: sum(getattr(segment.phases, key) for segment in segments if segment.phases is not None) for key in ("setup", "startup", "run", "unallocated")}
            expected = {"setup": state.setup_seconds, "startup": operation.phases.startup, "run": operation.phases.run, "unallocated": operation.phases.unallocated}
            if totals != expected:
                errors.append(f"somme des phases incohérente pour {operation.id}")
        if segments:
            first = min(segment.start for segment in segments)
            last = max(segment.end for segment in segments)
            if state.first_start != first or state.real_end != last:
                errors.append(f"bornes d'état incohérentes pour {operation.id}")
            if any(segment.slot_id != state.slot_id for segment in segments):
                errors.append(f"opération répartie sur plusieurs slots pour {operation.id}")

    expected_reservations = sorted((segment.operation_id, segment.slot_id, segment.start, segment.end, repr(segment.phases)) for segment in problem.reservations)
    observed_reservations = sorted((segment.operation_id, segment.slot_id, segment.start, segment.end, repr(segment.phases)) for segment in solution.reservations)
    if observed_reservations != expected_reservations:
        errors.append("réservations modifiées ou absentes")

    envelopes = []
    for operation in problem.operations:
        state = states.get(operation.id)
        if state and state.placed:
            envelopes.append((state.slot_id, state.first_start, state.real_end, operation.id, operation.setup_key, operation, None))
    for reservation in problem.reservations:
        envelopes.append((reservation.slot_id, reservation.start, reservation.end, reservation.operation_id, reservation.setup_key, None, reservation))
    by_slot = {}
    for envelope in envelopes:
        by_slot.setdefault(envelope[0], []).append(envelope)
    for slot_id, items in by_slot.items():
        ordered = sorted(items, key=lambda item: (item[1], item[2], item[3]))
        for previous, current in zip(ordered, ordered[1:]):
            if current[1] < previous[2]:
                errors.append(f"chevauchement ou entrelacement sur {slot_id}: {previous[3]} et {current[3]}")
        slot = slots[slot_id]
        for index, current in enumerate(ordered):
            previous_key = ordered[index - 1][4] if index else slot.initial_setup_key
            operation = current[5]
            reservation = current[6]
            if operation:
                expected = _expected_setup(problem, operation.setup_key, operation.phases.setup, previous_key)
                observed = states[operation.id].setup_seconds
            else:
                base_setup = reservation.base_setup_seconds if reservation.base_setup_seconds is not None else reservation.setup_seconds
                expected = _expected_setup(problem, reservation.setup_key, base_setup, previous_key)
                observed = reservation.setup_seconds
            if expected is None or observed != expected:
                errors.append(f"réglage de voisin incorrect pour {current[3]} sur {slot_id}: {observed} != {expected}")

    for operation in problem.operations:
        state = states.get(operation.id)
        if not state or not state.placed:
            continue
        for predecessor in operation.predecessors:
            predecessor_state = states.get(predecessor.operation_id)
            if predecessor_state and predecessor_state.placed:
                predecessor_end = predecessor_state.real_end
            else:
                predecessor_end = predecessor.completed_end_seconds
            if predecessor_end is None:
                errors.append(f"prédécesseur non résolu pour {operation.id}")
                continue
            earliest = predecessor_end + predecessor.min_delay_seconds
            if state.first_start < earliest:
                errors.append(f"délai minimal violé pour {operation.id}")
            if predecessor.max_delay_seconds is not None and state.first_start > predecessor_end + predecessor.max_delay_seconds:
                errors.append(f"délai maximal violé pour {operation.id}")

    unplaced_ids = {entry["operationId"] for entry in solution.unplaced}
    expected_unplaced = {operation.id for operation in problem.operations if not states[operation.id].placed}
    if unplaced_ids != expected_unplaced:
        errors.append("inventaire des opérations non placées incohérent")
    for entry in solution.unplaced:
        if not entry.get("reasons"):
            errors.append(f"motif absent pour {entry['operationId']}")
    for operation in problem.operations:
        if operation.id not in conflict_ids:
            continue
        entry = next((item for item in solution.unplaced if item["operationId"] == operation.id), None)
        if entry is None or not any(reason.get("code") == "LOCK_CONFLICT" for reason in entry["reasons"]):
            errors.append(f"contradiction dure non diagnostiquée pour {operation.id}")
    expected_complete = not expected_unplaced and not problem.unsupported_constraints and solution.status in ("OPTIMAL", "FEASIBLE")
    if solution.complete != expected_complete:
        errors.append("indicateur de complétude incohérent")
    expected_engageable = expected_complete and problem.engagement_allowed and solution.status in ("OPTIMAL", "FEASIBLE")
    if solution.engageable != expected_engageable:
        errors.append("indicateur d engageabilité incohérent")

    order_info = _order_info(problem)
    incomplete = sum(
        1 for info in order_info.values()
        if any(not states[operation.id].placed for operation in info["operations"])
    )
    tardiness = 0
    max_tardiness = 0
    raw_orders = {order["id"]: order for order in problem.orders}
    late_urgent = 0
    for order_id, info in order_info.items():
        complete_order = all(states[operation.id].placed for operation in info["operations"])
        real_end = max(states[operation.id].real_end for operation in info["operations"]) if complete_order else problem.horizon
        due = info["due"]
        if due is None:
            continue
        late = max(0, real_end - due)
        tardiness += info["weight"] * late
        max_tardiness = max(max_tardiness, late)
        raw = raw_orders.get(order_id)
        if raw and raw["urgency"].get("active") is True and late > 0:
            late_urgent += 1
    if solution.incomplete_orders != incomplete or solution.weighted_tardiness != tardiness:
        errors.append("indicateurs de retard ou d'OF incomplet incohérents")
    if solution.max_tardiness != max_tardiness or solution.late_urgent_orders != late_urgent:
        errors.append("indicateurs de retard maximal ou d'urgence incohérents")

    expected_stability = _expected_stability(problem, solution)
    if list(solution.stability) != expected_stability:
        errors.append("pénalités de stabilité incohérentes avec les segments de référence")
    for item in expected_stability:
        if item["zone"] == "gelee" and item["changed"]:
            errors.append(f"déplacement interdit dans le gel pour {item['operationId']}: FROZEN_WINDOW")
    limited_moves = sum(1 for item in expected_stability if item["changed"] and item["zone"] == "limitee")
    absolute_shift = sum(item["shiftSeconds"] for item in expected_stability if item["changed"])
    if solution.limited_moves != limited_moves or solution.absolute_shift_seconds != absolute_shift:
        errors.append("indicateurs de déplacements limités incohérents")

    if solution.status == "OPTIMAL" and (
        not solution.objective
        or solution.level_reached != len(solution.objective)
        or any(level["status"] != "OPTIMAL" or level["value"] is None for level in solution.objective)
    ):
        errors.append("optimalité globale annoncée sur une preuve lexicographique partielle")
    if solution.level_reached > len(solution.objective):
        errors.append("niveau atteint incohérent avec les passes retournées")
    for level in solution.objective:
        name = level["name"]
        weight = level["weight"]
        value = level["value"]
        if level["status"] in ("UNKNOWN", "INFEASIBLE"):
            if value is not None:
                errors.append(f"valeur inventée pour la passe {name} sans solution")
            continue
        if name == "incompleteOrders":
            class_code = level.get("class", "standard")
            expected = weight * sum(
                1
                for order_id, info in order_info.items()
                if info["class"] == class_code and any(not states[operation.id].placed for operation in info["operations"])
            )
        elif name == "weightedTardiness":
            expected = weight * tardiness
        elif name == "limitedMoves":
            expected = weight * sum(item["totalPenalty"] for item in expected_stability)
        elif name == "setupCost":
            expected = weight * solution.setup_seconds
        elif name == "makespan":
            expected = weight * solution.makespan
        else:
            errors.append(f"objectif inconnu dans la preuve : {name}")
            continue
        if value != expected:
            errors.append(f"valeur de l'objectif {name} incohérente : {value} != {expected}")

    expected_workforce = project_workforce(problem, solution.segments, solution.reservations)
    if tuple(solution.workforce) != expected_workforce:
        errors.append("projections du personnel incohérentes avec les entrées originales")
    for group in solution.workforce:
        for interval in group["intervals"]:
            available = interval["available"]
            demand = interval["demand"]
            deficit = interval["deficit"]
            if available is None:
                errors.append(f"effectif inconnu pour {group['poolId']} sur [{interval['start']}, {interval['end']}[")
                if deficit is not None:
                    errors.append(f"déficit inconnu incohérent pour {group['poolId']}")
            else:
                expected_deficit = max(0, demand - available)
                if deficit != expected_deficit:
                    errors.append(f"déficit incohérent pour {group['poolId']}")
                if demand > available:
                    errors.append(f"effectif dépassé pour {group['poolId']} sur [{interval['start']}, {interval['end']}[")
    return errors
