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

    def test_note_writes_marker_at_point(self):
        rc = rc_of(CASES["basic"] + ["--note", "60ns@CHAIN", "point note",
                                      "--note", "40ns..90ns", "range note"])
        self.assertEqual(re.findall(r"(?m)^userMarker (\d+) (\S+) (\S+)", rc),
                         [("100000", "first_error", "ID_YELLOW5"),
                          ("55000", "divergence", "ID_RED5"),
                          ("40000", "note@40000ps", "ID_ORANGE5"),
                          ("60000", "note@60000ps", "ID_ORANGE5"),
                          ("90000", "note@90000ps", "ID_ORANGE5")])
        rc = rc_of(CASES["basic"] + ["--note", "55ns", "same time"])
        self.assertEqual(re.findall(r"(?m)^userMarker (\d+) (\S+)", rc),
                         [("100000", "first_error"), ("55000", "divergence")])
        code, out, err = run(CASES["basic"] + ["--max-markers", "1", "--marker", "60ns:a",
                                               "--marker", "70ns:b", "--note", "80ns", "n",
                                               "-o", tmp("nm")])
        self.assertEqual(code, 0, err)
        self.assertEqual(re.findall(r"(?m)^userMarker (\d+) (\S+)", read(tmp("nm"))),
                         [("100000", "first_error"), ("80000", "note")])
        self.assertIn("markers\tfirst_error@100000ps note@80000ps", out.splitlines())


