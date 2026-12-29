from __future__ import annotations

import unittest

from ortools.sat.python import cp_model

from mespa_proto import cpsat
from mespa_proto.industrial_validate import validate_industrial
from mespa_proto.model import IndustrialProblem
from tests.test_workforce import case as workforce_case
from tests.test_workforce import operation as workforce_operation
from tests.test_workforce import slot as workforce_slot


LEVELS = [{"name": name, "weight": 1} for name in ("incompleteOrders", "weightedTardiness", "limitedMoves", "setupCost", "makespan")]


def segment(operation_id, order_id, slot_id, start, end):
    return {
        "operationId": operation_id,
        "orderId": order_id,
        "slotId": slot_id,
        "resourceId": f"R-{slot_id}",
        "start": start,
        "end": end,
        "setupKey": None,
        "setupSeconds": 0,
        "phases": {"setup": 0, "startup": 0, "run": end - start, "unallocated": 0},
    }


def operation(identifier, order_id, slots, *, weight=1, due=None, release=0, references=None, zones=None, fixed=False, started=False):
    duration = sum(item["end"] - item["start"] for item in references) if references else 3600
    return {
        "id": identifier,
        "orderId": order_id,
        "durationSeconds": duration,
        "release": release,
        "due": due,
        "weight": weight,
        "priorityClass": "standard",
        "priorityClassRank": 99,
        "referenceSegments": references or [],
        "zones": zones,
        "interruptible": False,
        "eligibleSlotIds": slots,
        "phases": {"setup": 0, "startup": 0, "run": duration, "unallocated": 0},
        "predecessors": [],
        "setupKey": None,
        "started": started,
        "fixedRequired": fixed,
        "fixedSegments": references if fixed else [],
        "workforceNeeds": [],
    }


def case(operations, *, horizon=400000, slots=None, reservations=None):
    return {
        "format": "mespa-industrial-v1",
        "caseId": "PRI-02-STABILITY",
        "unit": "second",
        "horizon": horizon,
        "slots": slots or [
            {"id": "M1", "resourceId": "R-M1", "initialSetupKey": None, "windows": [{"start": 0, "end": horizon}]},
            {"id": "M2", "resourceId": "R-M2", "initialSetupKey": None, "windows": [{"start": 0, "end": horizon}]},
        ],
        "operations": operations,
        "reservations": reservations or [],
        "setupRules": [],
        "workforcePools": [],
        "parameters": {"seed": 42, "threads": 1, "timeBudgetSeconds": 10, "objective": {"levels": LEVELS}},
        "allowPartial": True,
        "engagementAllowed": False,
        "unsupportedConstraints": [],
    }


