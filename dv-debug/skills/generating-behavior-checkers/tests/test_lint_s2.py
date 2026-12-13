import os
import pathlib
import sys
import tempfile
import unittest

from helpers import Work, run

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from chklib import lint as _lint  # noqa: E402

from test_lint_s1 import ROWS, SECTIONS

SMAP = [
    dict(Concept="req", Scope="", Signal="req[1:0]", Width="2", Align="same", Evidence="mini_hub.sv:5",
         Confidence="certain"),
    dict(Concept="gnt", Scope="", Signal="gnt", Width="2", Align="same", Evidence="mini_hub.sv:8",
         Confidence="certain"),
]


class S2Base(unittest.TestCase):
    def setUp(self):
        cache = tempfile.TemporaryDirectory()
        self.addCleanup(cache.cleanup)
        old = os.environ.get("FSDBQ_CACHE")
        os.environ["FSDBQ_CACHE"] = cache.name
        self.addCleanup(lambda: os.environ.__setitem__("FSDBQ_CACHE", old) if old is not None
                        else os.environ.pop("FSDBQ_CACHE", None))
        self.w = Work()
        self.addCleanup(self.w.cleanup)
        Work.ok(self.w.init())
        for r in ROWS:
            Work.ok(self.w.add("checkers", 1, Status="draft", **r))
        for s in SECTIONS:
            Work.ok(self.w.add("sections", 1, **s))
        for s in SMAP:
            Work.ok(self.w.add("signal_map", 2, **s))
        for r in ROWS:
            Work.ok(self.w.set("checkers", 2, {"Chk_ID": r["Chk_ID"]}, Observability="port",
                               Map_Keys="req;gnt", Status="mapped"))
        self.w.write_env()
        self.w.set_probe("ok")

    def assertHas(self, level, code):
        self.assertIn((level, code), self.w.codes(2))

    def tamper(self, table, old, new, rehash=True):
        p = self.w.chk / f"{table}.csv"
        t = p.read_text(encoding="utf-8")
        assert old in t
        p.write_text(t.replace(old, new), encoding="utf-8")
        if rehash:
            Work.ok(run("rehash", table, f"--dir={self.w.chk}", "--reason=test"))



class LintS2(S2Base):
    def test_clean_stage2_has_no_errors(self):
        rc, out = self.w.lint(2)
        s2 = [f for f in out["findings"] if f["code"].startswith("s2/")]
        self.assertEqual(s2, [])
        self.assertEqual((rc, out["errors"], out["warnings"]), (0, 0, 0), out["findings"])

    def test_unmapped(self):
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": "CHK_ARB_001"}, Map_Keys=""))
        self.assertHas("ERROR", "s2/unmapped")

    def test_pending_exempt_from_unmapped(self):
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": "CHK_ARB_001"}, Map_Keys="", Status="pending"))
        self.assertNotIn(("ERROR", "s2/unmapped"), self.w.codes(2))

    def test_unknown_key(self):
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": "CHK_ARB_001"}, Map_Keys="req;nope"))
        self.assertHas("ERROR", "s2/unknown-key")

    def test_bad_evidence_format(self):
        self.tamper("signal_map", "mini_hub.sv:5", "mini_hub.sv")
        self.assertHas("ERROR", "s2/bad-evidence")

    def test_bad_evidence_missing_file(self):
        self.tamper("signal_map", "mini_hub.sv:5", "nofile.sv:5")
        self.assertHas("ERROR", "s2/bad-evidence")

    def test_bad_evidence_line_out_of_range(self):
        self.tamper("signal_map", "mini_hub.sv:5", "mini_hub.sv:999")
        self.assertHas("ERROR", "s2/bad-evidence")

    def test_signal_form(self):
        self.tamper("signal_map", "req[1:0]", "req[0]&req[1]", rehash=False)  # rehash itself refuses a bad Signal
        self.assertHas("ERROR", "s2/signal-form")

    def test_ambiguous_used(self):
        self.tamper("signal_map", "certain", "ambiguous")
        self.assertHas("ERROR", "s2/ambiguous-used")

    def test_ambiguous_ignored_when_pending(self):
        self.tamper("signal_map", "certain", "ambiguous")
        for r in ROWS:
            Work.ok(self.w.set("checkers", 2, {"Chk_ID": r["Chk_ID"]}, Status="pending"))
        self.assertNotIn(("ERROR", "s2/ambiguous-used"), self.w.codes(2))

    def test_inferred_internal_warns(self):
        self.tamper("signal_map", "certain", "inferred")
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": "CHK_ARB_001"}, Observability="internal"))
        self.assertHas("WARN", "s2/inferred-internal")

    def test_env_missing(self):
        (self.w.chk / "env.toml").unlink()
        self.assertHas("ERROR", "s2/env-invalid")

    def test_env_invalid_cases(self):
        for ov in (dict(build__compile="slang x.sv"), dict(build__smoke="run {SEED} {LOG}"),
                   dict(env__report="vcd"), dict(env__contract_sections=None), dict(env__clk_period_ticks=0),
                   dict(build__seeds=[]), dict(build__precheck="a.sv"), dict(build__precheck=["a.sv", ""]),
                   dict(build__precheck=[1])):
            with self.subTest(ov):
                self.w.write_env(**ov)
                self.assertHas("ERROR", "s2/env-invalid")

    def test_env_class_required_for_uvm_comp(self):
        self.assertNotIn(("ERROR", "s2/env-invalid"), self.w.codes(2))
        self.w.write_env()
        # Form is stage-3 owned, so set it through the stage-3 gate
        Work.ok(self.w.set("checkers", 3, {"Chk_ID": "CHK_ARB_001"}, Form="uvm_comp"))
        self.assertHas("ERROR", "s2/env-invalid")
        self.w.write_env(env__env_class="e", env__env_pkg="p")
        self.assertNotIn(("ERROR", "s2/env-invalid"), self.w.codes(2))

    def test_env_unprobed(self):
        self.w.set_probe("fail")
        self.assertHas("ERROR", "s2/env-unprobed")



