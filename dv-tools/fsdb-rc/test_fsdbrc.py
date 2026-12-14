#!/usr/bin/env python3
"""fsdbrc tests, local (no Verdi): python3 test_fsdbrc.py   (also /usr/bin/python3 3.6 on THU)
Inputs: testdata/in/*.tsv, fsdbq value/sample/changes output (make_inputs.sh). Goldens:
testdata/golden/*.rc, fsdbrc's own output for CASES (FSDBRC_REGEN=1 rewrites them; review the
diff); test_rc_verify.sh loads rc files written the same way in headless Verdi."""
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


def write(name, text):
    path = os.path.join(TMP, name)
    with open(path, "w") as fh:
        fh.write(text)
    return path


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


def fsdbrc_prog():
    return os.environ.get("FSDBRC_PROG") or "fsdbrc"


SEEN = os.path.join(IN, "seen_fix.tsv")
SEEN2 = os.path.join(IN, "seen_2d8.tsv")
FSDB_FIX = re.search(r"^# fsdb (\S+) ", read(SEEN), re.M).group(1)
CHAIN = "CHAIN=fixture.p3,fixture.p2,fixture.p1,fixture.p0"
BASE = ["--seen", SEEN, "--rst", "fixture.rst_n", "--group", CHAIN, "--marker", "55ns:divergence"]
CASES = {  # golden name -> fsdbrc args
    "basic": BASE + ["--marker", "100ns:first_error"],
    "notes": BASE + ["--note", "55ns", "story note", "--note", "40ns..90ns@fixture.p2", "p2 note",
                     "--note", "55ns@CHAIN", "group note", "--note", "70ns@fixture.cnt", "added note"],
    "layout": BASE + ["--note", "55ns", "point note", "--note", "30ns..90ns", "wide range note spanning six cycles",
                      "--note", "50ns..51ns", "one tick wide range note text", "--note", "55ns", "second note same time"],
    "colors": BASE + ["--color", "green=fixture.p2", "--color", "cyan=fixture.p0,fixture.p3"],
    "big": ["--seen", SEEN, "--marker", "55ns:divergence",
            "--group", "BIG=" + ",".join("fixture.f%d" % i for i in range(41))],
    "2d8": ["--seen", SEEN2, "--rst", "tb_top.dut.rst_n", "--group", "ERROR=tb_top.dut.out_data",
            "--group", "CHAIN=tb_top.dut.out_data,tb_top.dut.u_rob.rob_data[23],tb_top.dut.u_xform.x_data",
            "--group", "DIVERGENCE=tb_top.dut.u_xform.u_lut_hi.val",
            "--marker", "2095ns:first_error", "--marker", "1915000ps:divergence",
            "--color", "red=tb_top.dut.u_xform.u_lut_hi.val"],
}


def kv(out):
    return dict(ln.split("\t", 1) for ln in out.splitlines() if not ln.startswith("#"))


