"""Tests du prototype de solveur MES-002 (cas de recette OPT-01 et HUM-01)."""

from __future__ import annotations

import json
import unittest
from dataclasses import replace
from pathlib import Path

from mespa_proto import cpsat, greedy, pulp_cbc
from mespa_proto.industrial_validate import validate_industrial
from mespa_proto.model import IndustrialProblem, Problem
from mespa_proto.validate import validate

ROOT = Path(__file__).resolve().parents[3]
OPT01 = Problem.from_dict(json.loads((ROOT / "examples" / "solver.json").read_text(encoding="utf-8")))
HUM01 = Problem.from_dict(
    json.loads((Path(__file__).resolve().parents[1] / "cases" / "hum-01.json").read_text(encoding="utf-8"))
)


class TestOpt01(unittest.TestCase):
    def test_cpsat_trouve_et_prouve_le_minimum(self):
        sol = cpsat.solve(OPT01, time_limit_sec=30.0, threads=1, seed=0)
        self.assertEqual(sol.status, "OPTIMAL")
        self.assertEqual(sol.weighted_tardiness, 0)
        self.assertEqual([a.job_id for a in sol.assignments], ["B", "A"])
        self.assertEqual(validate(OPT01, sol.assignments), [])

    def test_glouton_reproduit_la_reference_a_5400(self):
        sol = greedy.solve(OPT01)
        self.assertEqual(sol.weighted_tardiness, 5400)
        self.assertEqual([a.job_id for a in sol.assignments], ["A", "B"])
        self.assertEqual(validate(OPT01, sol.assignments), [])

    def test_pulp_trouve_aussi_le_minimum(self):
        sol = pulp_cbc.solve(OPT01, time_limit_sec=30.0, threads=1, seed=0, bucket_sec=60)
        self.assertIn(sol.status, ("OPTIMAL", "FEASIBLE"))
        self.assertEqual(sol.weighted_tardiness, 0)
        self.assertEqual(validate(OPT01, sol.assignments), [])

    def test_reproductibilite_cpsat(self):
        a = cpsat.solve(OPT01, time_limit_sec=30.0, threads=1, seed=0)
        b = cpsat.solve(OPT01, time_limit_sec=30.0, threads=1, seed=0)
        self.assertEqual(a.to_dict()["assignments"], b.to_dict()["assignments"])
        self.assertEqual(a.weighted_tardiness, b.weighted_tardiness)


class TestHum01(unittest.TestCase):
    def test_cpsat_deux_departs_puis_le_troisieme(self):
        sol = cpsat.solve(HUM01, time_limit_sec=30.0, threads=1, seed=0)
        self.assertEqual(sol.status, "OPTIMAL")
        starts = {a.job_id: a.start for a in sol.assignments}
        self.assertEqual(starts, {"T1": 0, "T2": 0, "T3": 3600})
        self.assertEqual(validate(HUM01, sol.assignments), [])

    def test_glouton_meme_plan(self):
        sol = greedy.solve(HUM01)
        starts = {a.job_id: a.start for a in sol.assignments}
        self.assertEqual(starts, {"T1": 0, "T2": 0, "T3": 3600})
        self.assertEqual(validate(HUM01, sol.assignments), [])

    def test_pulp_meme_plan(self):
        sol = pulp_cbc.solve(HUM01, time_limit_sec=60.0, threads=1, seed=0, bucket_sec=60)
        self.assertIn(sol.status, ("OPTIMAL", "FEASIBLE"))
        starts = sorted(a.start for a in sol.assignments)
        self.assertEqual(starts, [0, 0, 3600])
        self.assertEqual(validate(HUM01, sol.assignments), [])


class TestLimites(unittest.TestCase):
    def test_duration_flottante_ou_booleenne_refusee_sans_conversion(self):
        for duration in (1.5, True):
            cas = {
                "caseId": "CHG-02",
                "unit": "second",
                "horizon": 100,
                "machineCount": 1,
                "jobs": [{"id": "X", "duration": duration}],
            }
            with self.subTest(duration=duration), self.assertRaisesRegex(ValueError, "durée entière"):
                Problem.from_dict(cas)

    def test_cas_infaisable_prouve(self):
        cas = {
            "caseId": "INFEASIBLE",
            "unit": "second",
            "horizon": 100,
            "machineCount": 1,
            "jobs": [{"id": "X", "duration": 200, "due": 100, "weight": 1}],
        }
        with self.assertRaises(ValueError):
            Problem.from_dict(cas)  # hors horizon : refus d'entrée

    def test_cpsat_infaisable_dans_l_horizon(self):
        cas = Problem.from_dict(
            {
                "caseId": "INF2",
                "unit": "second",
                "horizon": 3600,
                "machineCount": 1,
                "jobs": [
                    {"id": "X", "duration": 3600, "due": 3600, "weight": 1},
                    {"id": "Y", "duration": 3600, "due": 3600, "weight": 1},
                ],
            }
        )
        sol = cpsat.solve(cas, time_limit_sec=10.0, threads=1, seed=0)
        self.assertEqual(sol.status, "INFEASIBLE")
        self.assertEqual(len(sol.unplaced), 2)

    def test_verificateur_rejete_une_solution_invalide(self):
        from mespa_proto.model import Assignment

        sol = greedy.solve(OPT01)
        mauvaise = tuple(
            Assignment(a.job_id, a.machine, a.start + 100, a.end + 100) for a in sol.assignments
        )
        self.assertNotEqual(validate(OPT01, mauvaise), [])