class TestStoryOptions(unittest.TestCase):
    def expect(self, args, code, line):
        c, out, err = run(args + ["-o", tmp("story_x")])
        self.assertEqual(c, code, err)
        self.assertIn(line, (err if code else out).splitlines(), err or out)
        return err

    def test_story_sections_in_order(self):
        rc = rc_of(BASE + ["--story", "STAGE1", "--story", "STAGE2",
                           "--note", "55ns@STAGE1", "stage one",
                           "--note", "70ns@STAGE2", "stage two"])
        self.assertEqual(re.findall(r'(?m)^addGroup "([^"]*)"', rc),
                         ["STAGE1", "STAGE2", "CLK_RST", "CHAIN"])
        self.assertLess(rc.index('"stage one"'), rc.index('addGroup "STAGE2"'))
        self.assertLess(rc.index('addGroup "STAGE2"'), rc.index('"stage two"'))
        self.assertIn('-legendcmt  "STAGE1"', rc)
        rc = rc_of(BASE + ["--story", "STAGE1", "--note", "55ns@STAGE1", "stage one",
                           "--note", "60ns", "unanchored"])
        self.assertEqual(re.findall(r'(?m)^addGroup "([^"]*)"', rc),
                         ["STAGE1", "BUG STORY", "CLK_RST", "CHAIN"])

    def test_story_warnings_and_conflicts(self):
        c, out, err = run(["--seen", SEEN, "--story", "EMPTY", "-o", tmp("s1")])
        self.assertEqual(c, 0, err)
        self.assertIn("# note: story section 'EMPTY' has no notes", out.splitlines())
        self.expect(["--seen", SEEN, "--story", "CLK_RST"], 1,
                    "fsdbrc: error: --story CLK_RST: CLK_RST is reserved")
        self.expect(["--seen", SEEN, "--group", "FOO=fixture.cnt", "--story", "FOO"], 1,
                    "fsdbrc: error: --story FOO conflicts with --group FOO")
        self.expect(["--seen", SEEN, "--story", "A", "--story", "A"], 1,
                    "fsdbrc: error: --story A given twice")

    def test_declared_bug_story_takes_added(self):
        rc = rc_of(["--seen", SEEN, "--story", "BUG STORY", "--note", "70ns@fixture.cnt", "added"])
        self.assertEqual(re.findall(r'(?m)^addGroup "([^"]*)"', rc),
                         ["BUG STORY", "CLK_RST"])
        self.assertRegex(rc, r'addGroup "BUG STORY"\n(?:activeDirFile[^\n]*\n)?addSignal .*/fixture/cnt\nCMT_NODE_BEGIN')

    def test_multiple_anchors(self):
        rc = rc_of(["--seen", SEEN, "--group", "CHAIN=fixture.p3,fixture.p2", "--group", "EVID=fixture.p2",
                    "--note", "55ns@fixture.p2@EVID", "shared note"])
        self.assertEqual(rc.count('"shared note"'), 2)
        self.assertEqual(rc.count("-legendcmt"), 2)

    def test_signal_occurrence_anchor(self):
        args = ["--seen", SEEN, "--group", "CHAIN=fixture.p3,fixture.p2", "--group", "EVID=fixture.p2"]
        rc = rc_of(args + ["--note", "55ns@fixture.p2#2", "second row"])
        pos = rc.index('"second row"')
        self.assertGreater(pos, rc.index('addGroup "EVID"'))
        self.assertLess(pos, rc.index('\n', rc.index('/fixture/p2', rc.index('addGroup "EVID"'))) + 200)
        self.expect(args + ["--note", "55ns@fixture.p2#3", "x"], 1,
                    "fsdbrc: error: note 1: fixture.p2#3: fixture.p2 appears 2 time(s) in the rc; "
                    "groups: CLK_RST | CHAIN | EVID")

    def test_note_file_tsv_json_and_sort(self):
        tsv = write("notes.tsv", "# comment\n90ns@fixture.p2\tlate note\n30ns@fixture.p2\tearly note\n")
        js = write("notes.json", '[{"where": "70ns@fixture.p2", "text": "json note"}]\n')
        args = ["--seen", SEEN, "--group", CHAIN, "--note-file", tsv, "--note-file", js, "--sort-notes"]
        rc = rc_of(args)
        self.assertLess(rc.index('"early note"'), rc.index('"json note"'))
        self.assertLess(rc.index('"json note"'), rc.index('"late note"'))
        rc2 = rc_of(["--seen", SEEN, "--group", CHAIN, "--note-file", tsv])
        self.assertLess(rc2.index('"late note"'), rc2.index('"early note"'))
        bad = write("bad.tsv", "no tab here\n")
        self.expect(["--seen", SEEN, "--note-file", bad], 1,
                    "fsdbrc: error: %s line 1: expected WHERE<TAB>TEXT" % bad)

    def test_view_cursor_and_no_at_view(self):
        rc = rc_of(CASES["basic"] + ["--view", "50ns..60ns", "--cursor", "80ns"])
        self.assertIn("zoom 50000.000000 60000.000000\n", rc)
        self.assertIn("cursor 80000.000000\n", rc)
        rc = rc_of(["--seen", SEEN, "--note", "30ns", "note only", "--no-at-view"])
        self.assertIn("zoom 28400.000000 31600.000000\n", rc)
        self.expect(CASES["basic"] + ["--view", "60ns..50ns"], 1,
                    "fsdbrc: error: --view: range end must be after its start")

    def test_marker_limits_and_colors(self):
        c, out, err = run(CASES["basic"] + ["--marker", "60ns:a", "--marker", "70ns:b", "--marker", "80ns:c",
                                             "--max-markers", "4", "--marker-color", "first_error=cyan",
                                             "--marker-color", "divergence=green", "-o", tmp("mk")])
        self.assertEqual(c, 0, err)
        self.assertIn("# note: 5 markers given, kept 4; dropped: c@80000ps", out.splitlines())
        rc = read(tmp("mk"))
        self.assertIn("userMarker 100000 first_error ID_CYAN5 long_dashed", rc)
        self.assertIn("userMarker 55000 divergence ID_GREEN5 long_dashed", rc)
        self.assertIn("userMarker 60000 a ID_YELLOW5 long_dashed", rc)
        self.expect(["--seen", SEEN, "--marker-color", "first_error=pink", "--note", "55ns", "x"], 1,
                    "fsdbrc: error: bad --marker-color COLOR 'pink' (use red|orange|yellow|green|cyan|blue|purple|gray or ID_...)")
        c, out, err = run(CASES["basic"] + ["--marker", "60ns:a", "--marker-style", "first_error=solid",
                                             "--marker-style", "divergence=dash_dot_l", "--marker-style", "a=short_dashed",
                                             "-o", tmp("ms")])
        self.assertEqual(c, 0, err)
        rc = read(tmp("ms"))
        self.assertIn("userMarker 100000 first_error ID_YELLOW5 solid", rc)
        self.assertIn("userMarker 55000 divergence ID_RED5 dash_dot_l", rc)
        self.assertIn("userMarker 60000 a ID_YELLOW5 short_dashed", rc)
        self.expect(["--seen", SEEN, "--marker-style", "first_error", "--note", "55ns", "x"], 1,
                    "fsdbrc: error: bad --marker-style 'first_error' (use LABEL=STYLE)")
        self.expect(["--seen", SEEN, "--marker-style", "first_error=so lid", "--note", "55ns", "x"], 1,
                    "fsdbrc: error: bad --marker-style STYLE 'so lid' (a Verdi line style such as solid, long_dashed, short_dashed, dash_dot_l, dot_dashed)")
        self.expect(["--seen", SEEN, "--marker-style", "=solid", "--note", "55ns", "x"], 1,
                    "fsdbrc: error: bad --marker-style '=solid' (empty label)")
        self.expect(["--seen", SEEN, "--max-markers", "0", "--note", "55ns", "x"], 1,
                    "fsdbrc: error: --max-markers must be 1 or more")

    def test_note_marker_style(self):
        rc = rc_of(["--seen", SEEN, "--note", "55ns", "x", "--marker-style", "note=solid"])
        self.assertIn("userMarker 55000 note ID_ORANGE5 solid", rc)
        rc = rc_of(["--seen", SEEN, "--note", "30ns..90ns", "x", "--marker-style", "note=solid",
                    "--marker-style", "first_error=short_dashed"])
        self.assertIn("userMarker 30000 note@30000ps ID_ORANGE5 solid", rc)
        self.assertIn("userMarker 90000 note@90000ps ID_ORANGE5 solid", rc)
        rc = rc_of(CASES["basic"] + ["--marker-style", "first_error=short_dashed"])
        self.assertIn("userMarker 100000 first_error ID_YELLOW5 short_dashed", rc)

    def test_duplicate_marker_labels_get_unique_names(self):
        rc = rc_of(CASES["basic"] + ["--max-markers", "4", "--marker", "60ns:a", "--marker", "70ns:a",
                                      "--marker-style", "a=dotted"])
        self.assertIn("userMarker 60000 a@60000ps ID_YELLOW5 dotted", rc)
        self.assertIn("userMarker 70000 a@70000ps ID_YELLOW5 dotted", rc)
        rc = rc_of(CASES["basic"] + ["--note", "40ns", "n"])
        self.assertIn("userMarker 40000 note ID_ORANGE5 long_dashed", rc)

    def test_wave_px_and_max_height(self):
        c, out, err = run(CASES["layout"] + ["--max-height", "500", "-o", tmp("h1")])
        self.assertEqual(c, 0, err)
        self.assertIn("viewPort 0 29 1920 500 496 34", read(tmp("h1")))
        self.assertTrue(any(ln.startswith("# note: view height ") and "capped" in ln for ln in out.splitlines()))
        rc0 = rc_of(CASES["layout"] + ["--max-height", "0"])
        self.assertIn("viewPort 0 29 1920 737 496 34", rc0)
        rcw = rc_of(CASES["layout"] + ["--wave-px", "2000"])
        box = lambda t: [(int(a), int(b)) for a, b in re.findall(r'-l (\d+) -r (\d+)', t)]
        self.assertLess(box(rcw)[0][1] - box(rcw)[0][0], box(rc0)[0][1] - box(rc0)[0][0])

    def test_added_signal_hint(self):
        c, out, err = run(["--seen", SEEN, "--group", CHAIN, "--note", "70ns@fixture.cnt", "x", "-o", tmp("a")])
        self.assertEqual(c, 0, err)
        self.assertIn("# note: note: fixture.cnt is not in any group; added under BUG STORY", out.splitlines())


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
