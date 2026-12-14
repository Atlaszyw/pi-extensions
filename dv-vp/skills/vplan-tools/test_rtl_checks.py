#!/usr/bin/env python3
"""rtl_checks tests (scan-rtl's cdc and uninit-q analyses over rtlq's slang index):
python3 -m unittest -v test_rtl_checks (run in this directory). They need dv-tools' rtlq
and the slang executable (else they are skipped)."""
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from vplanlib import dvtools_path, rtl_checks  # noqa: E402

RTLQ_DIR = dvtools_path.find("fsdb-tool/rtlq.py")  # the directory holding rtlq.py, or None
if RTLQ_DIR:
    sys.path.insert(0, RTLQ_DIR)
    import rtlq  # noqa: E402
else:
    rtlq = None

CDC = os.path.join("testdata", "rtl_checks", "cdc.sv")
FIX = os.path.join("testdata", "rtl_checks", "fix.sv")


@unittest.skipUnless(rtlq is not None and rtlq.S.find_slang(), "rtlq (dv-tools) or slang not installed")
class ChecksCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cache = tempfile.mkdtemp(prefix="rtl_checks_test.")
        cls.old_cache = os.environ.get("FSDBQ_CACHE")
        os.environ["FSDBQ_CACHE"] = cls.cache

    @classmethod
    def tearDownClass(cls):
        if cls.old_cache is None:
            os.environ.pop("FSDBQ_CACHE", None)
        else:
            os.environ["FSDBQ_CACHE"] = cls.old_cache
        shutil.rmtree(cls.cache, True)

    def ix(self, path):
        return rtlq.S.load_sources([path], HERE)


class TestCdc(ChecksCase):
    def test_cdc(self):
        rows = rtl_checks.rows_cdc(rtlq, self.ix(CDC))
        got = [(sig, a, b, sync or "-") for sig, a, b, loc, sync in rows]
        self.assertIn(("top.a_q", "top.clk_a", "top.clk_b", "2-flop"), got)
        self.assertIn(("top.u_s.d", "top.clk_a", "top.clk_b", "2-flop"), got)   # the synchronizer module
        self.assertIn(("top.a_cnt", "top.clk_a", "top.clk_b", "-"), got)
        self.assertIn(("top.a_w", "top.clk_a", "top.clk_b", "-"), got)          # through assign a_w = a_q & en
        sigs = [g[0] for g in got]
        self.assertNotIn("top.u_s.q1", sigs)   # u_s.clk is clk_b through the port: one domain
        self.assertNotIn("top.b_s1", sigs)
        self.assertFalse([g for g in got if g[1] == g[2]])
        loc = [r[3] for r in rows if r[0] == "top.a_cnt"][0]
        self.assertTrue(loc.endswith("cdc.sv:60"), loc)

    def test_gated_clock_crossing(self):
        rows = rtl_checks.rows_cdc(rtlq, self.ix(FIX), "fix")
        self.assertEqual([(sig, a, b) for sig, a, b, loc, sync in rows],
                         [("fix.y", "fix.clk_a", "fix.clk_b")])   # through always_comb's if (a_q)


class TestFsm(ChecksCase):
    def test_fsm(self):
        ix = self.ix(CDC)
        rows = rtl_checks.rows_fsm(rtlq, ix)
        self.assertEqual([r[0] for r in rows], ["top.st_q"])
        self.assertEqual(rows[0][1:5], ("S_IDLE,S_RUN,S_END", "S_IDLE", 4, "yes"))
        tr = rtl_checks.rows_fsm_reg(rtlq, ix, "top.st_q")
        self.assertIn(("S_IDLE", "S_RUN", "go"), [t[:3] for t in tr])
        self.assertEqual(rtl_checks.rows_fsm(rtlq, ix, "top.u_s"), [])


class TestUninit(ChecksCase):
    def test_uninit(self):
        st = dict((reg, status) for reg, clk, rst, status, loc in rtl_checks.rows_uninit(rtlq, self.ix(CDC)))
        self.assertEqual(st.get("top.r_nr"), "not-reset")
        self.assertEqual(st.get("top.d_q"), "no-reset")
        self.assertEqual(st.get("top.go_meta"), "no-reset")
        for reset in ("top.b_s1", "top.a_cnt", "top.st_q", "top.u_s.q1"):
            self.assertNotIn(reset, st)

    def test_instance_filter(self):
        self.assertEqual(rtl_checks.rows_uninit(rtlq, self.ix(CDC), "top.u_s"), [])

    def test_reset_styles(self):
        st = dict((reg, status) for reg, clk, rst, status, loc in rtl_checks.rows_uninit(rtlq, self.ix(FIX), "fix"))
        for reg in ("fix.a1", "fix.a2", "fix.arr", "fix.a3", "fix.a4"):
            self.assertNotIn(reg, st, reg)
        self.assertEqual(st.get("fix.a_q"), "not-reset")


class TestHolds(unittest.TestCase):
    def test_reset_branch_forms(self):
        h = rtl_checks._holds
        cases = [("!rst_n", 0, True), ("!(!rst_n)", 0, False), ("rst_n", 0, False), ("rst", 1, True),
                 ("rst_n == 1'b0", 0, True), ("rst_n != 0", 0, False), ("!rst_n || clr", 0, True),
                 ("!rst_n && en", 0, None), ("rst_n && en", 0, False), ("!(rst_n) || (clr)", 0, True),
                 ("!(!(rst_n) || (clr))", 1, None), ("!(rst_n || clr)", 1, False), ("cnt == 3", 0, None)]
        for cond, active, want in cases:
            self.assertIs(h(cond, "rst" if cond == "rst" else "rst_n", active), want, cond)


if __name__ == "__main__":
    unittest.main()