def slot(identifier, resource, windows, initial=None):
    return {
        "id": identifier,
        "resourceId": resource,
        "initialSetupKey": initial,
        "windows": [{"start": start, "end": end} for start, end in windows],
    }


def fixed(operation, order, slot_id, resource, start, end, setup_key=None, setup_seconds=0):
    return {
        "operationId": operation,
        "orderId": order,
        "slotId": slot_id,
        "resourceId": resource,
        "start": start,
        "end": end,
        "setupKey": setup_key,
        "setupSeconds": setup_seconds,
    }


def operation(identifier, order, duration, slots, *, release=0, interruptible=False, phases=None, predecessors=None, fixed_segments=None, setup_key=None, fixed_required=False, due=None):
    phase = phases or {"setup": 0, "startup": 0, "run": duration, "unallocated": 0}
    return {
        "id": identifier,
        "orderId": order,
        "durationSeconds": duration,
        "release": release,
        "due": due,
        "weight": 1,
        "interruptible": interruptible,
        "eligibleSlotIds": slots,
        "phases": phase,
        "predecessors": predecessors or [],
        "setupKey": setup_key,
        "started": fixed_required,
        "fixedRequired": fixed_required,
        "fixedSegments": fixed_segments or [],
        "workforceNeeds": [],
    }


def industrial(operations, slots, *, reservations=None, rules=None, allow_partial=False, horizon=50000):
    return {
        "format": "mespa-industrial-v1",
        "caseId": "OPT-04",
        "unit": "second",
        "horizon": horizon,
        "slots": slots,
        "operations": operations,
        "reservations": reservations or [],
        "setupRules": rules or [],
        "workforcePools": [],
        "parameters": {"seed": 42, "threads": 1, "timeBudgetSeconds": 10, "objective": {}},
        "allowPartial": allow_partial,
        "engagementAllowed": False,
        "unsupportedConstraints": [],
    }


def precedence(identifier, minimum, maximum=None):
    result = {"operationId": identifier, "minDelaySeconds": minimum}
    if maximum is not None:
        result["maxDelaySeconds"] = maximum
    return result


