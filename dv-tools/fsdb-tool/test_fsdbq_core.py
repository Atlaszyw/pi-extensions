#!/usr/bin/env python3
"""Unit tests for fsdbq_core (no pynpi): python3 -m unittest -v test_fsdbq_core
Runs locally and on THU with /usr/bin/python3 (3.6)."""
import io
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fsdbq_core as C  # noqa: E402


class TestErrors(unittest.TestCase):
    def test_exit_codes(self):
        self.assertEqual(
            (C.EXIT_OK, C.EXIT_USAGE, C.EXIT_NOT_FOUND, C.EXIT_NO_DEP, C.EXIT_ENV, C.EXIT_UNRESOLVED),
            (0, 1, 2, 3, 4, 5),
        )

    def test_format_error_try(self):
        e = C.QError(1, "bad time '@2095': give a unit", fix=("@2095", ["@2095ns", "@2095ps"]))
        self.assertEqual(
            C.format_error(e, ["value", "novas.fsdb", "tb_top.dut.out_data", "@2095"], "fsdbq"),
            "fsdbq value: error: bad time '@2095': give a unit\n"
            "try: fsdbq value novas.fsdb tb_top.dut.out_data @2095ns\n"
            "try: fsdbq value novas.fsdb tb_top.dut.out_data @2095ps\n",
        )

    def test_near_one_line_max5(self):
        e = C.QError(2, "signal not found: a.x", near=["a.%d" % i for i in range(7)])
        self.assertIn(
            "\ndid you mean: a.0 a.1 a.2 a.3 a.4\n",
            C.format_error(e, ["value", "f", "a.x", "@0"], "fsdbq"),
        )

    def test_usage_is_subcommand(self):
        out = C.format_error(C.QError(1, "x", usage=True), ["drivers", "f"], "fsdbq")
        self.assertIn("\nusage: " + C.USAGE["drivers"] + "\n", out)
        self.assertNotIn("{info", out)

    def test_prefix_without_command(self):
        out = C.format_error(C.QError(1, "unknown command valeu"), ["valeu", "f"], "fsdbq")
        self.assertTrue(out.startswith("fsdbq: error: unknown command valeu\n"), out)

    def test_try_max_two(self):
        e = C.QError(1, "x", fix=("a", ["b", "c", "d"]))
        self.assertEqual(len(C.try_lines(e, ["value", "a"], "fsdbq")), 2)

    def test_try_quotes(self):
        e = C.QError(1, "x", fix=("tb.y == 10", ["tb.y == 'h10"]))
        self.assertEqual(
            C.try_lines(e, ["sample", "f", "--when", "tb.y == 10", "tb.x[3:0]"], "/t/fsdbq"),
            ["/t/fsdbq sample f --when \"tb.y == 'h10\" 'tb.x[3:0]'"],
        )

    def test_shell_quote(self):
        self.assertEqual(C.shell_quote("tb.x"), "tb.x")
        self.assertEqual(C.shell_quote("tb.x[3:0]"), "'tb.x[3:0]'")
        self.assertEqual(C.shell_quote("a == 'h10"), "\"a == 'h10\"")
        self.assertEqual(C.shell_quote("a b"), "'a b'")
        self.assertEqual(C.shell_quote("it's $x"), "'it'\"'\"'s $x'")

    def test_unknown_option_belongs(self):
        with self.assertRaises(C.QError) as cm:
            C.parse_argv(["drivers", "f.fsdb", "a.b", "--follow", "a.c"])
        self.assertEqual((cm.exception.code, cm.exception.msg), (1, "--follow belongs to timeline"))
        self.assertTrue(cm.exception.usage)

    def test_unknown_option_near(self):
        with self.assertRaises(C.QError) as cm:
            C.parse_argv(["timeline", "f", "a", "@1ns", "--clk", "c", "--folow", "x"])
        self.assertEqual(cm.exception.msg, "unknown option --folow")
        self.assertIn("--follow", cm.exception.near)
        self.assertTrue(cm.exception.usage)

    def test_missing_positional_usage(self):
        with self.assertRaises(C.QError) as cm:
            C.parse_argv(["drivers", "f"])
        self.assertTrue(cm.exception.usage)
        self.assertEqual(cm.exception.code, 1)

    def test_unknown_command(self):
        with self.assertRaises(C.QError) as cm:
            C.parse_argv(["valeu", "f"])
        self.assertIn("value", cm.exception.near)

    def test_no_scenario_commands(self):
        # fsdbq reads signals: no valid/ready statistics, log parsing or state-machine guessing
        for argv in (["hs", "f", "--clk", "c", "--valid", "v", "--ready", "r"], ["errors", "run.log"],
                     ["state", "f", "tb.dut"]):
            with self.assertRaises(C.QError) as cm:
                C.parse_argv(argv)
            self.assertEqual((cm.exception.code, cm.exception.msg), (1, "unknown command " + argv[0]))
            for table in (C.COLS, C.USAGE, C.USES, C.EXAMPLES):
                self.assertNotIn(argv[0], table)

    def test_parse_ok(self):
        a = C.parse_argv(["drivers", "f.fsdb", "a.b", "--kdb", "k"])
        self.assertEqual((a.cmd, a.fsdb, a.kdb), ("drivers", "f.fsdb", "k"))

    def test_usage_for_every_command(self):
        sub = [a for a in C.build_parser()._actions if a.__class__.__name__ == "_SubParsersAction"][0]
        self.assertEqual(sorted(sub.choices), sorted(C.USAGE))
        for cmd, line in C.USAGE.items():
            self.assertTrue(line.startswith("fsdbq %s" % cmd), line)
            self.assertNotIn("\n", line)

    def test_head_order(self):
        C.reset_head()
        C.comment("at 5ps")
        C.note("x ignores --max")
        self.assertEqual(C.head_text(), "# note: x ignores --max\n# at 5ps\n")
        C.reset_head()
        self.assertEqual(C.head_text(), "")

    def test_notes_text_only_notes(self):
        C.reset_head()
        C.comment("at 5ps")
        C.note("class objects unavailable (x)")
        self.assertEqual(C.notes_text(), "# note: class objects unavailable (x)\n")

    def test_exit_table(self):
        t = C.render_exit_table()
        self.assertTrue(t.startswith("| Exit | Meaning | Do next |\n|---|---|---|\n"), t)
        self.assertEqual(len(t.strip().splitlines()), 7)