class TestGenerate(unittest.TestCase):
    def test_goldens(self):
        for name, args in CASES.items():
            got = rc_of(args)
            path = os.path.join(GOLD, name + ".rc")
            if os.environ.get("FSDBRC_REGEN"):
                with open(path, "w") as fh:
                    fh.write(got)
            self.assertEqual(got, read(path), name)

    def test_kv_output(self):
        code, out, _ = run(CASES["basic"] + ["-o", tmp("kv")])
        self.assertEqual(code, 0)
        k = kv(out)
        self.assertEqual(sorted(k), sorted("rc fsdb groups signals markers notes unverified".split()))
        self.assertEqual(k["markers"], "first_error@100000ps divergence@55000ps")
        self.assertEqual(k["rc"], tmp("kv"))
        self.assertEqual(k["fsdb"], FSDB_FIX)
        self.assertEqual(k["groups"], "2\tCLK_RST | CHAIN")
        self.assertEqual(k["signals"], "6")
        self.assertEqual(k["unverified"], "fixture.rst_n")  # --rst names a signal no input shows

    def test_groups_are_the_ones_given(self):
        rc = rc_of(BASE + ["--group", "EVIDENCE=fixture.cnt"])
        self.assertEqual(re.findall(r'(?m)^addGroup "([^"]*)"', rc), ["CLK_RST", "CHAIN", "EVIDENCE"])
        self.assertEqual(re.findall(r"(?m)^addSignal .*?(/\S+)$", rc),
                         ["/fixture/clk", "/fixture/rst_n", "/fixture/p3", "/fixture/p2", "/fixture/p1", "/fixture/p0",
                          "/fixture/cnt"])

    def test_clock_from_at_line(self):
        self.assertIn("addSignal -h 25 /fixture/clk\n", rc_of(["--seen", SEEN]))
        code, out, err = run(["--seen", SEEN, "--clk", "fixture.clk2", "-o", tmp("clk")])
        self.assertEqual(code, 0, err)
        self.assertIn("addSignal -h 25 /fixture/clk2\n", read(tmp("clk")))
        self.assertEqual(kv(out)["unverified"], "fixture.clk2")

    def test_no_clock_no_clk_rst(self):
        seen = write("noclk.tsv", "\n".join(ln for ln in read(SEEN).splitlines() if not ln.startswith("# at ")) + "\n")
        code, out, err = run(["--seen", seen, "--group", CHAIN, "-o", tmp("noclk")])
        self.assertEqual(code, 0, err)
        self.assertEqual(kv(out)["groups"], "1\tCHAIN")

    def test_zoom_from_markers_notes_and_anchors(self):
        # markers 55000 and 100000, '# at' 100000 and 70000: margin max(45000/4, 160000/100) = 11250
        rc = rc_of(CASES["basic"])
        self.assertIn("zoom 43750.000000 111250.000000\n", rc)
        self.assertIn("cursor 100000.000000\n", rc)
        seen = write("noat.tsv", "\n".join(ln for ln in read(SEEN).splitlines() if not ln.startswith("# at ")) + "\n")
        self.assertIn("zoom 0.000000 160000.000000\n", rc_of(["--seen", seen, "--group", CHAIN]))

    def test_more_than_40_signals_kept(self):
        code, out, err = run(CASES["big"] + ["-o", tmp("big")])
        self.assertEqual(code, 0, err)
        self.assertIn("# note: 42 signals > 40: all kept; the view reads better with fewer", out.splitlines())
        self.assertEqual(kv(out)["signals"], "42")

    def test_bus_hex_from_values(self):
        rc = rc_of(CASES["basic"])
        self.assertRegex(rc, r"(?m)^addSignal .*-UNSIGNED -HEX /fixture/p3$")
        self.assertRegex(rc, r"(?m)^addSignal -h 25 /fixture/rst_n$")

    def test_part_select_kept(self):
        self.assertRegex(rc_of(CASES["basic"] + ["--group", "SL=fixture.p3[3:0]"]), r"(?m)^addSignal .*/fixture/p3\[3:0\]$")

    def test_value_width(self):
        self.assertEqual(
            [fsdbrc.value_width(v) for v in ("16'h97d1", "4'b1101", "1", "x", "{a=4'h5}", "2'h2(RUN)", "hello", "-")],
            [16, 4, 1, 1, 0, 2, None, None],
        )

    def test_seen_mixed_file(self):
        seen = fsdbrc.read_seen([SEEN])
        self.assertEqual((seen["fixture.cnt"], seen["fixture.p0"], seen["fixture.valid"]), (8, 8, 1))
        self.assertNotIn("time", seen)
        self.assertNotIn("rel", seen)
        self.assertFalse([n for n in seen if n.startswith("(") or n.startswith("#")])

    def test_notes_on_stdout(self):
        code, out, err = run(CASES["basic"] + ["--marker", "60ns:a", "--marker", "70ns:b", "--marker", "80ns:c",
                                               "-o", tmp("m4")])
        self.assertEqual(code, 0, err)
        self.assertIn("# note: 5 markers given, kept 3; dropped: b@70000ps c@80000ps", out)
        self.assertEqual(err, "")


