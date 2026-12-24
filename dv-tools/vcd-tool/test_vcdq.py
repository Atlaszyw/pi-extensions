#!/usr/bin/env python3
import io
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import vcdq  # noqa: E402

SAMPLE_VCD = """\
$date
   Mon Jan 1 00:00:00 2025
$end
$version
   vcdq test generator
$end
$timescale
   1ns
$end
$scope module tb_top $end
$var wire 1 ! clk $end
$var reg 1 " rst_n $end
$var real 64 & temp $end
$var string 1 ' tag $end
$scope module dut $end
$var wire 1 ! clk $end
$var reg 8 # data [7:0] $end
$var reg 1 $ valid $end
$var reg 1 % ready $end
$var wire 4 ( asc [0:3] $end
$var reg 8 ) mem[0] [7:0] $end
$scope module sub $end
$var reg 8 * err_reg [7:0] $end
$upscope $end
$upscope $end
$upscope $end
$enddefinitions $end
#0
$dumpvars
0!
0"
b0 #
0$
0%
r25.5 &
sINIT '
b1010 (
b10101010 )
bx *
$end
#5
1!
#10
0!
1"
b101 #
1$
1%
sRUN\\040OK '
#15
1!
#20
0!
b10100101 #
0$
r26.25 &
b1111 *
#25
1!
#30
0!
1$
b1x010101 #
b11110000 )
$comment #999 ignored $end
#35
1!
#40
0!
b11110000 #
bx *
#45
1!
#50
0!
"""


def run_vcdq(argv):
    out, err = io.StringIO(), io.StringIO()
    old_out, old_err = sys.stdout, sys.stderr
    try:
        sys.stdout, sys.stderr = out, err
        rc = vcdq.main(argv)
    finally:
        sys.stdout, sys.stderr = old_out, old_err
    return rc, out.getvalue(), err.getvalue()