def run_emit(*args, **kw):
    """emit() into a StringIO swapped for sys.stdout; the text."""
    old, sys.stdout = sys.stdout, io.StringIO()
    try:
        C.emit(*args, **kw)
        return sys.stdout.getvalue()
    finally:
        sys.stdout = old


class TestCells(unittest.TestCase):
    def test_clock_fmt(self):
        self.assertEqual(C.Clock("1ps").fmt(2094999), "2094999ps")
        self.assertEqual(C.Clock("10ps").fmt(209499), "2094990ps")
        self.assertEqual(C.Clock("1ns").fmt(2095), "2095ns")

    def test_fmt_bits(self):
        for bits, radix, want in [
            ("1", "hex", "1"), ("x", "hex", "x"), ("00001001", "hex", "8'h09"), ("1001", "hex", "4'h9"),
            ("01011x10", "hex", "8'h5x"), ("01011x10", "bin", "8'b01011x10"), ("1", "bin", "1"),
            ("10111", "hex", "5'h17"), ("zzzz", "hex", "4'hz"), ("hello", "hex", "hello"),
        ]:
            self.assertEqual(C.fmt_bits(bits, radix), want, bits)

    def test_fmt_val_enum_struct(self):
        self.assertEqual(C.fmt_val(C.EVal("10", "RUN")), "2'h2(RUN)")
        self.assertEqual(C.fmt_val(C.EVal("11", "DONE"), "bin"), "2'b11(DONE)")
        self.assertEqual(C.fmt_val(C.EVal("xx", None)), "2'hx")
        pk = C.EVal("{0101,11,1}", "{,DONE,}", [("a", None), ("s", None), ("b", None)])
        self.assertEqual(C.fmt_val(pk), "{a=4'h5,s=2'h3(DONE),b=1}")
        self.assertEqual(C.fmt_val(pk, "bin"), "{a=4'b0101,s=2'b11(DONE),b=1}")
        arr = C.EVal("{00010001,00100010}", None, [("[0]", None), ("[1]", None)])
        self.assertEqual(C.fmt_val(arr), "{[0]=8'h11,[1]=8'h22}")

    def test_emit_dash_none(self):
        self.assertEqual(run_emit(["a", "b"], [["1", ""]], 0), "a\tb\n1\t-\n")
        self.assertEqual(run_emit(["a", "b"], [["1", None]], 0), "a\tb\n1\t-\n")
        self.assertEqual(run_emit(["a"], [], 0), "a\n(none)\n")
        self.assertEqual(
            run_emit(["a"], [], 0, empty=C.none_in(0, 30000, C.Clock("1ps"))),
            "a\n(none in 0ps..30000ps)\n",
        )

    def test_emit_max(self):
        self.assertEqual(
            run_emit(["a"], [[1], [2], [3]], 2), "a\n1\n2\n... 1 more (narrow with -b/-e or raise --max)\n"
        )

    def test_rel_loc(self):
        self.assertEqual(C.rel_loc("/w/c/rtl/rob.sv:41", "/w/c"), "rtl/rob.sv:41")
        self.assertEqual(
            C.rel_loc("/w/c/a.sv:27,33,/w/c/b.sv:5,...(+248)", "/w/c"), "a.sv:27,33,b.sv:5,...(+248)"
        )
        self.assertEqual(C.rel_loc("/x/a.sv:1", "/w/c"), "/x/a.sv:1")
        self.assertEqual(C.rel_loc("/w/cd/a.sv:1", "/w/c"), "/w/cd/a.sv:1")
        self.assertEqual(C.rel_loc("", "/w"), "")
        self.assertEqual(C.rel_loc("rtl/a.sv:3", "/w"), "rtl/a.sv:3")

    def test_rel_path(self):
        self.assertEqual(C.rel_path("/w/c/novas.fsdb", "/w/c"), "novas.fsdb")
        self.assertEqual(C.rel_path("/w/cd/novas.fsdb", "/w/c"), "/w/cd/novas.fsdb")
        self.assertEqual(C.rel_path("/x/n.fsdb", "/w/c"), "/x/n.fsdb")


PS, P10, FS, NS = C.Clock("1ps"), C.Clock("10ps"), C.Clock("1fs"), C.Clock("1ns")
EDGES = [5000 + 10000 * k for k in range(16)]  # fixture.clk: 5ns, 15ns, ..., 155ns


def edge(x, n):
    cand = [t for t in EDGES if t > x] if n > 0 else [t for t in reversed(EDGES) if t < x]
    if len(cand) < abs(n):
        raise C.EdgeShort(len(cand), x, n)
    return cand[abs(n) - 1]


def ev(text, clk=PS, **k):
    return C.eval_tspec(C.parse_tspec(text), clk, **k)