class TestOpt04(unittest.TestCase):
    def solve(self, case):
        problem = IndustrialProblem.from_dict(case)
        solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        self.assertEqual(validate_industrial(problem, solution), [])
        return solution

    def test_eligibilite_et_fermeture(self):
        case = industrial(
            [operation("A", "OF-A", 3600, ["M2"])],
            [slot("M1", "R1", [(0, 43200)]), slot("M2", "R2", [(32400, 43200)])],
            horizon=43200,
        )
        solution = self.solve(case)
        self.assertEqual(solution.status, "OPTIMAL")
        self.assertEqual(len(solution.segments), 1)
        self.assertEqual((solution.segments[0].slot_id, solution.segments[0].start), ("M2", 32400))

    def test_operation_interruptible_ou_continue(self):
        for interruptible, expected in (
            (True, [(0, 7200), (10800, 14400)]),
            (False, [(10800, 21600)]),
        ):
            with self.subTest(interruptible=interruptible):
                case = industrial(
                    [operation("A", "OF-A", 10800, ["M1"], interruptible=interruptible)],
                    [slot("M1", "R1", [(0, 7200), (10800, 21600)])],
                    horizon=21600,
                )
                solution = self.solve(case)
                self.assertEqual(solution.status, "OPTIMAL")
                self.assertEqual([(segment.start, segment.end) for segment in solution.segments], expected)
                self.assertEqual(sum(segment.end - segment.start for segment in solution.segments), 10800)

    def test_precedences_delais_min_max_et_cycle(self):
        fixed_a = fixed("A", "OF-A", "M1", "R1", 0, 36000)
        fixed_b = fixed("B", "OF-B", "M2", "R2", 0, 37800)
        operations = [
            operation("A", "OF-A", 36000, ["M1"], fixed_segments=[fixed_a], fixed_required=True),
            operation("B", "OF-B", 37800, ["M2"], fixed_segments=[fixed_b], fixed_required=True),
            operation("C", "OF-C", 3600, ["M3"], predecessors=[precedence("A", 3600), precedence("B", 900)]),
        ]
        slots = [slot("M1", "R1", [(0, 50000)]), slot("M2", "R2", [(0, 50000)]), slot("M3", "R3", [(0, 50000)])]
        solution = self.solve(industrial(operations, slots))
        state_c = next(state for state in solution.operation_states if state.operation_id == "C")
        self.assertEqual(state_c.first_start, 39600)

        incompatible = industrial(operations, slots)
        incompatible["operations"][2]["predecessors"][0]["maxDelaySeconds"] = 3600
        incompatible["operations"][2]["predecessors"][1]["minDelaySeconds"] = 7200
        refused = self.solve(incompatible)
        self.assertEqual(refused.status, "INFEASIBLE")
        reasons_c = next(entry["reasons"] for entry in refused.unplaced if entry["operationId"] == "C")
        self.assertIn("PREDECESSOR_NOT_SCHEDULABLE", {reason["code"] for reason in reasons_c})

        cycle = industrial([
            operation("A", "OF-A", 60, ["M1"], predecessors=[precedence("B", 0)]),
            operation("B", "OF-B", 60, ["M1"], predecessors=[precedence("A", 0)]),
        ], [slot("M1", "R1", [(0, 1000)])], horizon=1000)
        with self.assertRaisesRegex(ValueError, "cycle"):
            IndustrialProblem.from_dict(cycle)

    def test_adjacence_permise_et_collision_refusee(self):
        case = industrial(
            [operation("A", "OF-A", 3600, ["M1"]), operation("B", "OF-B", 3600, ["M1"])],
            [slot("M1", "R1", [(0, 7200)])],
            horizon=7200,
        )
        problem = IndustrialProblem.from_dict(case)
        solution = self.solve(case)
        ordered = sorted(solution.segments, key=lambda segment: segment.start)
        self.assertEqual([(segment.start, segment.end) for segment in ordered], [(0, 3600), (3600, 7200)])
        collision = [
            replace(ordered[0], index=0, start=0, end=3600),
            replace(ordered[1], index=1, start=0, end=3600),
        ]
        self.assertNotEqual(validate_industrial(problem, replace(solution, segments=tuple(collision))), [])

    def test_reglage_d_un_voisin_fixe_et_marge(self):
        def case(end_c):
            fixed_p = fixed("P", "OF-P", "M1", "R1", 0, 3600, "A")
            fixed_c = fixed("C", "OF-C", "M1", "R1", 5400, end_c, "C", 900)
            return industrial(
                [
                    operation("P", "OF-P", 3600, ["M1"], fixed_segments=[fixed_p], fixed_required=True, setup_key="A"),
                    operation("C", "OF-C", 3600, ["M1"], phases={"setup": 900, "startup": 0, "run": 2700, "unallocated": 0}, fixed_segments=[fixed_c], fixed_required=True, setup_key="C"),
                    operation("B", "OF-B", 1800, ["M1"], setup_key="B"),
                ],
                [slot("M1", "R1", [(0, 10000)], "A")],
                rules=[
                    {"id": "R1", "sectionId": "S1", "fromSetupKey": "A", "toSetupKey": "C", "setupSeconds": 900},
                    {"id": "R2", "sectionId": "S1", "fromSetupKey": "B", "toSetupKey": "C", "setupSeconds": 1800},
                ],
                horizon=10000,
            )

        refused = self.solve(case(9000))
        self.assertEqual(refused.status, "INFEASIBLE")
        partial_case = case(9000)
        partial_case["allowPartial"] = True
        partial = self.solve(partial_case)
        self.assertEqual(partial.solution_kind, "PARTIAL")
        self.assertEqual({entry["operationId"] for entry in partial.unplaced}, {"B"})

        with_margin = self.solve(case(9900))
        self.assertEqual(with_margin.status, "OPTIMAL")
        self.assertEqual({state.operation_id for state in with_margin.operation_states if state.placed}, {"P", "B", "C"})
        state_c = next(state for state in with_margin.operation_states if state.operation_id == "C")
        self.assertEqual(state_c.setup_seconds, 1800)

    def test_reservation_distingue_base_et_reglage_observe(self):
        reservation = fixed("R", "OF-R", "M1", "R1", 3600, 7200, "A", 0)
        reservation.update({"baseSetupSeconds": 60, "external": False, "workforceNeeds": []})
        case = industrial(
            [operation("B", "OF-B", 3600, ["M1"], setup_key="B")],
            [slot("M1", "R1", [(0, 7200)], "A")],
            reservations=[reservation],
            horizon=7200,
        )
        solution = self.solve(case)
        self.assertEqual(solution.status, "INFEASIBLE")

    def test_ressource_indisponible_et_dependants_visibles(self):
        case = industrial(
            [
                operation("A", "OF-A", 60, ["M1"]),
                operation("B", "OF-A", 60, ["M2"], predecessors=[precedence("A", 0)]),
            ],
            [slot("M1", "R1", []), slot("M2", "R2", [(0, 1000)])],
            allow_partial=True,
            horizon=1000,
        )
        solution = self.solve(case)
        self.assertEqual(solution.status, "OPTIMAL")
        self.assertEqual(solution.solution_kind, "PARTIAL")
        reasons = {entry["operationId"]: {reason["code"] for reason in entry["reasons"]} for entry in solution.unplaced}
        self.assertIn("CALENDAR_CAPACITY", reasons["A"])
        self.assertIn("PREDECESSOR_NOT_SCHEDULABLE", reasons["B"])
        self.assertEqual(solution.segments, ())


if __name__ == "__main__":
    unittest.main()