class TestInputs(unittest.TestCase):
    def expect(self, args, code, line, env=None):
        c, out, err = run(args, env)
        self.assertEqual(c, code, err)
        if code:
            self.assertEqual(out, "", out)
        self.assertIn(line, (err if code else out).splitlines(), err or out)
        return err

    def test_seen_required(self):
        self.expect(["--group", CHAIN, "-o", tmp("x")], 1,
                    "fsdbrc: error: give at least one --seen FILE (fsdbq value/sample/changes output)")

    def test_no_fsdb_line(self):
        old = write("old.tsv", "\n".join(ln for ln in read(SEEN).splitlines() if not ln.startswith("#")) + "\n")
        self.expect(["--seen", old, "-o", tmp("x")], 1,
                    "fsdbrc: error: no '# fsdb' line in the --seen files (fsdbq value, sample and changes print one; "
                    "an older fsdbq did not): rerun one of them and tee it")

    def test_seen_files_disagree(self):
        other = write("other.tsv", read(SEEN).replace("end 160000ps", "end 170000ps"))
        self.expect(["--seen", SEEN, "--seen", other, "-o", tmp("x")], 1,
                    "fsdbrc: error: %s: '# fsdb' differs from %s" % (other, SEEN))

    def test_removed_inputs(self):
        # no timeline, no error list: stages and the error's signals are --group, the error a --marker
        for opt in ("--timeline", "--errors"):
            c, out, err = run(["--seen", SEEN, opt, "x.tsv", "-o", tmp("x")])
            self.assertEqual(c, 1, err)
            self.assertIn("fsdbrc: error: unrecognized arguments: %s" % opt, err.splitlines())

    def test_seen_missing(self):
        self.expect(["--seen", "/nonexistent.tsv", "-o", tmp("x")], 1, "fsdbrc: error: no such file: /nonexistent.tsv")

    def test_legacy_range(self):
        err = self.expect(["--seen", SEEN, "--note", "50000ps-90000ps", "x", "-o", tmp("x")], 1,
                          "fsdbrc: error: note 1: 50000ps-90000ps is negative")
        self.assertIn("try: fsdbrc --seen %s --note 50000ps..90000ps x -o %s" % (SEEN, tmp("x")), err.splitlines())

    def test_note_times(self):
        for where, line in [
            ("55ns+1cyc", "fsdbrc: error: note 1: cyc is not allowed in fsdbrc times (no clock edges here)"),
            ("999us", "fsdbrc: error: note 1: time 999000000ps outside the FSDB (0ps..160000ps)"),
            ("2095", "fsdbrc: error: note 1: bad time '2095': give a unit"),
        ]:
            self.expect(["--seen", SEEN, "--note", where, "x", "-o", tmp("x")], 1, line)

    def test_note_anchor_unknown(self):
        err = self.expect(["--seen", SEEN, "--group", CHAIN, "--note", "55ns@fixture.nosuch", "x", "-o", tmp("x")], 1,
                          "fsdbrc: error: note 1: no signal or group 'fixture.nosuch'; groups: CLK_RST | CHAIN")
        self.assertTrue([ln for ln in err.splitlines() if ln.startswith("did you mean: ")], err)

    def test_color_not_in_rc(self):
        self.expect(["--seen", SEEN, "--group", CHAIN, "--color", "red=fixture.q0", "-o", tmp("x")], 1,
                    "fsdbrc: error: --color: fixture.q0 is not in the rc; add it to a --group (e.g. EVIDENCE) to color it")

    def test_legacy_options(self):
        for opt in (["--check"], ["--verify", "s.rc"]):
            self.expect(["--seen", SEEN, "-o", tmp("x")] + opt, 1,
                        "fsdbrc: error: fsdbrc only writes the rc; it never starts Verdi")
        for opt in ("--kdb", "--tb", "--vif", "--dut"):
            self.expect(["--seen", SEEN, "-o", tmp("x"), opt, "v"], 1,
                        "fsdbrc: error: %s is not needed: fsdbrc reads fsdbq output only" % opt)
        self.expect([FSDB_FIX, "--seen", SEEN, "-o", tmp("x")], 0, "# note: the FSDB comes from the --seen files")
        self.expect(["/x/other.fsdb", "--seen", SEEN, "-o", tmp("x")], 1,
                    "fsdbrc: error: FSDB /x/other.fsdb differs from the --seen files' %s" % FSDB_FIX)

    def test_log_not_read(self):
        d = os.path.join(TMP, "logrun")
        os.makedirs(d)
        args = ["--seen", SEEN2, "--log", "run.log", "-o", d + "/s.rc"]
        err = self.expect(args, 1, "fsdbrc: error: fsdbrc reads no log: give the first error as --marker <T>:first_error",
                          env={"FSDBRC_PROG": "fsdbrc"})
        tries = [ln[5:] for ln in err.splitlines() if ln.startswith("try: ")]
        self.assertEqual(tries, ["fsdbrc --seen %s -o %s/s.rc" % (SEEN2, d)])
        c, out, e = run(tries[0].split()[1:])
        self.assertEqual(c, 0, e)

    def test_cannot_write(self):
        c, out, err = run(["--seen", SEEN, "-o", "/nonexistent/dir/s.rc"])
        self.assertEqual(c, 1)
        self.assertTrue(err.startswith("fsdbrc: error: cannot write /nonexistent/dir/s.rc: "), err)

    def test_unverified(self):
        self.expect(["--seen", SEEN, "--group", "EV=fixture.cnt,fixture.nosuch", "-o", tmp("u")], 0,
                    "unverified\tfixture.nosuch")

    def test_old_range_high_first_refused(self):  # a positive A-B that is really a range
        err = self.expect(["--seen", SEEN2, "--note", "2095000ps-1925000ps@tb_top.dut.out_data", "x", "-o", tmp("s")], 1,
                          "fsdbrc: error: note 1: 2095000ps-1925000ps looks like an old T1-T2 range: write "
                          "1925000ps..2095000ps for a range, or one time")
        self.assertIn("try: fsdbrc --seen %s --note 1925000ps..2095000ps@tb_top.dut.out_data x -o %s" % (SEEN2, tmp("s")),
                      err.splitlines())

    def test_small_offset_accepted(self):
        c, out, err = run(["--seen", SEEN2, "--note", "2095000ps-1ps", "x", "-o", tmp("s")])
        self.assertEqual(c, 0, err)
        self.assertNotIn("# note: note 1", out)

    def test_added_anchor_needs_input(self):
        self.expect(["--seen", SEEN, "--group", CHAIN, "--note", "70ns@fixture.cnt", "x", "-o", tmp("a")], 0, "notes\t1")
        self.expect(["--seen", SEEN, "--group", CHAIN, "--note", "70ns@fixture.nope", "x", "-o", tmp("a")], 1,
                    "fsdbrc: error: note 1: no signal or group 'fixture.nope'; groups: CLK_RST | CHAIN")

    def test_internal_error_one_line(self):
        c, out, err = run(["--seen", SEEN, "-o", tmp("x")], env={"FSDBRC_FAULT": "internal"})
        self.assertEqual((c, err), (4, "fsdbrc: internal error: RuntimeError: fault injected\n"))


