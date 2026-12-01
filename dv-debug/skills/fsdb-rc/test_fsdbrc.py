#!/usr/bin/env python3
"""fsdbrc tests, local (no Verdi): python3 test_fsdbrc.py   (also /usr/bin/python3 3.6 on THU)
Goldens: testdata/golden/*.rc from the pre-v2 `fsdbq rc` (make_golden.sh); inputs:
testdata/in/*.tsv from v2 fsdbq (make_inputs.sh)."""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
FSDBRC_PY = os.path.join(HERE, "fsdbrc.py")
IN = os.path.join(HERE, "testdata", "in")
GOLD = os.path.join(HERE, "testdata", "golden")
sys.path.insert(0, HERE)
import fsdbrc  # noqa: E402

TMP = tempfile.mkdtemp(prefix="fsdbrc_test.")


def read(path):
    with open(path) as fh:
        return fh.read()


def tmp(name):
    return os.path.join(TMP, name + ".rc")


def run(args, env=None):
    e = dict(os.environ)
    e.update(env or {})
    p = subprocess.Popen([sys.executable, FSDBRC_PY] + args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=e)
    out, err = p.communicate()
    return p.returncode, out.decode("utf-8"), err.decode("utf-8")


def rc_of(args):
    path = tmp("rc_of")
    code, out, err = run(args + ["-o", path])
    assert code == 0, err
    return read(path)


def fsdb_of(tsv):
    return re.search(r"^# fsdb (\S+) ", read(tsv), re.M).group(1)


FSDB_FIX = fsdb_of(os.path.join(IN, "tl_p3.tsv"))
FSDB_2D8 = fsdb_of(os.path.join(IN, "tl_2d8.tsv"))


def norm(text):
    """Signal display options and appended ranges may differ (spec 9.3, 4.3)."""
    out = []
    for ln in text.splitlines():
        if ln.startswith("addSignal"):
            ln = re.sub(r"\[\d+:\d+\]$", "", ln.replace("-UNSIGNED -HEX ", ""))
        out.append(ln.replace(FSDB_FIX, "@FSDB@").replace(FSDB_2D8, "@FSDB2@"))
    return out


BASE = ["--timeline", IN + "/tl_p3.tsv", "--rst", "fixture.rst_n", "--marker", "55ns:divergence"]
CASES = {  # golden name -> fsdbrc args: make_golden.sh's scenario, new spelling (T1..T2, no FSDB/--clk/--log)
    "p3": BASE + ["--marker", "100ns:first_error"],
    "ms": ["--timeline", IN + "/tl_ms.tsv", "--marker", "55ns:divergence"],
    "nonote": BASE,
    "notes": BASE + ["--seen", IN + "/seen_fix.tsv", "--note", "55ns", "story note", "--note", "40ns..90ns@fixture.p2",
                     "p2 note", "--note", "55ns@STAGE 1", "group note", "--note", "70ns@fixture.cnt", "added note"],
    "layout": BASE + ["--note", "55ns", "point note", "--note", "30ns..90ns", "wide range note spanning six cycles",
                      "--note", "50ns..51ns", "one tick wide range note text", "--note", "55ns", "second note same time"],
    "colors": BASE + ["--color", "green=fixture.p2", "--color", "cyan=fixture.p0,fixture.p3"],
    "big": ["--timeline", IN + "/tl_p3.tsv", "--marker", "55ns:divergence",
            "--group", "BIG=" + ",".join("fixture.f%d" % i for i in range(41))],
    "m2": ["--timeline", IN + "/tl_m.tsv", "--group", "BIG=" + ",".join("fixture.g%d" % i for i in range(40))],
    "2d8": ["--timeline", IN + "/tl_2d8.tsv", "--errors", IN + "/err_2d8.tsv", "--rst", "tb_top.dut.rst_n",
            "--marker", "2095ns:first_error", "--marker", read(GOLD + "/2d8.div").strip() + "ps:divergence"],
}