HAVE_SLANG = os.path.isfile(_lint.find_slang())


@unittest.skipUnless(HAVE_SLANG, "slang not installed")
class LintS2Design(S2Base):
    """signal_map rows checked against the design slang builds from env.toml's compile command."""

    def smap(self, concept, **cols):
        Work.ok(self.w.set("signal_map", 2, {"Concept": concept}, **cols))

    def finding(self, code):
        return [f for f in self.w.lint(2)[1]["findings"] if f["code"] == code]

    def test_no_signal(self):
        self.smap("gnt", Signal="gnt_x")
        self.assertHas("ERROR", "s2/no-signal")

    def test_no_signal_names_the_right_scope(self):
        self.smap("gnt", Scope="u_x")
        f = self.finding("s2/no-signal")
        self.assertEqual(len(f), 1)
        self.assertIn("tb_top.u_dut.u_x.gnt", f[0]["msg"])
        self.assertIn("Scope=''", f[0]["msg"])  # where a gnt is: the DUT itself

    def test_width(self):
        self.smap("gnt", Width="3")
        f = self.finding("s2/width")
        self.assertEqual(len(f), 1)
        self.assertIn("2", f[0]["msg"])

    def test_slice_width(self):
        self.smap("req", Signal="req[1]", Width="2")
        self.assertHas("ERROR", "s2/width")
        self.smap("req", Width="1")
        self.assertNotIn(("ERROR", "s2/width"), self.w.codes(2))

    def test_evidence_unrelated(self):
        self.smap("gnt", Evidence="mini_hub.sv:4")
        self.assertHas("WARN", "s2/evidence-unrelated")

    def test_evidence_driver_line_is_related(self):
        self.smap("gnt", Evidence="mini_hub.sv:19")   # else if (req[1]) gnt = 2'b10;
        self.assertNotIn(("WARN", "s2/evidence-unrelated"), self.w.codes(2))

    def test_slang_missing_is_a_warning(self):
        os.environ["CHKGEN_SLANG"] = "/nonexistent/slang"
        self.addCleanup(os.environ.pop, "CHKGEN_SLANG", None)
        self.smap("gnt", Signal="gnt_x")
        codes = self.w.codes(2)
        self.assertIn(("WARN", "s2/slang-skipped"), codes)
        self.assertNotIn(("ERROR", "s2/no-signal"), codes)

    def test_unbuildable_compile_is_a_warning(self):
        self.w.write_env(env__dut_path="tb_top.u_nope")
        self.assertIn(("WARN", "s2/slang-skipped"), self.w.codes(2))