class TestTime(unittest.TestCase):
    def test_terms(self):
        for text, want in [
            ("2094.999ns", 2094999), ("@2094999ps", 2094999), ("2085000ps-1ps", 2084999),
            ("4165ns+30ns", 4195000), ("0", 0), ("1.5us", 1500000),
        ]:
            self.assertEqual(ev(text), want, text)

    def test_bad(self):
        for text, msg in [
            ("2095", "bad time '2095': give a unit"), ("1ps-2ps", "1ps-2ps is negative"),
            ("100ns+1cyc", "cyc needs --clk"), ("-2cyc", "-2cyc is relative: give @T"),
            ("2095xs", None), ("1cyc", None), ("0.5fs", None), ("", None), ("100ns+", None), ("100ns+5", None),
        ]:
            with self.assertRaises(C.QError) as cm:
                ev(text)
            self.assertEqual(cm.exception.code, 1, text)
            if msg:
                self.assertEqual(cm.exception.msg, msg)

    def test_cyc(self):
        for text, want in [
            ("100ns+1cyc", 105000), ("100ns-1cyc", 95000), ("105ns+1cyc", 115000), ("105ns-1cyc", 95000),
            ("105ns+1cyc-1ps", 114999), ("100ns+6cyc", 155000), ("100ns+2cyc", 115000),
        ]:
            self.assertEqual(ev(text, edge=edge), want, text)
        with self.assertRaises(C.EdgeShort):
            ev("100ns+7cyc", edge=edge)

    def test_relative(self):
        self.assertEqual(ev("-2cyc", anchor=100000, edge=edge), 85000)
        self.assertEqual(ev("+5cyc", anchor=100000, edge=edge), 145000)
        self.assertEqual(ev("-20ns", anchor=100000), 80000)
        self.assertTrue(C.parse_tspec("-20ns").rel)
        self.assertFalse(C.parse_tspec("20ns").rel)

    def test_non_integer_ticks(self):
        self.assertEqual(ev("2095000ps-1ps", P10), 209499)
        self.assertEqual(ev("2095000ps-1ps", P10, up=True), 209500)
        self.assertEqual(ev(P10.fmt(209499), P10), 209499)
        self.assertEqual(ev("1.5ps", FS), 1500)
        self.assertEqual(ev("1ps", NS), 0)
        self.assertEqual(ev("1ps", NS, up=True), 1)
        e10 = lambda x, n: {(2, 1): 3, (3, -1): 2}[(x, n)]  # 10ps dump, edges at ticks 2, 3: 25ps is tick 2.5
        self.assertEqual(ev("25ps+1cyc", P10, edge=e10), 3)
        self.assertEqual(ev("25ps-1cyc", P10, edge=e10), 2)

    def test_round_trip(self):
        for clk, t in [(PS, 2094999), (FS, 123456789), (P10, 209499), (NS, 2095)]:
            self.assertEqual(ev(clk.fmt(t), clk), t)

    def test_bounds(self):
        with self.assertRaises(C.QError) as cm:
            C.check_at(200000, 0, 160000, "@200ns", PS)
        self.assertEqual(cm.exception.msg, "@200ns = 200000ps is past end 160000ps")
        with self.assertRaises(C.QError) as cm:
            C.check_at(5, 10, 100, "@5ps", PS)
        self.assertEqual(cm.exception.msg, "@5ps = 5ps is before begin 10ps")
        C.check_at(160000, 0, 160000, "@160ns", PS)
        self.assertEqual(C.clip_window(100000, 300000, 0, 160000, PS), (100000, 160000, True))
        self.assertEqual(C.clip_window(0, 160000, 0, 160000, PS), (0, 160000, False))
        self.assertEqual(C.clip_window(0, 50, 10, 100, PS), (10, 50, True))  # a dump that starts late
        for b, e, msg in [
            (3000000, 2000000, "window begin 3000000ps is after end 2000000ps"),
            (200000, 300000, "window 200000ps..300000ps is outside the dump 0ps..160000ps"),
        ]:
            with self.assertRaises(C.QError) as cm:
                C.clip_window(b, e, 0, 160000, PS)
            self.assertEqual(cm.exception.msg, msg)

    def test_bare_fix(self):
        self.assertEqual(C.bare_fix("@100000", PS, 0, 160000), ["@100000ps"])
        self.assertEqual(C.bare_fix("@100", PS, 0, 160000), ["@100ns", "@100ps"])
        self.assertEqual(C.bare_fix("9", PS, 0, 5), ["9ns", "9ps"])

    def test_extract_at(self):
        self.assertEqual(C.extract_at(["value", "f", "a", "@100ns", "b"]), (["value", "f", "a", "b"], ["@100ns"]))
        self.assertEqual(
            C.extract_at(["changes", "f", "a", "@1us", "-b", "-2cyc", "-e", "+1cyc"])[0],
            ["changes", "f", "a", "-b=-2cyc", "-e=+1cyc"],
        )
        self.assertEqual(C.extract_at(["changes", "f", "a", "-b", "@1ns"]), (["changes", "f", "a", "-b", "@1ns"], []))

    def test_parse_at(self):
        a = C.parse_argv(["value", "f", "@100ns", "a.b"])
        self.assertEqual((a.at, a.at_token, a.items), ("@100ns", "@100ns", ["a.b"]))
        a = C.parse_argv(["value", "f", "a.b", "--at", "100ns"])
        self.assertEqual((a.at, a.at_token), ("100ns", "100ns"))
        with self.assertRaises(C.QError) as cm:
            C.parse_argv(["value", "f", "a", "@1ns", "--at", "2ns"])
        self.assertEqual(cm.exception.msg, "more than one time: @1ns 2ns")
        a = C.parse_argv(["changes", "f", "a", "@1us", "-b", "-2cyc"])
        self.assertEqual(a.b, "-2cyc")


