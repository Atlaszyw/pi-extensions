import unittest

from helpers import StageCase, run


class TestLintStage6(StageCase, unittest.TestCase):
    STAGE = 6

    @classmethod
    def setUpClass(cls):
        from helpers import build_clean
        cls.base = build_clean(5)

    def test_coverage_row_without_stimulus(self):
        self.ws.ok(self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Status="needs-input"))
        self.assertCode("ERROR", "s6/cov-unmapped")

    def _na_vplan(self, cm):
        from helpers import CLEAN_ROWS, VCOLS, write_vplan
        rows = [dict(r, Coverage_Method=cm if r["Feature_ID"] == "F1" else "") for r in CLEAN_ROWS]
        write_vplan(self.ws.vplan, rows, cols=VCOLS + ["Coverage_Method"])

    def test_vplan_declared_na_coverage_is_not_forced_into_stimulus(self):
        self._na_vplan("N/A")
        self.ws.ok(self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Status="out-of-scope"))
        codes = self.ws.codes(6)
        self.assertNotIn(("ERROR", "s6/cov-unmapped"), codes)
        self.assertIn(("WARN", "s6/cov-declared-na"), codes)

    def test_inactive_row_with_coverage_warns_already_at_stage1(self):
        self.ws.ok(self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Status="out-of-scope"))
        self.assertIn(("WARN", "s1/cov-inactive"), self.ws.codes(1))


class TestStats(StageCase, unittest.TestCase):
    STAGE = 5

    def stats(self):
        p = run("stats", f"--dir={self.ws.stim}")
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout

    def test_counts(self):
        out = self.stats()
        for line in ["| vPlan sim/emulation 行 | 3 |", "| Status=mapped | 2 |", "| Status=nosim | 1 |",
                     "| 响应侧主导占比（RESP+MIXED / 活跃行） | 1/2 |", "| 可控性分布 | C-RAND=1, C-TRIG=1, C-NOSIM=1 |",
                     "| E-PEER |", "| bus | bus_item | 4 | 3 | 2 | 1 | 1 | 1 | 1 | 1 |",
                     "| seqlib L2 | 3 |", "| L2 复用率（被 ≥2 个场景使用） | 0/3 |", "| L3 场景 / profile | 1 / 2 |"]:
            self.assertIn(line, out)

    def test_digest_tracks_content(self):
        before = self.stats().splitlines()[0]
        self.ws.ok(self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Notes="changed"))
        self.assertNotEqual(before, self.stats().splitlines()[0])


if __name__ == "__main__":
    unittest.main()