class WantWidth(unittest.TestCase):
    """Width a Signal must have, from the declaration slang resolved (typedefs included)."""

    def test_widths(self):
        ww = _lint._want_width
        word = dict(type="9 word_t", width=32, elem=8, unpacked="")     # byte_t [3:0]
        self.assertEqual((ww(word, None), ww(word, ("2", None)), ww(word, ("3", "2"))), ("32", "8", "16"))
        reqs = dict(type="9 req_t[3:0]", width=44, elem=11, unpacked="")
        self.assertEqual((ww(reqs, None), ww(reqs, ("1", None))), ("44", "11"))
        mem = dict(type="9 mem_t", width=8, elem=1, unpacked="x4")       # typedef logic [7:0] mem_t [4]
        self.assertEqual((ww(mem, None), ww(mem, ("2", None)), ww(mem, ("2", "1"))), ("8x4", "8", None))
        mm = dict(type="logic[7:0]$[0:1][0:3]", width=8, elem=1, unpacked="x2x4")
        self.assertEqual((ww(mm, None), ww(mm, ("1", None))), ("8x2x4", None))
        self.assertIsNone(ww(dict(type="9 cls", width=None, elem=None, unpacked=""), None))


@unittest.skipUnless(HAVE_SLANG, "slang not installed")
class LintS2DesignDoubt(S2Base):
    """When slang's design may not be the simulator's, the design checks give way to a WARN."""

    def rtl(self, name, text):
        (self.w.root / "rtl" / name).write_text(text, encoding="utf-8")

    def compile_with(self, extra_front="", extra_files=""):
        self.w.write_env(build__compile=f"/home/main/Projects/slang/build/bin/slang --top tb_top {extra_front} "
                                        f"{extra_files} rtl/mini_hub.sv tb/tb_top.sv {{CHK_F}}")

    def s2(self):
        return [(f["level"], f["code"]) for f in self.w.lint(2)[1]["findings"] if f["code"].startswith("s2/")]

    def test_package_typedef_width_is_checked(self):
        src = (self.w.root / "rtl" / "mini_hub.sv").read_text(encoding="utf-8")
        assert "  logic [2:0] q_cnt;\n" in src
        self.rtl("mini_hub.sv", src.replace("  logic [2:0] q_cnt;\n", "  hp::six_t q_six; logic [2:0] q_cnt;\n"))
        self.rtl("hp.sv", "package hp; typedef logic [5:0] six_t; endpackage\n")
        self.compile_with(extra_files="rtl/hp.sv")
        Work.ok(self.w.add("signal_map", 2, Concept="q_six", Scope="", Signal="q_six", Width="5", Align="comb",
                           Evidence="mini_hub.sv:14", Confidence="certain"))
        self.assertIn(("ERROR", "s2/width"), self.s2())
        Work.ok(self.w.set("signal_map", 2, {"Concept": "q_six"}, Width="6"))
        self.assertNotIn(("ERROR", "s2/width"), self.s2())

    def test_rtl_error_turns_checks_into_a_warning(self):
        self.rtl("bad.sv", '`include "cfg_only_on_the_farm.svh"\nmodule bad; endmodule\n')
        self.compile_with(extra_files="rtl/bad.sv")
        Work.ok(self.w.set("signal_map", 2, {"Concept": "gnt"}, Width="3"))
        got = self.s2()
        self.assertIn(("WARN", "s2/slang-skipped"), got)
        self.assertNotIn(("ERROR", "s2/width"), got)

    def test_tb_only_errors_keep_the_checks(self):
        (self.w.root / "tb" / "tb_pkg.sv").write_text("package tbp; import uvm_pkg::*; endpackage\n", encoding="utf-8")
        self.w.write_env(build__compile="/home/main/Projects/slang/build/bin/slang --top tb_top tb/tb_pkg.sv "
                                        "rtl/mini_hub.sv tb/tb_top.sv {CHK_F}")
        Work.ok(self.w.set("signal_map", 2, {"Concept": "gnt"}, Width="3"))
        self.assertIn(("ERROR", "s2/width"), self.s2())

    def test_dropped_parameter_override_turns_checks_into_a_warning(self):
        self.compile_with(extra_front="-pvalue+tb_top.u_dut.W=4")
        Work.ok(self.w.set("signal_map", 2, {"Concept": "gnt"}, Width="3"))
        got = self.s2()
        self.assertIn(("WARN", "s2/slang-skipped"), got)
        self.assertNotIn(("ERROR", "s2/width"), got)


if __name__ == "__main__":
    unittest.main()