class TestRel(unittest.TestCase):
    def test_cyc_offset(self):
        for t, want in [
            (55000, -4), (95000, 0), (100000, 0), (100003, 0), (105000, 1), (115000, 2), (25000, -7), (21000, -8),
        ]:
            self.assertEqual(C.cyc_offset(EDGES, 100000, t), want, t)

    def test_fmt_rel(self):
        self.assertEqual([C.fmt_rel("cyc", v, PS) for v in (-9, 0, 3)], ["-9cyc", "0cyc", "+3cyc"])
        self.assertEqual([C.fmt_rel("time", v, PS) for v in (-90000, 0)], ["-90000ps", "+0ps"])
        self.assertEqual(C.fmt_rel("time", -9, P10), "-90ps")

    def test_rel_pastes_back(self):  # anchor + time offset is a valid time argument
        self.assertEqual(ev("100000ps" + C.fmt_rel("time", -15000, PS)), 85000)

    def test_rel_mode(self):
        self.assertEqual(C.rel_mode(None, True, True), "cyc")
        self.assertEqual(C.rel_mode(None, True, False), "time")
        self.assertIsNone(C.rel_mode(None, False, True))
        self.assertEqual(C.rel_mode("time", True, True), "time")
        self.assertIsNone(C.rel_mode("none", True, True))
        with self.assertRaises(C.QError) as cm:
            C.rel_mode("cyc", True, False)
        self.assertEqual(cm.exception.msg, "--rel cyc needs --clk")
        C.reset_head()
        self.assertIsNone(C.rel_mode("time", False, True))
        self.assertEqual(C.head_text(), "# note: --rel needs @T; no rel column\n")

    def test_rel_option(self):
        self.assertEqual(C.parse_argv(["changes", "f", "a", "--rel", "cyc"]).rel, "cyc")
        with self.assertRaises(C.QError):
            C.parse_argv(["changes", "f", "a", "--rel", "cycles"])
        self.assertEqual(C.parse_argv(["last-activity", "f", "s", "@1ns", "--clk", "c"]).at, "@1ns")


class TestValues(unittest.TestCase):
    def test_parse_number_ok(self):
        for t, ctx, want in [
            ("16'h97d1", "eq", 0x97D1), ("'h97d1", "when", 0x97D1), ("8'd23", "eq", 23), ("4'b1101", "when", 13),
            ("0x97d1", "when", 0x97D1), ("7", "when", 7), ("0", "eq", 0), ("97d1", "eq", 0x97D1), ("5A", "eq", 0x5A),
            ("16'H97_d1", "eq", 0x97D1),
        ]:
            self.assertEqual(C.parse_number(t, ctx), want, t)
        for t in ("RUN", "2'h2(RUN)", "{a=4'h5,s=2'h3(DONE),b=1}"):
            self.assertIsNone(C.parse_number(t, "eq"), t)

    def test_parse_number_refused(self):
        for t, ctx, msg in [
            ("97d1", "when", "bare hex '97d1' in --when: write 'h97d1"),
            ("10", "eq", "ambiguous value '10': write 'h10 (hex) or 'd10 (decimal)"),
            ("10", "when", "ambiguous value '10': write 'h10 (hex) or 'd10 (decimal)"),
            ("1x", "eq", "value '1x' has x/z: use find --x"),
            ("8'h5x", "eq", "value '8'h5x' has x/z: use find --x"),
        ]:
            with self.assertRaises(C.QError) as cm:
                C.parse_number(t, ctx)
            self.assertEqual((cm.exception.code, cm.exception.msg), (1, msg), t)

    def test_eq_fix(self):
        with self.assertRaises(C.QError) as cm:
            C.parse_number("10", "eq")
        self.assertEqual(cm.exception.fix, ("10", ["'h10", "'d10"]))

    def test_when(self):
        self.assertTrue(C.When("a.b == 8'h5a").eval({"a.b": "01011010"}))
        self.assertTrue(C.When("a.b == 'd90 && !a.c").eval({"a.b": "01011010", "a.c": "0"}))
        self.assertEqual(C.When("my_sb@1.cnt == 3").names, ["my_sb@1.cnt"])
        with self.assertRaises(C.QError) as cm:
            C.When("x.y == 97d1")
        self.assertEqual(cm.exception.fix, ("x.y == 97d1", ["x.y == 'h97d1"]))
        with self.assertRaises(C.QError) as cm:
            C.When("x.y == 10")
        self.assertEqual(cm.exception.fix, ("x.y == 10", ["x.y == 'h10", "x.y == 'd10"]))



def help_text(cmd):
    """What `fsdbq <cmd> -h` prints (argparse writes it to sys.stdout, then SystemExit(0))."""
    old, sys.stdout = sys.stdout, io.StringIO()
    try:
        try:
            C.build_parser().parse_args([cmd, "-h"])
        except SystemExit:
            pass
        return sys.stdout.getvalue()
    finally:
        sys.stdout = old



class _FakeFsdb(object):
    """An FSDB from 0 to 100000 ticks, for core.times."""

    def min_time(self):
        return 0

    def max_time(self):
        return 100000


class _FakeEdges(object):
    """Rising edges at 5000, 15000, ..., 95000 ticks."""
    ticks = list(range(5000, 100000, 10000))

    def edge(self, x, n):
        ts = [t for t in self.ticks if t > x] if n > 0 else [t for t in self.ticks if t < x][::-1]
        if len(ts) < abs(n):
            raise C.EdgeShort(len(ts), x, n)
        return ts[abs(n) - 1]

    def rising(self, b, e):
        return [t for t in self.ticks if b <= t <= e]