class TestVcdq(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vcdq_test.")
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.vcd = os.path.join(self.tmp, "sim.vcd")
        with open(self.vcd, "w") as f:
            f.write(SAMPLE_VCD)

    def test_examples_parse(self):
        for cmd, exs in vcdq.EXAMPLES.items():
            for ex in exs:
                words = shlex.split(ex)[1:]
                a = vcdq.parse_argv(words)
                self.assertEqual(a.cmd, cmd)

    def test_info(self):
        rc, out, err = run_vcdq(["info", self.vcd])
        self.assertEqual(rc, 0, err)
        lines = [ln.split("\t") for ln in out.strip().splitlines()]
        kv = dict((r[0], r[1]) for r in lines)
        self.assertEqual(kv["unit"], "1ns")
        self.assertEqual(kv["begin"], "0ns")
        self.assertEqual(kv["end"], "50ns")
        self.assertEqual(kv["top"], "tb_top")

    def test_scopes(self):
        rc, out, err = run_vcdq(["scopes", self.vcd])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines()]
        self.assertEqual(rows[0], ["scope", "module"])
        self.assertEqual(rows[1:], [
            ["tb_top", "module"],
            ["tb_top.dut", "module"],
            ["tb_top.dut.sub", "module"],
        ])

        rc, out, err = run_vcdq(["scopes", self.vcd, "tb_top", "--depth", "1"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines()]
        self.assertEqual(rows[1:], [["tb_top", "module"], ["tb_top.dut", "module"]])

    def test_sigs(self):
        rc, out, err = run_vcdq(["sigs", self.vcd, "tb_top.dut"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines()]
        self.assertEqual(rows[0], ["signal", "width"])
        sigs = dict((r[0], r[1]) for r in rows[1:])
        self.assertEqual(sigs["tb_top.dut.data"], "8")
        self.assertEqual(sigs["tb_top.dut.clk"], "1")
        self.assertEqual(sigs["tb_top.dut.mem[0]"], "8")
        self.assertEqual(sigs["tb_top.dut.sub.err_reg"], "8")

        rc, out, err = run_vcdq(["sigs", self.vcd, "tb_top.dut", "--grep", "err"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines()]
        self.assertEqual(rows[1:], [["tb_top.dut.sub.err_reg", "8"]])

        rc, out, err = run_vcdq(["sigs", self.vcd, "tb_top.dut", "--re", r"(valid|ready)$"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines()]
        self.assertEqual([r[0] for r in rows[1:]], ["tb_top.dut.valid", "tb_top.dut.ready"])

        rc, out, err = run_vcdq(["sigs", self.vcd, "tb_top.dut", "--depth", "0"])
        self.assertEqual(rc, 0, err)
        self.assertNotIn("err_reg", out)

    def test_value_and_slicing_and_types(self):
        rc, out, err = run_vcdq([
            "value", self.vcd,
            "tb_top.dut.data",
            "tb_top.dut.data[7:4]",
            "tb_top.dut.data[0]",
            "tb_top.dut.asc[0:1]",
            "tb_top.dut.mem[0]",
            "tb_top.dut.mem[0][3:0]",
            "tb_top.temp",
            "tb_top.tag",
            "@20ns",
        ])
        self.assertEqual(rc, 0, err)
        data_lines = [ln for ln in out.strip().splitlines() if not ln.startswith("#")]
        rows = [ln.split("\t") for ln in data_lines]
        self.assertEqual(rows[0], ["signal", "value"])
        got = dict((r[0], r[1]) for r in rows[1:])
        self.assertEqual(got["tb_top.dut.data"], "8'ha5")
        self.assertEqual(got["tb_top.dut.data[7:4]"], "4'ha")
        self.assertEqual(got["tb_top.dut.data[0]"], "1")
        self.assertEqual(got["tb_top.dut.asc[0:1]"], "2'h2")
        self.assertEqual(got["tb_top.dut.mem[0]"], "8'haa")
        self.assertEqual(got["tb_top.dut.mem[0][3:0]"], "4'ha")
        self.assertEqual(got["tb_top.temp"], "26.25")
        self.assertEqual(got["tb_top.tag"], "RUN OK")

    def test_value_bin_and_alias_clk(self):
        rc, out, err = run_vcdq(["value", self.vcd, "tb_top.clk", "tb_top.dut.clk", "tb_top.dut.data", "@15ns", "--bin"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        got = dict((r[0], r[1]) for r in rows[1:])
        self.assertEqual(got["tb_top.clk"], "1")
        self.assertEqual(got["tb_top.dut.clk"], "1")
        self.assertEqual(got["tb_top.dut.data"], "8'b00000101")

    def test_changes_single_and_multi_and_cyc(self):
        rc, out, err = run_vcdq(["changes", self.vcd, "tb_top.dut.data", "-b", "10ns", "-e", "40ns"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows[0], ["time", "value"])
        self.assertEqual(rows[1:], [
            ["10ns", "8'h05"],
            ["20ns", "8'ha5"],
            ["30ns", "8'hx5"],
            ["40ns", "8'hf0"],
        ])

        rc, out, err = run_vcdq([
            "changes", self.vcd, "tb_top.dut.valid", "tb_top.dut.ready",
            "@25ns", "-b", "-1cyc", "-e", "+1cyc", "--clk", "tb_top.clk",
        ])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows[0], ["time", "rel", "signal", "value"])
        self.assertEqual(rows[1:], [
            ["15ns", "-1cyc", "tb_top.dut.valid", "1"],
            ["15ns", "-1cyc", "tb_top.dut.ready", "1"],
            ["20ns", "-1cyc", "tb_top.dut.valid", "0"],
            ["30ns", "0cyc", "tb_top.dut.valid", "1"],
        ])

    def test_sample_and_when_and_post(self):
        rc, out, err = run_vcdq([
            "sample", self.vcd, "--clk", "tb_top.clk",
            "tb_top.dut.valid", "tb_top.dut.data",
            "--when", "tb_top.dut.valid && tb_top.dut.ready",
        ])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows[0], ["edge", "time", "tb_top.dut.valid", "tb_top.dut.data"])
        self.assertEqual(rows[1:], [
            ["1", "15ns", "1", "8'h05"],
            ["3", "35ns", "1", "8'hx5"],
            ["4", "45ns", "1", "8'hf0"],
        ])

    def test_find_eq_and_x(self):
        rc, out, err = run_vcdq(["find", self.vcd, "tb_top.dut.data", "--eq", "8'ha5"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows, [["time", "value"], ["20ns", "8'ha5"]])

        rc, out, err = run_vcdq(["find", self.vcd, "tb_top.dut.data", "--x"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows, [["time", "value"], ["30ns", "8'hx5"]])

        rc, out, err = run_vcdq(["find", self.vcd, "tb_top.dut.sub.err_reg", "--x", "--all"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows, [["time", "value"], ["0ns", "8'hxx"], ["40ns", "8'hxx"]])

        rc, out, err = run_vcdq(["find", self.vcd, "tb_top.dut.data", "--eq", "8'hff"])
        self.assertEqual(rc, 0, err)
        self.assertIn("(none in 0ns..50ns)", out)

    def test_xscan(self):
        rc, out, err = run_vcdq(["xscan", self.vcd, "tb_top.dut", "@45ns"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows, [
            ["signal", "x_since", "rel", "value"],
            ["tb_top.dut.sub.err_reg", "40ns", "-5ns", "8'hxx"],
        ])

        rc, out, err = run_vcdq(["xscan", self.vcd, "tb_top.dut", "@35ns"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows, [
            ["signal", "x_since", "rel", "value"],
            ["tb_top.dut.data", "30ns", "-5ns", "8'hx5"],
        ])

    def test_last_activity(self):
        rc, out, err = run_vcdq(["last-activity", self.vcd, "tb_top.dut"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows[0], ["signal", "last_change", "rel", "value"])
        self.assertEqual(rows[1][0], "tb_top.dut.asc")
        self.assertEqual(rows[1][1], "0ns")
        self.assertEqual(rows[1][2], "-50ns")
        self.assertNotIn("err_reg", out)

        rc, out, err = run_vcdq(["last-activity", self.vcd, "tb_top.dut", "--rel", "none"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows[0], ["signal", "last_change", "value"])

        rc, out, err = run_vcdq(["last-activity", self.vcd, "tb_top.dut", "--recursive", "@35ns"])
        self.assertEqual(rc, 0, err)
        self.assertIn("tb_top.dut.sub.err_reg\t20ns\t-15ns\t8'h0f", out)

    def test_errors_and_exit_codes(self):
        rc, out, err = run_vcdq(["value", self.vcd, "tb_top.dut.dat", "@10ns"])
        self.assertEqual(rc, 2)
        self.assertEqual(out, "")
        self.assertIn("signal not found: tb_top.dut.dat", err)
        self.assertIn("did you mean:", err)
        self.assertIn("tb_top.dut.data", err)

        rc, out, err = run_vcdq(["value", self.vcd, "tb_top.dut.data", "@20"])
        self.assertEqual(rc, 1)
        self.assertIn("try:", err)
        self.assertIn("@20ns", err)

        rc, out, err = run_vcdq(["info", os.path.join(self.tmp, "missing.vcd")])
        self.assertEqual(rc, 1)
        self.assertIn("no such VCD", err)

        bad = os.path.join(self.tmp, "bad.vcd")
        with open(bad, "w") as f:
            f.write("not a vcd file at all\n")
        rc, out, err = run_vcdq(["info", bad])
        self.assertEqual(rc, 4)
        self.assertIn("missing $enddefinitions", err)

    def test_timescale_mult_and_inline_tokens_and_delta_cycles(self):
        vcd_path = os.path.join(self.tmp, "compact.vcd")
        with open(vcd_path, "w") as f:
            f.write(
                "$timescale 10 ps $end\n"
                "$scope module t $end\n"
                "$var wire 1 ! clk $end\n"
                "$var reg 4 \" v[3:0] $end\n"
                "$upscope $end\n"
                "$enddefinitions $end #0 0! bz \"\n"
                "#10 1! b1 \"\n"
                "#20 0! b10 \" b11 \"\n"
                "#30 1! b11 \" b1 \"\n"
            )
        rc, out, err = run_vcdq(["info", vcd_path])
        self.assertEqual(rc, 0, err)
        self.assertIn("unit\t10 ps\n", out)
        self.assertIn("end\t300ps\n", out)

        rc, out, err = run_vcdq(["changes", vcd_path, "t.v"])
        self.assertEqual(rc, 0, err)
        rows = [ln.split("\t") for ln in out.strip().splitlines() if not ln.startswith("#")]
        self.assertEqual(rows, [
            ["time", "value"],
            ["0ps", "4'hz"],
            ["100ps", "4'h1"],
            ["200ps", "4'h3"],
            ["300ps", "4'h1"],
        ])

    def test_bin_launcher(self):
        launcher = os.path.join(HERE, "..", "bin", "vcdq")
        p = subprocess.run([launcher, "info", self.vcd], stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("end\t50ns\n", p.stdout)


if __name__ == "__main__":
    unittest.main()
