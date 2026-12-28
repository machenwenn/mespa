"""Tests du prototype de solveur MES-002 (cas de recette OPT-01 et HUM-01)."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

from mespa_proto import cpsat, greedy, pulp_cbc
from mespa_proto.model import Problem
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


if __name__ == "__main__":
    unittest.main()