class TestCommon(unittest.TestCase):
    def test_ignored(self):
        a = C.parse_argv(["drivers", "f", "a.b", "--clk", "c", "@1ns"])
        self.assertEqual(C.ignored(a), ["--clk", "--at"])
        self.assertEqual(C.ignored(C.parse_argv(["info", "f", "--max", "5"])), ["--max"])
        self.assertEqual(C.ignored(C.parse_argv(["changes", "f", "a", "-b", "1ns", "--rel", "time"])), [])
        self.assertEqual(C.ignored(C.parse_argv(["value", "f", "a", "@1ns", "-b=2ns"])), ["-b"])

    def test_every_fsdb_command_takes_common(self):
        for cmd in C.USES:
            argv = [cmd, "f"] + (["x"] if cmd not in ("info", "scopes") else [])
            a = C.parse_argv(argv + ["--max", "1", "--bin", "--clk", "c", "@1ns", "-b", "0", "-e", "1ns", "--rel", "time", "--kdb", "k"])
            self.assertEqual(a.cmd, cmd)

    def test_examples_parse(self):
        import shlex
        self.assertEqual(sorted(C.EXAMPLES), sorted(set(C.USAGE) - set(["rc", "objs"])))  # removed
        for cmd, exs in C.EXAMPLES.items():
            self.assertTrue(1 <= len(exs) <= 2, cmd)
            for ex in exs:
                words = shlex.split(ex)
                self.assertEqual(words[:2], ["fsdbq", cmd])
                C.parse_argv(["novas.fsdb" if w == "F" else w for w in words[1:]])

    def test_rc_migration(self):
        e = C.rc_migration(
            ["rc", "f.fsdb", "--timeline", "tl.tsv", "--clk", "c", "-o", "o/s.rc", "--check",
             "--note", "40ns-90ns@x", "t t", "--kdb", "k"], "/t/fsdbq", "/t/fsdbrc")
        self.assertEqual((e.code, e.msg), (1, "rc moved to fsdbrc (no license, no Verdi)"))
        self.assertEqual(e.tries, ["/t/fsdbrc --timeline tl.tsv -o o/s.rc --note 40ns..90ns@x 't t'"])
        e = C.rc_migration(["rc", "f.fsdb", "--timeline", "tl.tsv", "--log", "run.log", "-o", "o/s.rc"], "/t/fsdbq", "/t/fsdbrc")
        self.assertEqual(e.msg, "rc moved to fsdbrc (no license, no Verdi); it reads no log: "
                                "give the first error as --marker <T>:first_error")
        self.assertEqual(e.tries, ["/t/fsdbrc --timeline tl.tsv -o o/s.rc"])
        e = C.rc_migration(["rc", "f.fsdb", "--verify", "s.rc"], "fsdbq", "fsdbrc")
        self.assertIn("rc --verify is gone", e.msg)
        self.assertEqual(e.tries, [])

    def test_obj_migration(self):
        def mig(argv, objq="objq"):
            return C.obj_migration(C.parse_argv(argv), argv, "fsdbq", objq)

        e = mig(["objs", "u.fsdb", "--class", "my_item"])
        self.assertEqual((e.code, e.msg), (1, "class objects moved to objq (no license)"))
        self.assertEqual(e.tries, ["objq list u.fsdb --class my_item"])
        e = mig(["objs", "u.fsdb", "--grep", "env.sb", "-b", "15ns", "-e", "25ns", "--max", "5"])
        self.assertEqual(e.tries, ["objq list u.fsdb --grep env.sb -b 15ns -e 25ns --max 5"])
        e = mig(["objs", "u.fsdb", "my_sb@1", "@25000ps", "--class", "x"])
        self.assertEqual(e.tries, ["objq fields u.fsdb my_sb@1 @25000ps"])
        self.assertEqual(mig(["objs", "u.fsdb", "my_sb@1", "--at", "25ns"]).tries, ["objq fields u.fsdb my_sb@1 @25ns"])
        self.assertEqual(mig(["objs", "u.fsdb", "my_sb@1"]).tries, ["objq list u.fsdb"])  # no @T: no fields
        # value/changes/find/sample of object fields only: the same words for objq
        e = mig(["value", "u.fsdb", "my_sb@1.cnt", "@25000ps"])
        self.assertEqual((e.code, e.msg), (1, "class object fields moved to objq (no license): my_sb@1.cnt"))
        self.assertEqual(e.tries, ["objq value u.fsdb my_sb@1.cnt @25000ps"])
        e = mig(["sample", "u.fsdb", "--clk", "tb.clk", "--when", "my_sb@1.n == 3", "my_item@3.d"], "/t/objq")
        self.assertEqual(e.tries, ["/t/objq sample u.fsdb --clk tb.clk --when 'my_sb@1.n == 3' my_item@3.d"])
        self.assertEqual(mig(["find", "u.fsdb", "pa::item@1.v", "--eq", "3"]).tries, ["objq find u.fsdb pa::item@1.v --eq 3"])
        # RTL signals mixed with object fields (--clk and --when names count): two tools, no try
        for argv, obj in ((["value", "u.fsdb", "tb.a", "my_sb@1.cnt", "@1ns"], "my_sb@1.cnt"),
                          (["changes", "u.fsdb", "tb.a", "--clk", "my_sb@1.c"], "my_sb@1.c"),
                          (["sample", "u.fsdb", "--clk", "tb.clk", "--when", "my_sb@1.n == 3", "tb.d"], "my_sb@1.n")):
            e = mig(argv)
            self.assertEqual((e.code, e.msg, e.tries),
                             (1, "read RTL signals with fsdbq and class object fields with objq: " + obj, []), argv)
        # every other command reads RTL only
        for argv, obj in ((["drivers", "u.fsdb", "my_sb@1.cnt"], "my_sb@1.cnt"),
                          (["timeline", "u.fsdb", "my_sb@1.cnt", "@1ns", "--clk", "tb.clk"], "my_sb@1.cnt")):
            e = mig(argv)
            self.assertEqual((e.code, e.msg, e.tries),
                             (1, "class object field has no RTL driver: %s (objq reads class objects)" % obj, []), argv)
        self.assertTrue(mig(["drivers", "u.fsdb", "my_sb@1.cnt"]).msg.startswith("class object field has no RTL driver"))
        self.assertIsNone(mig(["value", "u.fsdb", "tb.a", "@1ns"]))
        self.assertIsNone(mig(["value", "u.fsdb", "uvm_test_top.env.sb.cnt", "@1ns"]))  # not found, with a note
        self.assertIsNone(mig(["sample", "u.fsdb", "--clk", "tb.clk", "--when", "tb.v == 'h3", "tb.d"]))
        self.assertIsNone(mig(["info", "u.fsdb"]))

    def test_obj_migration_two_objects(self):  # objq fields takes one: no try that drops one
        argv = ["objs", "u.fsdb", "a@1", "b@2", "@1ns"]
        e = C.obj_migration(C.parse_argv(argv), argv, "fsdbq", "objq")
        self.assertEqual((e.code, e.msg, e.tries), (1, "give at most one object", []))

    def _objq(self):
        here = os.path.dirname(os.path.abspath(__file__))
        for d in (here, os.path.join(here, "..", "fsdb-class-objects")):  # flat dir, or the skills
            if os.path.isfile(os.path.join(d, "objq.py")):
                sys.path.insert(0, d)
                break
        else:
            self.skipTest("objq.py not found")
        import objq
        return objq

    def assertTryRuns(self, argv, want):
        """The objq try: line for fsdbq argv is want; objq parses it and finds the
        same @T (fields, value) and -b/-e window (the rest) as fsdbq would."""
        import shlex
        objq = self._objq()
        e = C.obj_migration(C.parse_argv(argv), argv, "fsdbq", "objq")
        self.assertEqual(e.tries, [want], argv)
        q = objq.parse_argv(shlex.split(want)[1:])
        a = C.parse_argv(argv)
        clk = C.Clock("1ps")

        def at(ns):
            return C.times(_FakeFsdb(), clk, ns, _FakeEdges() if ns.clk else None, window=True)

        got, ref = at(q), at(a)
        if q.cmd in ("fields", "value"):
            self.assertEqual(got.anchor, ref.anchor, want)
        else:
            self.assertEqual((got.b, got.e), (ref.b, ref.e), want)
            if q.cmd != "list":
                self.assertEqual(got.anchor, ref.anchor, want)
        return q

    def test_obj_migration_objs_try_runs_in_objq(self):
        """objs keeps --clk, --max and --bin; list's -b/-e relative to @T become
        absolute (objq list takes no @T)."""
        for argv, want in (
            (["objs", "F", "my_sb@1", "@5ns+2cyc", "--clk", "C"], "objq fields F my_sb@1 @5ns+2cyc --clk C"),
            (["objs", "F", "--clk", "C", "-b", "+2cyc", "@5ns"], "objq list F -b 5ns+2cyc --clk C"),
            (["objs", "F", "--class", "x", "@25ns", "-b", "-1cyc", "-e=+10ns", "--clk", "C"],
             "objq list F --class x -b 25ns-1cyc -e 25ns+10ns --clk C"),
            (["objs", "F", "-b", "15ns", "-e", "+2cyc", "@5ns", "--clk", "C"],
             "objq list F -b 15ns -e 5ns+2cyc --clk C"),
            (["objs", "F", "@0", "-e", "+2cyc", "--clk", "C"], "objq list F -e 0ns+2cyc --clk C"),
            (["objs", "F", "-b", "10ns", "@30ns"], "objq list F -b 10ns"),
            (["objs", "F", "my_sb@1", "--at", "25ns", "--max", "3", "--bin", "--kdb", "k", "--rel", "cyc"],
             "objq fields F my_sb@1 @25ns --max 3 --bin"),
        ):
            self.assertTryRuns(argv, want)

    def test_obj_migration_when_names_count(self):
        """An RTL --when name with object fields is the mixed case: no try."""
        argv = ["sample", "u.fsdb", "--clk", "tb.clk", "--when", "tb.v", "my_sb@1.x"]
        e = C.obj_migration(C.parse_argv(argv), argv, "fsdbq", "objq")
        self.assertEqual((e.code, e.msg, e.tries),
                         (1, "read RTL signals with fsdbq and class object fields with objq: my_sb@1.x", []))
        # an object field as --clk, the names all object fields: objq refuses it too
        argv = ["changes", "u.fsdb", "my_sb@1.x", "--clk", "my_sb@1.c"]
        e = C.obj_migration(C.parse_argv(argv), argv, "fsdbq", "objq")
        self.assertEqual((e.code, e.msg, e.tries),
                         (1, "--clk must be an RTL clock, not a class object field: my_sb@1.c", []))

    def test_obj_migration_try_runs_in_objq(self):
        """The objq try: line runs as printed: the options the fsdbq command
        ignores (objq refuses them) and --kdb are left out."""
        objq = self._objq()
        for argv, want in (
            (["value", "u.fsdb", "my_sb@1.cnt", "@1ns", "-b", "0", "-e=1ns", "--rel", "time", "--kdb", "k",
              "--max", "3", "--bin", "--clk", "tb.clk"],
             "objq value u.fsdb my_sb@1.cnt @1ns --max 3 --bin --clk tb.clk"),
            (["changes", "u.fsdb", "my_sb@1.cnt", "-b", "-2cyc", "@5ns", "--clk", "tb.clk", "--kdb=k"],
             "objq changes u.fsdb my_sb@1.cnt -b -2cyc @5ns --clk tb.clk"),
            (["find", "u.fsdb", "my_sb@1.cnt", "--eq", "3", "--kdb", "k", "--all"],
             "objq find u.fsdb my_sb@1.cnt --eq 3 --all"),
            (["sample", "u.fsdb", "--clk", "tb.clk", "my_sb@1.cnt", "--kdb", "k", "--rel", "cyc", "@5ns"],
             "objq sample u.fsdb --clk tb.clk my_sb@1.cnt --rel cyc @5ns"),
        ):
            self.assertEqual(self.assertTryRuns(argv, want).cmd, argv[0])
            with self.assertRaises(C.QError):  # the dropped words are what objq refuses
                objq.parse_argv(argv)


    def test_help_has_examples(self):
        self.assertIn("examples:\n  fsdbq drivers F ", help_text("drivers"))