class TestGenerate(unittest.TestCase):
    def test_goldens(self):
        for name, args in CASES.items():
            want = norm(read(GOLD + "/" + name + ".rc"))
            if name == "ms":  # spec 5.3: loc lists the data statements that read; the reset assignment drops out
                want = [re.sub(r"ROOT CAUSE fixture\.ms \(3 stmts: fixture\.sv:\d+,(\d+),(\d+)\)",
                               r"ROOT CAUSE fixture.ms (2 stmts: fixture.sv:\1,\2)", ln) for ln in want]
            self.assertEqual(norm(rc_of(args)), want, name)

    def test_kv_output(self):
        code, out, _ = run(CASES["p3"] + ["-o", tmp("kv")])
        self.assertEqual(code, 0)
        kv = dict(ln.split("\t", 1) for ln in out.splitlines() if not ln.startswith("#"))
        self.assertEqual(sorted(kv), sorted("rc fsdb groups signals markers notes dropped unverified".split()))
        self.assertEqual(kv["markers"], "first_error@100000ps divergence@55000ps")
        self.assertEqual(kv["rc"], tmp("kv"))
        self.assertEqual(kv["fsdb"], FSDB_FIX)
        self.assertTrue(kv["groups"].startswith("6\tCLK_RST | STAGE 2 fixture | "), kv["groups"])
        self.assertEqual(kv["unverified"], "fixture.rst_n")  # --rst names a signal no input shows

    def test_bus_hex_from_values(self):
        rc = rc_of(CASES["p3"])
        self.assertRegex(rc, r"(?m)^addSignal .*-UNSIGNED -HEX /fixture/p3$")
        self.assertRegex(rc, r"(?m)^addSignal -h 25 /fixture/rst_n$")

    def test_part_select_kept(self):
        self.assertRegex(rc_of(CASES["p3"] + ["--group", "SL=fixture.p3[3:0]"]), r"(?m)^addSignal .*/fixture/p3\[3:0\]$")

    def test_struct_inputs_split(self):  # Review Focus 1
        self.assertEqual(
            fsdbrc.split_top("a.x=8'h01,a.pk={a=4'h5,s=2'h3(DONE),b=1},a.y=1"),
            ["a.x=8'h01", "a.pk={a=4'h5,s=2'h3(DONE),b=1}", "a.y=1"],
        )
        self.assertEqual(
            [fsdbrc.value_width(v) for v in ("16'h97d1", "4'b1101", "1", "x", "{a=4'h5}", "2'h2(RUN)", "hello", "-")],
            [16, 4, 1, 1, 0, 2, None, None],
        )

    def test_seen_mixed_file(self):  # Review Focus 2
        seen = fsdbrc.read_seen([IN + "/seen_fix.tsv"])
        self.assertEqual((seen["fixture.cnt"], seen["fixture.p0"], seen["fixture.valid"]), (8, 8, 1))
        self.assertNotIn("time", seen)
        self.assertNotIn("rel", seen)
        self.assertFalse([n for n in seen if n.startswith("(") or n.startswith("#")])

    def test_notes_on_stdout(self):
        code, out, err = run(CASES["p3"] + ["--marker", "60ns:a", "--marker", "70ns:b", "--marker", "80ns:c",
                                            "-o", tmp("m4")])
        self.assertEqual(code, 0, err)
        self.assertIn("# note: 5 markers given, kept 3; dropped: b@70000ps c@80000ps", out)
        self.assertEqual(err, "")

    def test_root_cause_title_single(self):
        self.assertIn('addGroup "ROOT CAUSE fixture.sv:', rc_of(CASES["p3"]))

    def test_root_cause_title_counts_capped(self):
        self.assertEqual(
            fsdbrc.root_cause_title("x.v", "rtl/a.sv:8,9,10,11,12,13,14,15,...(+248)"),
            "ROOT CAUSE x.v (256 stmts: a.sv:8,9,10,11,12,13,14,15,...(+248))",
        )
        self.assertEqual(fsdbrc.root_cause_title("x.v", "rtl/rob.sv:41"), "ROOT CAUSE rob.sv:41")
        self.assertIsNone(fsdbrc.root_cause_title("x.v", "-"))


def write(name, text):
    path = os.path.join(TMP, name)
    with open(path, "w") as fh:
        fh.write(text)
    return path


TL = IN + "/tl_p3.tsv"


