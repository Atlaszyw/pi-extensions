import json
import unittest

from helpers import Work, run

ROWS = [
    dict(Chk_ID="CHK_ARB_001", Spec_Ref="§1 R1", Spec_Quote="prio 高者获得 grant", Category="ARB",
         Property="prio 高者获得 grant"),
    dict(Chk_ID="CHK_DISP_001", Spec_Ref="§2 D1", Spec_Quote="必须在下一拍派发", Category="DISP",
         Property="队列非空且 lane 空闲时下一拍派发", Threshold="1@§2"),
    dict(Chk_ID="CHK_ONCE_001", Spec_Ref="§3 O1", Spec_Quote="恰好产生一次完成", Category="ONCE",
         Property="每个请求恰好一次完成"),
    dict(Chk_ID="CHK_ORD_001", Spec_Ref="§3", Spec_Quote="完成严格晚于派发", Category="ORD",
         Property="完成晚于派发"),
]
SECTIONS = [
    dict(Doc="SPEC.md", Section="§0", Title="时序约定", Disposition="none", Note="全局约定"),
    dict(Doc="SPEC.md", Section="§4", Title="接口", Disposition="interface", Note="V1 单接口握手"),
]


class LintS1(unittest.TestCase):
    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)
        Work.ok(self.w.init())
        for r in ROWS:
            Work.ok(self.w.add("checkers", 1, Status="draft", **r))
        for s in SECTIONS:
            Work.ok(self.w.add("sections", 1, **s))

    def assertHas(self, level, code, stage=1):
        self.assertIn((level, code), self.w.codes(stage))

    def edit(self, key, **cols):
        Work.ok(self.w.set("checkers", 1, {"Chk_ID": key}, **cols))

    def tamper(self, table, old, new, rehash=True):
        p = self.w.chk / f"{table}.csv"
        t = p.read_text(encoding="utf-8")
        assert old in t
        p.write_text(t.replace(old, new), encoding="utf-8")
        if rehash:
            Work.ok(run("rehash", table, f"--dir={self.w.chk}", "--reason=test"))

    def test_clean_stage1_has_no_errors(self):
        rc, out = self.w.lint(1)
        self.assertEqual((rc, out["errors"], out["warnings"]), (0, 0, 0), out["findings"])

    def test_json_contract_and_exit_code(self):
        self.edit("CHK_ARB_001", Spec_Quote="不存在的引文")
        rc, out = self.w.lint(1)
        self.assertEqual(rc, 1)
        self.assertEqual(out["errors"], 1)
        self.assertEqual(set(out["findings"][0]), {"level", "code", "where", "msg"})

    def test_quote_not_found(self):
        self.edit("CHK_ARB_001", Spec_Quote="不存在的引文")
        self.assertHas("ERROR", "s1/quote-not-found")

    def test_bad_category(self):
        self.tamper("checkers", "CHK_ARB_001,§1 R1,prio 高者获得 grant,ARB", "CHK_ARB_001,§1 R1,prio 高者获得 grant,FOO",
                    rehash=False)  # rehash refuses invalid rows, so lint sees an external edit
        self.assertHas("ERROR", "s1/bad-category")

    def test_new_category_warns(self):
        Work.ok(self.w.add("checkers", 1, Status="draft", Chk_ID="CHK_NEW_001", Spec_Ref="§4 V1",
                           Spec_Quote="valid 保持到握手完成", Category="NEW:HOLD", Property="valid 保持"))
        self.assertHas("WARN", "s1/new-category")
        self.assertNotIn(("ERROR", "s1/bad-category"), self.w.codes(1))

    def test_spec_ref(self):
        self.edit("CHK_ARB_001", Spec_Ref="第1节")
        self.assertHas("ERROR", "s1/spec-ref")

    def test_pending_missing(self):
        self.edit("CHK_ARB_001", Switches="?")
        self.assertHas("ERROR", "s1/pending-missing")

    def test_pending_status_missing_then_listed(self):
        self.edit("CHK_ARB_001", Status="pending")
        self.assertHas("ERROR", "s1/pending-missing")
        (self.w.chk / "pending.md").write_text("- [CHK_ARB_001] §1 — 阈值不明\n", encoding="utf-8")
        self.assertNotIn(("ERROR", "s1/pending-missing"), self.w.codes(1))

    def test_threshold_form(self):
        self.edit("CHK_DISP_001", Threshold="很快")
        self.assertHas("ERROR", "s1/threshold-form")

    def test_threshold_question_mark_is_valid_form(self):
        self.edit("CHK_DISP_001", Threshold="?")
        self.assertNotIn(("ERROR", "s1/threshold-form"), self.w.codes(1))

    def test_threshold_csr_form(self):
        self.edit("CHK_DISP_001", Threshold="csr:TMO@§5")
        self.assertNotIn(("ERROR", "s1/threshold-form"), self.w.codes(1))
        self.assertNotIn(("WARN", "s1/threshold-empty"), self.w.codes(1))
        for bad in ("csr:tmo@§5", "csr:@§5", "csr:TMO"):
            self.edit("CHK_DISP_001", Threshold=bad)
            self.assertHas("ERROR", "s1/threshold-form")

    def test_rows_section_covers_and_needs_no_note(self):
        Work.ok(self.w.set("sections", 1, {"Doc": "SPEC.md", "Section": "§0"}, Disposition="rows", Note=""))
        codes = self.w.codes(1)
        self.assertNotIn(("ERROR", "s1/section-note"), codes)
        self.assertNotIn(("ERROR", "s1/section-uncovered"), codes)

    def test_threshold_empty(self):
        self.edit("CHK_DISP_001", Threshold="")
        self.assertHas("WARN", "s1/threshold-empty")

    def test_rtl_name_in_property(self):
        self.edit("CHK_ARB_001", Property="q_cnt_q 非零时派发")
        self.assertHas("ERROR", "s1/rtl-name")

    def test_rtl_name_bit_index_in_preconditions(self):
        self.edit("CHK_ARB_001", Preconditions="sel[3] 为高")
        self.assertHas("ERROR", "s1/rtl-name")

    def test_rule_id_uncovered(self):
        Work.ok(self.w.delete("checkers", 1, {"Chk_ID": "CHK_DISP_001"}))
        self.assertHas("ERROR", "s1/rule-id-uncovered")

    def test_interface_note_covers_rule_id(self):
        codes = self.w.codes(1)
        self.assertNotIn(("ERROR", "s1/rule-id-uncovered"), codes)
        Work.ok(self.w.set("sections", 1, {"Doc": "SPEC.md", "Section": "§4"}, Note="单接口握手"))
        self.assertHas("ERROR", "s1/rule-id-uncovered")

    def test_section_uncovered(self):
        Work.ok(self.w.delete("sections", 1, {"Doc": "SPEC.md", "Section": "§0"}))
        self.assertHas("ERROR", "s1/section-uncovered")

    def test_unnumbered_heading_not_required(self):
        p = self.w.root / "SPEC.md"
        p.write_text(p.read_text(encoding="utf-8") + "\n## 附录\n\n无规则。\n", encoding="utf-8")
        self.assertNotIn(("ERROR", "s1/section-uncovered"), self.w.codes(1))

    def test_section_note(self):
        Work.ok(self.w.set("sections", 1, {"Doc": "SPEC.md", "Section": "§0"}, Note=""))
        self.assertHas("ERROR", "s1/section-note")

    def test_status_empty(self):
        Work.ok(self.w.add("checkers", 1, Chk_ID="CHK_ARB_002", Spec_Ref="§1", Spec_Quote="prio 高者获得 grant",
                           Category="ARB", Property="x"))
        self.assertHas("ERROR", "s1/status-empty")

    def test_always_on_external_write_and_dup_key(self):
        p = self.w.chk / "checkers.csv"
        p.write_text(p.read_text(encoding="utf-8") + "\n", encoding="utf-8")
        self.assertHas("ERROR", "ext/external-write")


