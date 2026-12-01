import unittest

from helpers import Work, run

from test_lint_s1 import ROWS, SECTIONS

SMAP = [
    dict(Concept="req", Scope="mini_hub", Signal="req[1:0]", Width="2", Align="same", Evidence="mini_hub.sv:4",
         Confidence="certain"),
    dict(Concept="gnt", Scope="mini_hub", Signal="gnt", Width="2", Align="same", Evidence="mini_hub.sv:7",
         Confidence="certain"),
]


class LintS2(unittest.TestCase):
    def setUp(self):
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
        self.tamper("signal_map", "mini_hub.sv:4", "mini_hub.sv")
        self.assertHas("ERROR", "s2/bad-evidence")

    def test_bad_evidence_missing_file(self):
        self.tamper("signal_map", "mini_hub.sv:4", "nofile.sv:4")
        self.assertHas("ERROR", "s2/bad-evidence")

    def test_bad_evidence_line_out_of_range(self):
        self.tamper("signal_map", "mini_hub.sv:4", "mini_hub.sv:999")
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


if __name__ == "__main__":
    unittest.main()