class TestInputs(unittest.TestCase):
    def expect(self, args, code, line, env=None):
        c, out, err = run(args, env)
        self.assertEqual(c, code, err)
        if code:
            self.assertEqual(out, "", out)
        self.assertIn(line, (err if code else out).splitlines(), err or out)
        return err

    def test_old_tsv(self):
        old = write("old.tsv", "\n".join(ln for ln in read(TL).splitlines() if not ln.startswith("#")) + "\n")
        self.expect(["--timeline", old, "-o", tmp("x")], 1,
                    "fsdbrc: error: %s: no '# fsdb' line (written by an older fsdbq): rerun fsdbq timeline FSDB SIG @T"
                    " --clk C | tee %s" % (old, old))

    def test_timelines_disagree(self):
        other = write("other.tsv", read(TL).replace("end 160000ps", "end 170000ps"))
        self.expect(["--timeline", TL, "--timeline", other, "-o", tmp("x")], 1,
                    "fsdbrc: error: %s: '# fsdb' differs from %s" % (other, TL))
        clk = write("clk.tsv", read(TL).replace("clk fixture.clk period", "clk fixture.clk2 period"))
        self.expect(["--timeline", TL, "--timeline", clk, "-o", tmp("x")], 1,
                    "fsdbrc: error: %s: '# at' clock differs from %s" % (clk, TL))

    def test_errors_other_fsdb(self):
        self.expect(["--timeline", TL, "--errors", IN + "/err_2d8.tsv", "-o", tmp("x")], 1,
                    "fsdbrc: error: %s: '# fsdb' differs from %s" % (IN + "/err_2d8.tsv", TL))

    def test_seen_missing(self):
        self.expect(["--timeline", TL, "--seen", "/nonexistent.tsv", "-o", tmp("x")], 1,
                    "fsdbrc: error: no such file: /nonexistent.tsv")

    def test_legacy_range(self):
        err = self.expect(["--timeline", TL, "--note", "50000ps-90000ps", "x", "-o", tmp("x")], 1,
                          "fsdbrc: error: note 1: 50000ps-90000ps is negative")
        self.assertIn("try: fsdbrc --timeline %s --note 50000ps..90000ps x -o %s" % (TL, tmp("x")), err.splitlines())

    def test_note_times(self):
        for where, line in [
            ("55ns+1cyc", "fsdbrc: error: note 1: cyc is not allowed in fsdbrc times (no clock edges here)"),
            ("999us", "fsdbrc: error: note 1: time 999000000ps outside the FSDB (0ps..160000ps)"),
            ("2095", "fsdbrc: error: note 1: bad time '2095': give a unit"),
        ]:
            self.expect(["--timeline", TL, "--note", where, "x", "-o", tmp("x")], 1, line)

    def test_note_anchor_unknown(self):
        err = self.expect(["--timeline", TL, "--note", "55ns@fixture.nosuch", "x", "-o", tmp("x")], 1,
                          "fsdbrc: error: note 1: no signal or group 'fixture.nosuch'; groups: CLK_RST | STAGE 2 fixture"
                          " | STAGE 1 fixture | STAGE 0 fixture")
        self.assertTrue([ln for ln in err.splitlines() if ln.startswith("did you mean: ")], err)

    def test_color_not_in_rc(self):
        self.expect(["--timeline", TL, "--color", "red=fixture.q0", "-o", tmp("x")], 1,
                    "fsdbrc: error: --color: fixture.q0 is not in the rc; add it to a --group (e.g. EVIDENCE) to color it")

    def test_legacy_options(self):
        for opt in (["--check"], ["--verify", "s.rc"]):
            self.expect(["--timeline", TL, "-o", tmp("x")] + opt, 1,
                        "fsdbrc: error: fsdbrc only writes the rc; it never starts Verdi")
        for opt in ("--kdb", "--tb", "--vif", "--dut"):
            self.expect(["--timeline", TL, "-o", tmp("x"), opt, "v"], 1,
                        "fsdbrc: error: %s is not needed: fsdbq timeline and errors already read it" % opt)
        self.expect(["--timeline", TL, "-o", tmp("x"), "--clk", "fixture.clk"], 0, "# note: clock comes from the timeline")
        self.expect(["--timeline", TL, "-o", tmp("x"), "--clk", "tb_top.clk"], 1,
                    "fsdbrc: error: --clk tb_top.clk differs from the timeline clock fixture.clk")
        self.expect([FSDB_FIX, "--timeline", TL, "-o", tmp("x")], 0, "# note: the FSDB comes from the timeline")
        self.expect(["/x/other.fsdb", "--timeline", TL, "-o", tmp("x")], 1,
                    "fsdbrc: error: FSDB /x/other.fsdb differs from the timeline's %s" % FSDB_FIX)

    def test_log_moved(self):
        d = os.path.join(TMP, "logrun")
        os.makedirs(d)
        args = ["--timeline", IN + "/tl_2d8.tsv", "--log", "run.log", "-o", d + "/s.rc"]
        err = self.expect(args, 1, "fsdbrc: error: --log moved to fsdbq errors", env={"FSDBRC_PROG": "fsdbrc"})
        tries = [ln[5:] for ln in err.splitlines() if ln.startswith("try: ")]
        self.assertEqual(tries[0], "fsdbq errors run.log > %s/err.tsv" % d)
        self.assertEqual(tries[1], "fsdbrc --timeline %s/tl_2d8.tsv -o %s/s.rc --errors %s/err.tsv" % (IN, d, d))
        shutil.copy(IN + "/err_2d8.tsv", d + "/err.tsv")  # what the first try line writes
        words = tries[1].split()
        c, out, e = run(words[1:])
        self.assertEqual(c, 0, e)

    def test_cannot_write(self):
        c, out, err = run(["--timeline", TL, "-o", "/nonexistent/dir/s.rc"])
        self.assertEqual(c, 1)
        self.assertTrue(err.startswith("fsdbrc: error: cannot write /nonexistent/dir/s.rc: "), err)

    def test_unverified(self):
        base = ["--timeline", TL, "--group", "EV=fixture.cnt,fixture.nosuch", "-o", tmp("u")]
        self.expect(base, 0, "unverified\tfixture.cnt fixture.nosuch")
        self.expect(base + ["--seen", IN + "/seen_fix.tsv"], 0, "unverified\tfixture.nosuch")

    def test_old_range_high_first_refused(self):  # Review Focus 5: a positive A-B that is really a range
        T2 = IN + "/tl_2d8.tsv"
        err = self.expect(["--timeline", T2, "--note", "2095000ps-1925000ps@tb_top.dut.out_data", "x", "-o", tmp("s")], 1,
                          "fsdbrc: error: note 1: 2095000ps-1925000ps looks like an old T1-T2 range: write "
                          "1925000ps..2095000ps for a range, or one time")
        self.assertIn("try: fsdbrc --timeline %s --note 1925000ps..2095000ps@tb_top.dut.out_data x -o %s" % (T2, tmp("s")),
                      err.splitlines())

    def test_small_offset_accepted(self):
        c, out, err = run(["--timeline", IN + "/tl_2d8.tsv", "--note", "2095000ps-1ps", "x", "-o", tmp("s")])
        self.assertEqual(c, 0, err)
        self.assertNotIn("# note: note 1", out)

    def test_added_anchor_needs_input(self):
        self.expect(["--timeline", TL, "--note", "70ns@fixture.cnt", "x", "-o", tmp("a")], 1,
                    "fsdbrc: error: note 1: no signal or group 'fixture.cnt'; groups: CLK_RST | STAGE 2 fixture"
                    " | STAGE 1 fixture | STAGE 0 fixture")
        self.expect(["--timeline", TL, "--seen", IN + "/seen_fix.tsv", "--note", "70ns@fixture.cnt", "x",
                     "-o", tmp("a")], 0, "notes\t1")

    def test_internal_error_one_line(self):
        c, out, err = run(["--timeline", TL, "-o", tmp("x")], env={"FSDBRC_FAULT": "internal"})
        self.assertEqual((c, err), (4, "fsdbrc: internal error: RuntimeError: fault injected\n"))


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