class TestPri02Stability(unittest.TestCase):
    def solve(self, data, budget=10):
        problem = IndustrialProblem.from_dict(data)
        solution = cpsat.solve_industrial(problem, time_limit_sec=budget, threads=1, seed=42)
        self.assertEqual(validate_industrial(problem, solution), [])
        return solution

    def test_quatre_boundaries_et_segment_traversant_deux_zones(self):
        zones = {"frozenUntilSeconds": 86400, "limitedUntilSeconds": 259200}
        for start, end, expected_zone, expected_fixed in (
            (86399, 89999, "gelee", True),
            (86400, 90000, "limitee", False),
            (259199, 262799, "limitee", False),
            (259200, 262800, "libre", False),
            (86300, 90000, "gelee", True),
        ):
            with self.subTest(start=start, end=end):
                reference = segment("A", "OF-A", "M1", start, end)
                data = case([operation("A", "OF-A", ["M1"], references=[reference], zones=zones, fixed=expected_fixed)])
                solution = self.solve(data)
                state = solution.operation_states[0]
                self.assertEqual((state.first_start, state.real_end), (start, end))
                self.assertEqual(solution.segments[0].fixed, expected_fixed)
                self.assertEqual(solution.stability[0]["zone"], expected_zone)

    def test_seuils_12_h_48_h(self):
        zones = {"frozenUntilSeconds": 43200, "limitedUntilSeconds": 172800}
        for start, expected_zone, expected_fixed in (
            (43199, "gelee", True),
            (43200, "limitee", False),
            (172799, "limitee", False),
            (172800, "libre", False),
        ):
            with self.subTest(start=start):
                reference = segment("A", "OF-A", "M1", start, start + 3600)
                data = case([operation("A", "OF-A", ["M1"], references=[reference], zones=zones, fixed=expected_fixed)], horizon=300000)
                solution = self.solve(data)
                self.assertEqual(solution.operation_states[0].first_start, start)
                self.assertEqual(solution.stability[0]["zone"], expected_zone)

    def test_nouvelle_affectation_ne_rentre_pas_dans_le_gel(self):
        data = case([operation("A", "OF-A", ["M1"], zones={"frozenUntilSeconds": 86400, "limitedUntilSeconds": 259200})], horizon=100000)
        solution = self.solve(data)
        self.assertEqual(solution.operation_states[0].first_start, 86400)

    def test_urgence_ne_deplace_ni_encours_ni_verrou(self):
        for started in (False, True):
            with self.subTest(started=started):
                reference = segment("PROTEGE", "OF-P", "M1", 0, 3600)
                protected = operation("PROTEGE", "OF-P", ["M1"], references=[reference], zones={"frozenUntilSeconds": 0, "limitedUntilSeconds": 1}, fixed=True, started=started)
                urgent = operation("URGENT", "OF-U", ["M1"], weight=100, due=0, zones={"frozenUntilSeconds": 0, "limitedUntilSeconds": 1})
                solution = self.solve(case([protected, urgent], horizon=7200))
                states = {state.operation_id: state for state in solution.operation_states}
                self.assertEqual((states["PROTEGE"].first_start, states["PROTEGE"].real_end), (0, 3600))
                self.assertEqual(states["URGENT"].first_start, 3600)

    def test_cout_d_un_changement_de_slot_et_du_decalage(self):
        reference = segment("A", "OF-A", "M1", 0, 3600)
        zones = {"frozenUntilSeconds": 0, "limitedUntilSeconds": 7200}
        mobile = operation("A", "OF-A", ["M1", "M2"], references=[reference], zones=zones)
        urgent = operation("B", "OF-B", ["M1"], weight=100, due=0, zones=zones)
        solution = self.solve(case([mobile, urgent], horizon=7200))
        states = {state.operation_id: state for state in solution.operation_states}
        self.assertEqual((states["B"].slot_id, states["B"].first_start), ("M1", 0))
        self.assertEqual((states["A"].slot_id, states["A"].first_start), ("M2", 0))
        stability = next(item for item in solution.stability if item["operationId"] == "A")
        self.assertEqual(stability["slotPenalty"], 10)
        self.assertEqual(stability["shiftPenalty"], 0)
        self.assertEqual(stability["totalPenalty"], 11)

    def test_a_retards_identiques_le_plan_stable_est_prefere(self):
        reference = segment("A", "OF-A", "M1", 3600, 7200)
        zones = {"frozenUntilSeconds": 0, "limitedUntilSeconds": 7200}
        stable = operation("A", "OF-A", ["M1"], due=7200, references=[reference], zones=zones)
        other = operation("B", "OF-B", ["M1"], due=7200, zones=zones)
        solution = self.solve(case([stable, other], horizon=7200))
        states = {state.operation_id: state for state in solution.operation_states}
        self.assertEqual(states["A"].first_start, 3600)
        self.assertEqual(states["B"].first_start, 0)
        self.assertEqual(solution.weighted_tardiness, 0)
        self.assertEqual(solution.stability[0]["totalPenalty"], 0)

    def test_la_passe_suivante_recoit_la_solution_precedente_en_hinte(self):
        data = case(
            [operation("A", "OF-A", ["M1"])],
            horizon=3600,
            slots=[{"id": "M1", "resourceId": "R-M1", "initialSetupKey": None, "windows": [{"start": 0, "end": 3600}]}],
        )
        problem = IndustrialProblem.from_dict(data)
        original_solve = cp_model.CpSolver.Solve
        hints = []

        def observing_solve(solver, model):
            if not model.HasObjective():
                return original_solve(solver, model)
            proto = model.Proto()
            hints.append({
                proto.variables[index].name: value
                for index, value in zip(proto.solution_hint.vars, proto.solution_hint.values)
            })
            return original_solve(solver, model)

        cp_model.CpSolver.Solve = observing_solve
        try:
            solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        finally:
            cp_model.CpSolver.Solve = original_solve

        self.assertEqual(validate_industrial(problem, solution), [])
        self.assertEqual(solution.status, "OPTIMAL")
        self.assertGreaterEqual(len(hints), 2)
        self.assertNotIn("placed_A", hints[0])
        self.assertEqual(hints[1].get("placed_A"), 1)

    def test_une_amorce_vide_ne_reprend_pas_la_reference(self):
        reference = segment("A", "OF-A", "M1", 3600, 7200)
        mobile = operation("A", "OF-A", ["M1"], references=[reference])
        mobile["hintSegments"] = []
        data = case(
            [mobile],
            horizon=10800,
            slots=[{"id": "M1", "resourceId": "R-M1", "initialSetupKey": None, "windows": [{"start": 0, "end": 10800}]}],
        )
        problem = IndustrialProblem.from_dict(data)
        original_solve = cp_model.CpSolver.Solve
        hints = []

        def observing_solve(solver, model):
            if not model.HasObjective():
                return original_solve(solver, model)
            proto = model.Proto()
            hints.append({
                proto.variables[index].name: value
                for index, value in zip(proto.solution_hint.vars, proto.solution_hint.values)
            })
            return original_solve(solver, model)

        cp_model.CpSolver.Solve = observing_solve
        try:
            solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        finally:
            cp_model.CpSolver.Solve = original_solve

        self.assertEqual(validate_industrial(problem, solution), [])
        self.assertNotIn("placed_A", hints[0])
        self.assertEqual(hints[0].get("makespan"), 0)

    def test_une_operation_non_placee_est_hintee_explicitement(self):
        reference = segment("A", "OF-A", "M1", 3600, 7200)
        mobile = operation("A", "OF-A", ["M1"], references=[reference])
        mobile["hintSegments"] = []
        mobile["hintPlaced"] = False
        data = case(
            [mobile],
            horizon=10800,
            slots=[{"id": "M1", "resourceId": "R-M1", "initialSetupKey": None, "windows": [{"start": 0, "end": 10800}]}],
        )
        problem = IndustrialProblem.from_dict(data)
        original_solve = cp_model.CpSolver.Solve
        hints = []

        def observing_solve(solver, model):
            if not model.HasObjective():
                return original_solve(solver, model)
            proto = model.Proto()
            hints.append({
                proto.variables[index].name: value
                for index, value in zip(proto.solution_hint.vars, proto.solution_hint.values)
            })
            return original_solve(solver, model)

        cp_model.CpSolver.Solve = observing_solve
        try:
            solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        finally:
            cp_model.CpSolver.Solve = original_solve

        self.assertEqual(validate_industrial(problem, solution), [])
        self.assertEqual(hints[0].get("placed_A"), 0)
        self.assertEqual(hints[0].get("empty_M1"), 1)
        self.assertEqual(hints[0].get("makespan"), 0)

    def test_la_desactivation_desamorces_supprime_tous_les_hints(self):
        reference = segment("A", "OF-A", "M1", 3600, 7200)
        mobile = operation("A", "OF-A", ["M1"], references=[reference])
        mobile["hintSegments"] = [reference]
        mobile["hintPlaced"] = True
        data = case(
            [mobile],
            horizon=10800,
            slots=[{"id": "M1", "resourceId": "R-M1", "initialSetupKey": None, "windows": [{"start": 0, "end": 10800}]}],
        )
        data["parameters"]["hintsEnabled"] = False
        problem = IndustrialProblem.from_dict(data)
        original_solve = cp_model.CpSolver.Solve
        hints = []

        def observing_solve(solver, model):
            if not model.HasObjective():
                return original_solve(solver, model)
            proto = model.Proto()
            hints.append({
                proto.variables[index].name: value
                for index, value in zip(proto.solution_hint.vars, proto.solution_hint.values)
            })
            return original_solve(solver, model)

        cp_model.CpSolver.Solve = observing_solve
        try:
            solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        finally:
            cp_model.CpSolver.Solve = original_solve

        self.assertEqual(validate_industrial(problem, solution), [])
        self.assertEqual(hints[0], {})

    def test_interruption_avec_solution_ne_prétend_pas_optimalité_globale(self):
        data = workforce_case(
            [workforce_operation(f"T{index}", f"M{index}", 3600, {"P": (0, 0, 2)}) for index in range(1, 8)],
            [workforce_slot(f"M{index}", [(0, 10800)]) for index in range(1, 8)],
            {"P": [(0, 3600, 8), (3600, 7200, 5), (7200, 10800, 2)]},
            horizon=10800,
        )
        data["parameters"]["objective"] = {"levels": LEVELS}
        data["parameters"]["deterministicTimeBudget"] = 0.0001
        solution = self.solve(data, budget=20)
        self.assertEqual(solution.status, "FEASIBLE")
        self.assertEqual(len(solution.segments), 7)
        self.assertEqual(solution.objective[-1]["status"], "FEASIBLE")
        self.assertTrue(all(level["status"] == "OPTIMAL" for level in solution.objective[:-1]))
        self.assertIsNotNone(solution.bound)

    def test_interruption_sans_solution_retourne_unknown_et_aucune_valeur_inventee(self):
        data = case([operation("A", "OF-A", ["M1"])], horizon=3600, slots=[{"id": "M1", "resourceId": "R-M1", "initialSetupKey": None, "windows": [{"start": 0, "end": 3600}]}])
        data["parameters"]["deterministicTimeBudget"] = 0.000001
        solution = self.solve(data)
        self.assertEqual(solution.status, "UNKNOWN")
        self.assertEqual(solution.level_reached, 0)
        self.assertEqual(len(solution.segments), 0)
        self.assertTrue(all(level["value"] is None for level in solution.objective))

    def test_deux_executions_identiques_conservent_le_resultat_metier(self):
        reference = segment("A", "OF-A", "M1", 0, 3600)
        data = case([operation("A", "OF-A", ["M1", "M2"], references=[reference], zones={"frozenUntilSeconds": 0, "limitedUntilSeconds": 7200})], horizon=7200)
        first = self.solve(data)
        second = self.solve(data)
        self.assertEqual(first.to_dict()["segments"], second.to_dict()["segments"])
        self.assertEqual(first.to_dict()["operationStates"], second.to_dict()["operationStates"])
        self.assertEqual(first.to_dict()["objective"], second.to_dict()["objective"])


if __name__ == "__main__":
    unittest.main()
