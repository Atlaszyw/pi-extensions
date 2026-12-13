#!/usr/bin/env python3
"""Tests for rtlq (RTL queries with slang, no simulation): python3 -m unittest -v test_rtlq
They run the real slang (find_slang()); without it they are skipped. Python 3.6 compatible."""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import slang_db as S  # noqa: E402

RTL = "testdata/slang/rtl"          # relative to HERE, where rtlq runs
CDC = "testdata/slang/rtl_cdc"


def run(*args, **kw):
    env = dict(os.environ)
    env.update(kw.get("env") or {})
    p = subprocess.run([sys.executable, os.path.join(HERE, "rtlq.py")] + list(args), cwd=HERE, env=env,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    return p.returncode, p.stdout, p.stderr


def table(out):
    """The rows of a rtlq table as dicts (header line first; # lines skipped)."""
    lines = [ln for ln in out.splitlines() if not ln.startswith("#")]
    head = lines[0].split("\t")
    return [dict(zip(head, ln.split("\t"))) for ln in lines[1:] if "\t" in ln]


@unittest.skipUnless(S.find_slang(), "slang not installed")
class RtlqCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cache = tempfile.mkdtemp(prefix="rtlq_test.")
        os.environ["FSDBQ_CACHE"] = cls.cache

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.cache, True)

    def rtlq(self, *args, **kw):
        rc, out, err = run(*args, **kw)
        self.assertEqual(rc, 0, err)
        return out


class TestBasic(RtlqCase):
    def test_tree(self):
        rows = table(self.rtlq("tree", RTL))
        self.assertIn(("top.u_core", "core"), [(r["instance"], r["module"]) for r in rows])
        self.assertIn("top.u_core.gl[1].u", [r["instance"] for r in rows])
        r = [r for r in rows if r["instance"] == "top.u_core"][0]
        self.assertEqual(r["file:line"], "testdata/slang/rtl/core.sv:54")
        top1 = table(self.rtlq("tree", "--depth", "1", RTL))
        self.assertEqual([r["instance"] for r in top1], ["top", "top.u_core"])

    def test_ports(self):
        rows = {r["port"]: r for r in table(self.rtlq("ports", "top.u_core", RTL))}
        self.assertEqual([rows["clk"][c] for c in ("dir", "width", "type", "connected")], ["in", "1", "logic", "top.clk"])
        self.assertEqual([rows["cnt"][c] for c in ("dir", "width", "connected")], ["out", "4", "top.cnt"])
        self.assertEqual(rows["din"]["width"], "8")

    def test_params(self):
        rows = {r["param"]: r for r in table(self.rtlq("params", "top.u_core", RTL))}
        self.assertEqual((rows["W"]["value"], rows["W"]["kind"]), ("8", "parameter"))
        self.assertEqual((rows["LW"]["value"], rows["LW"]["kind"]), ("3", "localparam"))

    def test_signals_match(self):
        rows = {r["signal"]: r for r in table(self.rtlq("signals", "top.u_core", "--match", "st_|^m$|rdy|q0", RTL))}
        self.assertEqual([rows["st_q"][c] for c in ("kind", "width", "writer")], ["var", "2", "ff@posedge clk"])
        self.assertEqual(rows["m"]["width"], "8x8")
        self.assertEqual((rows["rdy"]["kind"], rows["rdy"]["writer"]), ("out", "assign"))
        self.assertEqual(rows["q0"]["writer"], "port")

    def test_generated_instance_has_its_own_clock(self):
        rows = table(self.rtlq("signals", "top.u_core.gl[1].u", RTL))
        self.assertEqual([r["writer"] for r in rows if r["signal"] == "q"], ["ff@posedge clk"])
        self.assertEqual(table(self.rtlq("procs", "top.u_core.gl[1].u", RTL))[0]["clock"], "posedge clk")

    def test_procs(self):
        rows = table(self.rtlq("procs", "top.u_core", RTL))
        ff = [r for r in rows if "busy_q" in r["writes"].split(",")][0]
        self.assertEqual((ff["kind"], ff["clock"], ff["reset"]), ("always_ff", "posedge clk", "rst_n"))
        self.assertEqual(ff["writes"], "busy_q,cnt,st_q")
        self.assertIn(("assign", "rdy"), [(r["kind"], r["writes"]) for r in rows])

    def test_drivers_and_loads(self):
        rows = table(self.rtlq("drivers", "top.u_core.busy_q", RTL))
        self.assertIn("busy_q <= vld;", [r["statement"] for r in rows])
        self.assertTrue(all(r["file:line"].startswith("testdata/slang/rtl/core.sv:") for r in rows))
        self.assertIn("assign rdy = ~busy_q & vld", [r["statement"] for r in table(self.rtlq("loads", "top.u_core.busy_q", RTL))])

    def test_depends_comb(self):
        rows = table(self.rtlq("depends", "top.u_core.rdy", "top.u_core.vld", RTL))
        self.assertEqual([r["signal"] for r in rows], ["top.u_core.rdy"])
        self.assertIn("(none)", self.rtlq("depends", "top.u_core.busy_q", "top.u_core.vld", RTL))
        rows = table(self.rtlq("depends", "top.u_core.busy_q", "top.u_core.vld", "--through-regs", RTL))
        self.assertEqual(rows[0]["statement"], "busy_q <= vld;")
        # through the port: top.rdy is driven by u_core's rdy, which reads top.vld via the vld port
        self.assertNotIn("(none)", self.rtlq("depends", "top.rdy", "top.vld", RTL))

    def test_short_names(self):
        self.assertIn("busy_q <= vld", self.rtlq("drivers", "u_core.busy_q", RTL))
        rc, out, err = run("drivers", "q", RTL)  # many instances have a q
        self.assertEqual(rc, 2)

    def test_unknown_name_exit2(self):
        rc, out, err = run("drivers", "top.u_core.busyq", RTL)
        self.assertEqual(rc, 2)
        self.assertIn("not in the design", err)

    def test_no_slang_exit3(self):
        rc, out, err = run("tree", RTL, env={"FSDBQ_SLANG": "/nonexistent/slang"})
        self.assertEqual(rc, 3)
        self.assertIn("slang", err)

    def test_usage_exit1(self):
        self.assertEqual(run("bogus", RTL)[0], 1)
        self.assertEqual(run("drivers", RTL)[0], 1)   # no signal
        self.assertEqual(run("tree")[0], 1)          # no sources

    def test_errors_are_noted(self):
        out = self.rtlq("tree", RTL + "/core.sv", "+incdir+" + RTL + "/inc")  # cpkg is in pkg.sv: missing
        self.assertIn("# note:", out)
        self.assertIn("slang error", out)
        self.assertIn("top.u_core", out)

    def test_compile_command(self):
        cmd = "vcs -sverilog %s/pkg.sv %s/core.sv +incdir+%s/inc -o simv" % (RTL, RTL, RTL)
        self.assertIn("top.u_core", self.rtlq("tree", "--cmd", cmd))

    def test_max(self):
        out = self.rtlq("tree", "--max", "2", RTL)
        self.assertIn("... ", out)