class TestClientRouting(unittest.TestCase):
    def test_license_free_commands_run_directly(self):
        """fsdbq_client runs these directly: they exit 1 before the license,
        and through the server they would start one (and its license)."""
        import fsdbq_client as Q
        for argv in (["objs", "u.fsdb"], ["value", "u.fsdb", "my_sb@1.cnt", "@1ns"],
                     ["value", "u.fsdb", "$unit::my_sb@1.cnt", "@1ns"], ["drivers", "f", "my_sb@1.x"],
                     ["sample", "f", "--clk", "c.k", "--when=pa::item@1.v == 1", "t.x"]):
            self.assertTrue(Q.license_free(argv), argv)
        for argv in (["value", "u.fsdb", "tb.a", "@1.5ns"], ["value", "f", "tb.a", "--at=@1.5ns"],
                     ["value", "f", "uvm_test_top.env.sb.cnt", "@1ns"], ["info", "f"]):
            self.assertFalse(Q.license_free(argv), argv)

    def test_fsdb_path_is_no_object_name(self):
        """An FSDB path (or any path) that looks like <name>@<n>.<x> is no class object
        field: the call goes to the server as usual."""
        import fsdbq_client as Q
        for argv in (["value", "run@1.fsdb", "tb.a", "@1ns"], ["info", "sim@2.out"],
                     ["changes", "d/run@1.x/novas.fsdb", "tb.a"],
                     ["drivers", "novas.fsdb", "tb.a", "--kdb", "o/run@1.d/simv.daidir"]):
            self.assertFalse(Q.license_free(argv), argv)
        self.assertTrue(Q.license_free(["value", "run@1.fsdb", "my_sb@1.x", "@1ns"]))

    def test_rc_runs_directly(self):
        """`fsdbq rc` exits 1 (moved to fsdbrc) before the license: no server for it."""
        import fsdbq_client as Q
        self.assertTrue(Q.license_free(["rc", "f.fsdb", "--timeline", "tl.tsv"]))


