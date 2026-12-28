from __future__ import annotations

import unittest

from mespa_proto import cpsat
from mespa_proto.industrial_validate import validate_industrial
from mespa_proto.model import IndustrialProblem


def slot(identifier, windows):
    return {
        "id": identifier,
        "resourceId": f"R-{identifier}",
        "initialSetupKey": None,
        "windows": [{"start": start, "end": end} for start, end in windows],
    }


def operation(identifier, slot_id, duration, needs, *, phases=None, interruptible=False, release=0):
    return {
        "id": identifier,
        "orderId": f"OF-{identifier}",
        "durationSeconds": duration,
        "release": release,
        "due": None,
        "weight": 1,
        "interruptible": interruptible,
        "eligibleSlotIds": [slot_id],
        "phases": phases or {"setup": 0, "startup": 0, "run": duration, "unallocated": 0},
        "predecessors": [],
        "setupKey": None,
        "started": False,
        "fixedRequired": False,
        "fixedSegments": [],
        "workforceNeeds": [
            {"poolId": pool_id, "setup": values[0], "startup": values[1], "run": values[2]}
            for pool_id, values in needs.items()
        ],
    }


def case(operations, slots, pools, *, horizon=21600, allow_partial=False, reservations=None):
    return {
        "format": "mespa-industrial-v1",
        "caseId": "HUM-02",
        "unit": "second",
        "horizon": horizon,
        "slots": slots,
        "operations": operations,
        "reservations": reservations or [],
        "setupRules": [],
        "workforcePools": [
            {"poolId": pool_id, "start": start, "end": end, "headcount": headcount}
            for pool_id, windows in pools.items()
            for start, end, headcount in windows
        ],
        "parameters": {"seed": 42, "threads": 1, "timeBudgetSeconds": 10, "objective": {}},
        "allowPartial": allow_partial,
        "engagementAllowed": False,
        "unsupportedConstraints": [],
    }