class TestAnalyses(RtlqCase):
    def test_cdc(self):
        rows = table(self.rtlq("cdc", CDC))
        got = [(r["signal"], r["from_clock"], r["to_clock"], r["sync"]) for r in rows]
        self.assertIn(("top.a_q", "top.clk_a", "top.clk_b", "2-flop"), got)
        self.assertIn(("top.u_s.d", "top.clk_a", "top.clk_b", "2-flop"), got)   # the synchronizer module
        self.assertIn(("top.a_cnt", "top.clk_a", "top.clk_b", "-"), got)
        self.assertIn(("top.a_w", "top.clk_a", "top.clk_b", "-"), got)          # through assign a_w = a_q & en
        sigs = [r["signal"] for r in rows]
        self.assertNotIn("top.u_s.q1", sigs)   # u_s.clk is clk_b through the port: one domain
        self.assertNotIn("top.b_s1", sigs)
        self.assertFalse([r for r in rows if r["to_clock"] == r["from_clock"]])
        r = [r for r in rows if r["signal"] == "top.a_cnt"][0]
        self.assertEqual(r["read_at"], "testdata/slang/rtl_cdc/cdc.sv:60")

    def test_uninit(self):
        st = dict((r["register"], r["status"]) for r in table(self.rtlq("uninit", CDC)))
        self.assertEqual(st.get("top.r_nr"), "not-reset")
        self.assertEqual(st.get("top.d_q"), "no-reset")
        self.assertEqual(st.get("top.go_meta"), "no-reset")
        for reset in ("top.b_s1", "top.a_cnt", "top.st_q", "top.u_s.q1"):
            self.assertNotIn(reset, st)

    def test_clocks(self):
        rows = table(self.rtlq("clocks", CDC))
        self.assertEqual(sorted(r["clock"] for r in rows), ["top.clk_a", "top.clk_b"])
        b = [r for r in rows if r["clock"] == "top.clk_b"][0]
        self.assertEqual((b["edge"], b["resets"]), ("posedge", "top.rst_n"))
        self.assertEqual(b["registers"], "7")   # b_s1 b_s2 b_y b_sum go_meta u_s.q1 u_s.q (b_w is a port's)

    def test_fsm(self):
        rows = table(self.rtlq("fsm", CDC))
        self.assertEqual([r["register"] for r in rows], ["top.st_q"])
        r = rows[0]
        self.assertEqual((r["states"], r["reset"], r["transitions"], r["closed"]),
                         ("S_IDLE,S_RUN,S_END", "S_IDLE", "4", "yes"))
        tr = table(self.rtlq("fsm", "top.st_q", CDC))
        self.assertIn(("S_IDLE", "S_RUN", "go"), [(t["from"], t["to"], t["cond"]) for t in tr])
        self.assertEqual(table(self.rtlq("fsm", "top.u_s", CDC)), [])

    def test_instance_filter(self):
        rows = table(self.rtlq("uninit", "top.u_s", CDC))
        self.assertEqual(rows, [])


REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
BUNDLE = ("slang_db.py", "rtlq.py", "vcs-compat.f", "rtlq.md")
COPIES = ("dv-vp/skills/vplan-tools/rtlq", "dv-rampup/skills/ramping-up-on-legacy-rtl/rtlq")


class TestCopies(unittest.TestCase):
    def test_copies_identical(self):
        """dv-vp and dv-rampup carry copies of rtlq; dv-debug/scripts/sync-rtlq.sh makes them."""
        checked = 0
        for c in COPIES:
            pkg = os.path.join(REPO, c.split("/")[0])
            if not os.path.isdir(pkg):
                continue
            for f in BUNDLE:
                with open(os.path.join(HERE, f), "rb") as a, open(os.path.join(REPO, c, f), "rb") as b:
                    self.assertEqual(a.read(), b.read(), "%s/%s differs: run dv-debug/scripts/sync-rtlq.sh" % (c, f))
                checked += 1
        if not checked:
            self.skipTest("dv-vp and dv-rampup are not next to dv-debug")


class TestDoc(RtlqCase):
    def test_doc_examples_are_real(self):
        """Every '$ rtlq ...' block in rtlq.md shows what that command prints on the testdata."""
        import shlex
        text = open(os.path.join(HERE, "rtlq.md")).read()
        blocks = re.findall(r"```\n(\$ rtlq [^\n]*)\n(.*?)```", text, re.S)
        self.assertGreaterEqual(len(blocks), 8)
        for cmd, shown in blocks:
            args = shlex.split(cmd[2:])[1:]
            rc, out, err = run(*args)
            self.assertEqual(out, shown, "rtlq.md block %r is stale:\n%s" % (cmd, out))


FIXR = "testdata/slang/rtl_fix"
ERRR = "testdata/slang/rtl_err"


class TestReviewFixes(RtlqCase):
    def test_reset_styles(self):
        st = dict((r["register"], r["status"]) for r in table(self.rtlq("uninit", "fix", FIXR)))
        for reg in ("fix.a1", "fix.a2", "fix.arr", "fix.a3", "fix.a4"):
            self.assertNotIn(reg, st, reg)
        self.assertEqual(st.get("fix.a_q"), "not-reset")

    def test_gated_clocks_are_their_source(self):
        clocks = [r["clock"] for r in table(self.rtlq("clocks", "fix", FIXR))]
        self.assertEqual(sorted(clocks), ["fix.clk_a", "fix.clk_b"])
        rows = table(self.rtlq("cdc", "fix", FIXR))
        self.assertEqual([(r["signal"], r["from_clock"], r["to_clock"]) for r in rows],
                         [("fix.y", "fix.clk_a", "fix.clk_b")])   # through always_comb's if (a_q)

    def test_generate_signals(self):
        self.assertIn("g_lane[0].r", [r["signal"] for r in table(self.rtlq("signals", "fix", FIXR))])
        self.assertEqual([r["signal"] for r in table(self.rtlq("signals", "fix.g_lane[1]", FIXR))], ["r"])
        self.assertIn("g_lane[0].r", ",".join(r["writes"] for r in table(self.rtlq("procs", "fix", FIXR))))

    def test_forced_register_is_still_a_register(self):
        self.assertIn("(none)", self.rtlq("depends", "tbf.u_c.cnt_q", "tbf.u_c.d", FIXR))

    def test_unknown_module_note_and_writer(self):
        out = self.rtlq("signals", "err", ERRR)
        self.assertIn("not in the sources", out)
        self.assertEqual([r["writer"] for r in table(out) if r["signal"] == "q"], ["?"])

    def test_dropped_design_option_note(self):
        out = self.rtlq("tree", "--cmd", "vcs -sverilog -pvalue+top.u_core.W=4 %s/pkg.sv %s/core.sv +incdir+%s/inc" % (RTL, RTL, RTL))
        self.assertIn("-pvalue+top.u_core.W=4", out)


class TestHolds(unittest.TestCase):
    def test_reset_branch_forms(self):
        sys.path.insert(0, HERE)
        import rtlq
        h = rtlq._holds
        cases = [("!rst_n", 0, True), ("!(!rst_n)", 0, False), ("rst_n", 0, False), ("rst", 1, True),
                 ("rst_n == 1'b0", 0, True), ("rst_n != 0", 0, False), ("!rst_n || clr", 0, True),
                 ("!rst_n && en", 0, None), ("rst_n && en", 0, False), ("!(rst_n) || (clr)", 0, True),
                 ("!(!(rst_n) || (clr))", 1, None), ("!(rst_n || clr)", 1, False), ("cnt == 3", 0, None)]
        for cond, active, want in cases:
            self.assertIs(h(cond, "rst" if cond == "rst" else "rst_n", active), want, cond)


if __name__ == "__main__":
    unittest.main()