class TestReviewFixes(unittest.TestCase):
    def test_bare_marker_time_gets_try(self):  # the old rc took bare ticks; offer the times inside the dump
        c, out, err = run(["--seen", SEEN2, "--marker", "2095000:first_error", "-o", tmp("m7")])
        self.assertEqual(c, 1, err)
        self.assertIn("fsdbrc: error: --marker 2095000:first_error: bad time '2095000': give a unit", err.splitlines())
        self.assertIn("try: %s --seen %s --marker 2095000ps:first_error -o %s" % (fsdbrc_prog(), SEEN2, tmp("m7")),
                      err.splitlines())

    def test_bare_note_time_gets_try(self):
        c, out, err = run(["--seen", SEEN2, "--note", "2095@tb_top.dut.out_data", "x", "-o", tmp("m7n")])
        self.assertEqual(c, 1, err)
        tries = [ln for ln in err.splitlines() if ln.startswith("try: ")]
        self.assertEqual(len(tries), 2, err)  # 2095ns and 2095ps both lie in the dump
        self.assertIn("--note 2095ns@tb_top.dut.out_data x", tries[0])
        self.assertIn("--note 2095ps@tb_top.dut.out_data x", tries[1])

    def test_unknown_seen_width_keeps_known_width(self):  # a sigs-like --seen row never hides the bus
        seen = write("m9_seen.tsv", "signal\tkind\ntb_top.dut.out_data\twire\n")
        text = rc_of(["--seen", seen, "--seen", SEEN2, "--group", "E=tb_top.dut.out_data"])
        self.assertTrue(re.search(r"^addSignal .*-UNSIGNED -HEX /tb_top/dut/out_data$", text, re.M), text)


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