class TestHum02(unittest.TestCase):
    def solve(self, data):
        problem = IndustrialProblem.from_dict(data)
        solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        self.assertEqual(validate_industrial(problem, solution), [])
        return solution

    def test_trois_taches_deux_personnes(self):
        data = case(
            [operation(f"T{index}", f"M{index}", 3600, {"P": (0, 0, 1)}, release=21600) for index in range(1, 4)],
            [slot(f"M{index}", [(0, 32400)]) for index in range(1, 4)],
            {"P": [(0, 32400, 2)]},
            horizon=32400,
        )
        solution = self.solve(data)
        starts = {state.operation_id: state.first_start for state in solution.operation_states}
        self.assertEqual(sorted(starts.values()), [21600, 21600, 25200])

    def test_capacites_8_5_2_locales_et_pics_expliques(self):
        data = case(
            [operation(f"T{index}", f"M{index}", 3600, {"P": (0, 0, 2)}) for index in range(1, 8)],
            [slot(f"M{index}", [(0, 10800)]) for index in range(1, 8)],
            {"P": [(0, 3600, 8), (3600, 7200, 5), (7200, 10800, 2)]},
            horizon=10800,
        )
        solution = self.solve(data)
        starts = sorted(state.first_start for state in solution.operation_states)
        self.assertEqual(starts, [0, 0, 0, 0, 3600, 3600, 7200])
        group = next(item for item in solution.workforce if item["poolId"] == "P")
        self.assertEqual(group["peak"], 8)
        observed = {(item["start"], item["end"]): (item["demand"], item["available"], item["deficit"]) for item in group["intervals"]}
        self.assertEqual(observed[(0, 3600)], (8, 8, 0))
        self.assertEqual(observed[(3600, 7200)], (4, 5, 0))
        self.assertEqual(observed[(7200, 10800)], (2, 2, 0))

    def test_reglage_autonome_puis_marche_occupée(self):
        for run_need, expected_second_start in ((0, 900), (1, 3600)):
            with self.subTest(run_need=run_need):
                phases = {"setup": 900, "startup": 0, "run": 2700, "unallocated": 0}
                data = case(
                    [operation(name, f"M{index}", 3600, {"P": (1, 0, run_need)}, phases=phases) for index, name in enumerate(("A", "B"), start=1)],
                    [slot("M1", [(0, 7200)]), slot("M2", [(0, 7200)])],
                    {"P": [(0, 7200, 1)]},
                    horizon=7200,
                )
                solution = self.solve(data)
                starts = sorted(state.first_start for state in solution.operation_states)
                self.assertEqual(starts, [0, expected_second_start])

    def test_groupes_zero_et_inversion_des_tableaux(self):
        operations = [
            operation("A", "M1", 3600, {"P1": (0, 0, 1), "P2": (0, 0, 1)}),
            operation("B", "M2", 3600, {"P1": (0, 0, 1)}),
        ]
        slots = [slot("M1", [(0, 7200)]), slot("M2", [(0, 7200)])]
        pools = {"P1": [(0, 7200, 2)], "P2": [(0, 7200, 0)]}
        for reverse in (False, True):
            with self.subTest(reverse=reverse):
                data = case(operations, slots, pools, horizon=7200, allow_partial=True)
                if reverse:
                    data["operations"].reverse()
                    data["slots"].reverse()
                    data["workforcePools"].reverse()
                    for item in data["operations"]:
                        item["workforceNeeds"].reverse()
                solution = self.solve(data)
                states = {state.operation_id: state for state in solution.operation_states}
                self.assertTrue(states["B"].placed)
                self.assertEqual(states["B"].first_start, 0)
                self.assertFalse(states["A"].placed)
                reasons = next(entry["reasons"] for entry in solution.unplaced if entry["operationId"] == "A")
                self.assertIn("WORKFORCE_CAPACITY", {reason["code"] for reason in reasons})
                self.assertIn("P2", {reason.get("params", {}).get("poolId") for reason in reasons})

    def test_inconnu_zero_et_interruption_a_une_borne_de_capacite(self):
        for pools, expected_code in (( {}, "WORKFORCE_UNKNOWN"), ({"P": [(0, 7200, 0)]}, "WORKFORCE_CAPACITY")):
            with self.subTest(expected_code=expected_code):
                data = case([operation("A", "M1", 3600, {"P": (0, 0, 1)})], [slot("M1", [(0, 7200)])], pools, horizon=7200, allow_partial=True)
                solution = self.solve(data)
                reasons = solution.unplaced[0]["reasons"]
                self.assertIn(expected_code, {reason["code"] for reason in reasons})

        waiting = self.solve(case(
            [operation("WAIT", "M1", 3600, {"P": (0, 0, 1)})],
            [slot("M1", [(0, 7200)])],
            {"P": [(3600, 7200, 1)]},
            horizon=7200,
        ))
        self.assertEqual(waiting.operation_states[0].first_start, 3600)
        self.assertEqual(waiting.unplaced, ())

        data = case(
            [operation("A", "M1", 9000, {"P": (0, 0, 3)}, interruptible=True)],
            [slot("M1", [(0, 14400)])],
            {"P": [(0, 3600, 8), (3600, 7200, 5), (7200, 10800, 2), (10800, 14400, 8)]},
            horizon=14400,
        )
        solution = self.solve(data)
        self.assertEqual([(segment.start, segment.end) for segment in solution.segments], [(0, 7200), (10800, 12600)])

        continuous = self.solve(case(
            [operation("CONTINUOUS", "M1", 7200, {"P": (0, 0, 3)}, release=3600)],
            [slot("M1", [(0, 18000)])],
            {"P": [(0, 3600, 8), (3600, 7200, 5), (7200, 10800, 2), (10800, 18000, 8)]},
            horizon=18000,
        ))
        self.assertEqual(continuous.operation_states[0].first_start, 10800)
        self.assertEqual([(segment.start, segment.end) for segment in continuous.segments], [(10800, 18000)])

    def test_reservation_externe_comptee_une_seule_fois(self):
        reservation = {
            "operationId": "EXTERNE",
            "orderId": "OF-EXTERNE",
            "slotId": "M1",
            "resourceId": "R-M1",
            "start": 0,
            "end": 3600,
            "setupKey": None,
            "setupSeconds": 0,
            "phases": {"setup": 0, "startup": 0, "run": 3600, "unallocated": 0},
            "external": True,
            "workforceNeeds": [{"poolId": "P", "setup": 0, "startup": 0, "run": 1}],
        }
        data = case(
            [operation("A", "M2", 3600, {"P": (0, 0, 1)})],
            [slot("M1", [(0, 7200)]), slot("M2", [(0, 7200)])],
            {"P": [(0, 7200, 1)]},
            horizon=7200,
            reservations=[reservation],
        )
        solution = self.solve(data)
        self.assertEqual(solution.operation_states[0].first_start, 3600)
        self.assertEqual(len(solution.reservations), 1)
        intervals = solution.workforce[0]["intervals"]
        self.assertEqual([(item["start"], item["demand"], item["committed"]) for item in intervals], [(0, 1, 1), (3600, 1, 0)])

    def test_besoin_nul_sans_phases_et_repartition_incoherente(self):
        reservation = {
            "operationId": "EXTERNE",
            "orderId": "OF-EXTERNE",
            "slotId": "M1",
            "resourceId": "R-M1",
            "start": 0,
            "end": 3600,
            "setupKey": None,
            "setupSeconds": 0,
            "external": True,
            "workforceNeeds": [{"poolId": "P", "setup": 0, "startup": 0, "run": 0}],
        }
        data = case([], [slot("M1", [(0, 7200)])], {"P": [(0, 7200, 0)]}, horizon=7200, reservations=[reservation])
        IndustrialProblem.from_dict(data)
        reservation["phases"] = {"setup": 0, "startup": 0, "run": 1, "unallocated": 0}
        with self.assertRaisesRegex(ValueError, "répartition de phases"):
            IndustrialProblem.from_dict(data)


if __name__ == "__main__":
    unittest.main()