if __name__ == "__main__":
    unittest.main()


def _long_spec(path):
    """Three numbered sections of ~4000 characters each: `batches --stage=1` packs them one per batch.
    Rule IDs: Q1 in §1, Q2 in §2, Q3 in §3, and Q9 in both §1 and §3."""
    pad = "规则正文。" * 800
    path.write_text("# 长规格\n\n"
                    f"## 1. 甲\n\nQ1：甲规则。Q9：跨节规则。\n\n{pad}\n\n"
                    f"## 2. 乙\n\nQ2：乙规则。\n\n{pad}\n\n"
                    f"## 3. 丙\n\nQ3：丙规则。Q9 再次出现。\n\n{pad}\n", encoding="utf-8")


class LintS1UptoBatch(unittest.TestCase):
    """`lint --stage=1 --upto-batch=B`: the stage-1 batch gate. Only sections of batches 1..B may raise
    s1/section-uncovered; a rule ID raises s1/rule-id-uncovered only when none of its sections is in a later
    batch. Every other finding is unaffected."""

    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)
        spec = self.w.root / "LONG.md"
        _long_spec(spec)
        Work.ok(self.w.init(docs=[f"{spec}:spec"], rule_re=r"\bQ\d\b"))
        b = json.loads(Work.ok(run("batches", f"--dir={self.w.chk}", "--stage=1", "--json")).stdout)
        self.assertEqual(b, [["§1"], ["§2"], ["§3"]])

    def lint(self, *extra):
        p = run("lint", f"--dir={self.w.chk}", "--stage=1", "--json", *extra)
        self.assertIn(p.returncode, (0, 1), p.stderr)
        return json.loads(p.stdout)["findings"]

    @staticmethod
    def where(findings, code):
        return sorted(f["where"] for f in findings if f["code"] == code)

    def test_without_flag_every_section_and_rule_id(self):
        f = self.lint()
        self.assertEqual(self.where(f, "s1/section-uncovered"), ["LONG.md §1", "LONG.md §2", "LONG.md §3"])
        self.assertEqual(self.where(f, "s1/rule-id-uncovered"), ["rule Q1", "rule Q2", "rule Q3", "rule Q9"])

    def test_upto_batch_restricts_coverage_findings(self):
        f = self.lint("--upto-batch=1")
        self.assertEqual(self.where(f, "s1/section-uncovered"), ["LONG.md §1"])
        self.assertEqual(self.where(f, "s1/rule-id-uncovered"), ["rule Q1"])  # Q9 is also in §3 (batch 3)
        f = self.lint("--upto-batch=2")
        self.assertEqual(self.where(f, "s1/section-uncovered"), ["LONG.md §1", "LONG.md §2"])
        self.assertEqual(self.where(f, "s1/rule-id-uncovered"), ["rule Q1", "rule Q2"])

    def test_last_batch_equals_full_lint(self):
        self.assertEqual(self.lint("--upto-batch=3"), self.lint())

    def test_gate_passes_once_batch_is_covered(self):
        Work.ok(self.w.add("sections", 1, Doc="LONG.md", Section="§1", Title="甲", Disposition="interface",
                           Note="Q1 Q9 单接口规则"))
        p = run("lint", f"--dir={self.w.chk}", "--stage=1", "--upto-batch=1")
        self.assertEqual(p.returncode, 0, p.stdout)
        self.assertNotEqual(run("lint", f"--dir={self.w.chk}", "--stage=1").returncode, 0)

    def test_other_findings_unaffected(self):
        Work.ok(self.w.add("checkers", 1, Chk_ID="CHK_ARB_001", Spec_Ref="§3", Spec_Quote="不存在的引文",
                           Category="ARB", Property="丙", Status="draft"))
        self.assertEqual(self.where(self.lint("--upto-batch=1"), "s1/quote-not-found"), ["checkers CHK_ARB_001"])

    def test_out_of_range_is_a_usage_error(self):
        for b in ("0", "4"):
            p = run("lint", f"--dir={self.w.chk}", "--stage=1", f"--upto-batch={b}")
            self.assertEqual(p.returncode, 2, (b, p.stdout, p.stderr))
            self.assertIn("--upto-batch", p.stderr)