class TestReviewFixes(unittest.TestCase):
    T2 = os.path.join(IN, "tl_2d8.tsv")

    def test_bare_marker_time_gets_try(self):  # M7: the old rc took bare ticks; offer the times inside the dump
        c, out, err = run(["--timeline", self.T2, "--marker", "2095000:first_error", "-o", tmp("m7")])
        self.assertEqual(c, 1, err)
        self.assertIn("fsdbrc: error: --marker 2095000:first_error: bad time '2095000': give a unit", err.splitlines())
        self.assertIn("try: %s --timeline %s --marker 2095000ps:first_error -o %s"
                      % (fsdbrc_prog(), self.T2, tmp("m7")), err.splitlines())

    def test_bare_note_time_gets_try(self):
        c, out, err = run(["--timeline", self.T2, "--note", "2095@tb_top.dut.out_data", "x", "-o", tmp("m7n")])
        self.assertEqual(c, 1, err)
        tries = [ln for ln in err.splitlines() if ln.startswith("try: ")]
        self.assertEqual(len(tries), 2, err)  # 2095ns and 2095ps both lie in the dump
        self.assertIn("--note 2095ns@tb_top.dut.out_data x", tries[0])
        self.assertIn("--note 2095ps@tb_top.dut.out_data x", tries[1])

    def test_unknown_seen_width_keeps_timeline_width(self):  # M9: a sigs-like --seen row hid the bus
        seen = write("m9_seen.tsv", "signal\tkind\ntb_top.dut.out_data\twire\n")
        text = rc_of(["--timeline", self.T2, "--seen", seen])
        self.assertTrue(re.search(r"^addSignal .*-UNSIGNED -HEX /tb_top/dut/out_data$", text, re.M), text)


def fsdbrc_prog():
    return os.environ.get("FSDBRC_PROG") or "fsdbrc"


if __name__ == "__main__":
    unittest.main()