class TestReviewFixes(unittest.TestCase):
    def test_when_rejects_written_wrong(self):  # all exit 1, before any name is looked up
        for text, part in [
            ("a.b and a.c", "&& || !"), ("not a.b", "&& || !"), ("== 5", None), ("a.b && && a.c", None),
            ("(a.b && )", None), ("IDLE", "full signal path"), ("a.b == IDLE", "full signal path"),
        ]:
            with self.assertRaises(C.QError) as cm:
                C.When(text)
            self.assertEqual(cm.exception.code, 1, text)
            if part:
                self.assertIn(part, cm.exception.msg, text)
        self.assertEqual(C.When("!(a.b && a.c) || a.d == 'h3").names, ["a.b", "a.c", "a.d"])

    def test_time_is_not_a_signal(self):
        with self.assertRaises(C.QError) as cm:
            C.parse_argv(["changes", "f", "a.b", "2us"])
        self.assertEqual((cm.exception.code, cm.exception.msg), (1, "'2us' is a time, not a signal: write @2us"))
        self.assertEqual(cm.exception.fix, ("2us", ["@2us"]))
        with self.assertRaises(C.QError) as cm:
            C.parse_argv(["drivers", "f", "3x"])
        self.assertEqual(cm.exception.code, 1)
        C.parse_argv(["value", "f", "my_sb@1.cnt", "pa::item@1.v", "@1ns"])  # object names are fine

    def test_counts_not_negative(self):  # M13: a negative count printed only '... N more'
        for argv in (["changes", "f", "a.b", "--max", "-1"], ["sigs", "f", "a", "--depth", "-2"],
                     ["timeline", "f", "a.b", "@1ns", "--clk", "a.c", "--max-stages", "-1"]):
            with self.assertRaises(C.QError) as cm:
                C.parse_argv(argv)
            self.assertEqual(cm.exception.code, 1, argv)
            self.assertIn("negative", cm.exception.msg, argv)

    def test_depth_and_recursive_conflict(self):  # M13: the last one silently won
        for argv in (["last-activity", "f", "a", "--depth", "2", "--recursive"],
                     ["last-activity", "f", "a", "--recursive", "--depth=2"]):
            with self.assertRaises(C.QError) as cm:
                C.parse_argv(argv)
            self.assertEqual((cm.exception.code, cm.exception.msg),
                             (1, "give --depth N or --recursive, not both"), argv)

    def test_zero_cyc_refused(self):  # M13: +0cyc moves nowhere
        for text in ("@1ns+0cyc", "-0cyc"):
            with self.assertRaises(C.QError) as cm:
                C.parse_tspec(text)
            self.assertEqual(cm.exception.code, 1)
            self.assertIn("0cyc moves no edge", cm.exception.msg)

    def test_try_line_for_option_equals_form(self):  # M6: --at=2095 / --eq=10 got no try: line
        err = C.QError(1, "bad time '2095': give a unit", fix=("2095", ["2095ns", "2095ps"]))
        self.assertEqual(C.try_lines(err, ["value", "f", "a.b", "--at=2095"], "fsdbq"),
                         ["fsdbq value f a.b --at=2095ns", "fsdbq value f a.b --at=2095ps"])
        err = C.QError(1, "ambiguous number '10'", fix=("10", ["'h10", "'d10"]))
        self.assertEqual(C.try_lines(err, ["find", "f", "a.b", "--eq=10"], "fsdbq"),
                         ["fsdbq find f a.b \"--eq='h10\"", "fsdbq find f a.b \"--eq='d10\""])


