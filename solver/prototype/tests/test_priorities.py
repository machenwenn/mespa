from __future__ import annotations

import unittest

from mespa_proto import cpsat
from mespa_proto.industrial_validate import validate_industrial
from mespa_proto.model import IndustrialProblem


def operation(identifier, weight):
    return {
        "id": identifier,
        "orderId": f"OF-{identifier}",
        "durationSeconds": 3600,
        "release": 0,
        "due": 0,
        "weight": weight,
        "interruptible": False,
        "eligibleSlotIds": ["M1"],
        "phases": {"setup": 0, "startup": 0, "run": 3600, "unallocated": 0},
        "predecessors": [],
        "setupKey": None,
        "started": False,
        "fixedRequired": False,
        "fixedSegments": [],
        "workforceNeeds": [],
    }


def case():
    urgent = operation("A-URGENT", 100)
    urgent["priorityClass"] = "urgency"
    urgent["priorityClassRank"] = 3
    older = operation("B-ANCIEN", 1)
    older["priorityClass"] = "standard"
    older["priorityClassRank"] = 99
    return {
        "format": "mespa-industrial-v1",
        "caseId": "PRI-02-AVANT",
        "unit": "second",
        "horizon": 3600,
        "slots": [{
            "id": "M1",
            "resourceId": "R1",
            "initialSetupKey": None,
            "windows": [{"start": 0, "end": 3600}],
        }],
        "operations": [urgent, older],
        "reservations": [],
        "setupRules": [],
        "workforcePools": [],
        "parameters": {
            "seed": 42,
            "threads": 1,
            "timeBudgetSeconds": 10,
            "objective": {"levels": [
                {"name": "incompleteOrders", "weight": 1},
                {"name": "weightedTardiness", "weight": 1},
                {"name": "limitedMoves", "weight": 1},
                {"name": "setupCost", "weight": 1},
                {"name": "makespan", "weight": 1},
            ]},
        },
        "profile": {"sections": [{"priorities": [
            {"rank": 1, "code": "started", "weight": 0},
            {"rank": 2, "code": "locked", "weight": 0},
            {"rank": 3, "code": "urgency", "weight": 10},
            {"rank": 4, "code": "latenessRisk", "weight": 5},
            {"rank": 5, "code": "dueDate", "weight": 2},
            {"rank": 6, "code": "seniority", "weight": 1},
        ]}]},
        "allowPartial": True,
        "engagementAllowed": False,
        "unsupportedConstraints": [],
    }


class TestPri02(unittest.TestCase):
    def test_urgence_prioritaire_ne_perd_pas_le_seul_creneau(self):
        problem = IndustrialProblem.from_dict(case())
        solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        self.assertEqual(validate_industrial(problem, solution), [])
        states = {state.operation_id: state.placed for state in solution.operation_states}
        self.assertEqual(states, {"A-URGENT": True, "B-ANCIEN": False})

    def test_preuve_expose_les_passes_lexicographiques(self):
        problem = IndustrialProblem.from_dict(case())
        solution = cpsat.solve_industrial(problem, time_limit_sec=10, threads=1, seed=42)
        payload = solution.to_dict()
        self.assertIn("objective", payload)
        self.assertIn("levelReached", payload)
        self.assertEqual([level["value"] for level in payload["objective"][:2]], [0, 1])
        self.assertEqual(
            [level["name"] for level in payload["objective"]],
            ["incompleteOrders", "incompleteOrders", "weightedTardiness", "limitedMoves", "setupCost", "makespan"],
        )


if __name__ == "__main__":
    unittest.main()