class TestRunMain(unittest.TestCase):
    """run_main, the command runner fsdbq and objq share."""

    def run_main(self, run):
        out, err = io.StringIO(), io.StringIO()
        keep = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = out, err
        try:
            rc = C.run_main(["value", "f", "a.b"], run, "objq", {"value": "objq value FSDB NAME... @T"},
                            "/t/objq", "T_RUN_DEBUG")
        finally:
            sys.stdout, sys.stderr = keep
        return rc, out.getvalue(), err.getvalue()

    def test_ok_writes_notes_comments_then_output(self):
        def run(argv):
            sys.stdout.write("signal\tvalue\n")
            C.comment("at 1ns")
            C.note("n")
            return 0
        self.assertEqual(self.run_main(run), (0, "# note: n\n# at 1ns\nsignal\tvalue\n", ""))

    def test_qerror_writes_only_stderr(self):
        def run(argv):
            sys.stdout.write("partial\n")
            C.note("hint")
            raise C.QError(1, "bad", usage=True, fix=("a.b", ["a.c"]))
        self.assertEqual(self.run_main(run), (1, "", "objq value: error: bad\nusage: objq value FSDB NAME... @T\n"
                                                    "try: /t/objq value f a.c\n# note: hint\n"))

    def test_internal_error_one_line(self):
        def run(argv):
            sys.stdout.write("partial\n")
            raise ValueError("boom\nmore")
        os.environ.pop("T_RUN_DEBUG", None)
        self.assertEqual(self.run_main(run), (4, "", "objq value: internal error: ValueError: boom\n"))
        os.environ["T_RUN_DEBUG"] = "1"
        try:
            rc, out, err = self.run_main(run)
        finally:
            del os.environ["T_RUN_DEBUG"]
        self.assertEqual((rc, out), (4, ""))
        self.assertIn("Traceback", err)

    def test_system_exit_keeps_output(self):  # argparse -h
        def run(argv):
            sys.stdout.write("usage: x\n")
            raise SystemExit(0)
        self.assertEqual(self.run_main(run), (0, "usage: x\n", ""))

        def die(argv):
            raise SystemExit("gone")
        self.assertEqual(self.run_main(die), (1, "", "gone\n"))
        self.assertEqual(C.exit_code(SystemExit(None)), 0)


class FakeFile(object):
    def min_time(self): return 0
    def max_time(self): return 100000


class FakeEdges(object):
    E = [5000, 15000, 25000, 35000]

    def edge(self, x, n):
        if n > 0:
            after = [t for t in self.E if t > x]
            if len(after) < n: raise C.EdgeShort(len(after), x, n)
            return after[n - 1]
        before = [t for t in self.E if t < x][::-1]
        if len(before) < -n: raise C.EdgeShort(len(before), x, n)
        return before[-n - 1]

    def rising(self, b, e): return [t for t in self.E if b <= t <= e]


class TestShared(unittest.TestCase):
    """The time/window code and error formatting both tools use."""

    def test_times_cyc_anchor(self):
        clk = C.Clock("1ps")
        a = C.parse_argv(["value", "f", "tb.x", "@5000ps+2cyc", "--clk", "tb.clk"])
        self.assertEqual(C.times(FakeFile(), clk, a, FakeEdges()).anchor, 25000)

    def test_rel_cyc(self):
        clk = C.Clock("1ps")
        a = C.parse_argv(["changes", "f", "tb.x", "@25000ps", "--clk", "tb.clk", "-b", "0", "-e", "40ns"])
        r = C.Rel(clk, a, 25000, FakeEdges(), 0, 40000)
        self.assertEqual(r.tcells(5000), ["5000ps", "-2cyc"])

    def test_parse_argv_other_parser(self):
        def build(description=None):
            p = C._Parser(prog="objq"); s = p.add_subparsers(dest="cmd")
            sp = s.add_parser("value"); sp.add_argument("fsdb"); sp.add_argument("sigs", nargs="+"); sp.add_argument("--at")
            return p
        a = C.parse_argv(["value", "f", "o@1.x", "@1ns"], build=build)
        self.assertEqual((a.cmd, a.at), ("value", "@1ns"))

    def test_format_error_tool(self):
        out = C.format_error(C.QError(1, "x", usage=True), ["list", "f"], "objq", tool="objq", usage={"list": "objq list FSDB"})
        self.assertTrue(out.startswith("objq list: error: x\nusage: objq list FSDB\n"), out)


if __name__ == "__main__":
    unittest.main()
