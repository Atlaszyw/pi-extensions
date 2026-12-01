import json
import json
import pathlib
import sys
import tempfile
import unittest

from helpers import TOOL, Work, run

from test_lint_s1 import ROWS, SECTIONS
from test_lint_s2 import SMAP

sys.path.insert(0, str(TOOL.parent))
from chklib import store  # noqa: E402

CHK = "CHK_ARB_001"
MSG = "SECRET-FAIL-MSG-4711"
QUOTE = "派发只在 en=1 时进行"


class Base(unittest.TestCase):
    """chk/ lives outside the env dir: the env path must be absent from s1/s4 documents, and a chk dir inside
    the env dir would contain it as a prefix."""

    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)
        self._t = tempfile.TemporaryDirectory()
        self.addCleanup(self._t.cleanup)
        self.w.chk = pathlib.Path(self._t.name) / "chk"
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
        self.chk = str(self.w.chk)
        self.rtl = str(self.w.root / "rtl")
        self.env = str(self.w.root)

    def setcol(self, col, **vals):
        rows = store.read_table(self.chk, "checkers")
        for r in rows:
            if r["Chk_ID"] in vals:
                r[col] = vals[r["Chk_ID"]]
        store.write_table(self.chk, "checkers", rows, self.w.meta())

    def status(self, **st):
        self.setcol("Status", **st)

    def tdir(self, cid=CHK):
        p = self.w.chk / "triage" / cid
        p.mkdir(parents=True, exist_ok=True)
        return p

    def verdict(self, cid=CHK, **extra):
        data = dict(chk_id=cid, verdict="RULE_MISREAD", reason=f"reason text {MSG}", doc_quotes=[QUOTE],
                    evidence=[dict(time=100, signal="gnt", value="1", note="n")], fix_class="mapping")
        data.update(extra)
        (self.tdir(cid) / "verdict.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def disp(self, *args):
        p = Work.ok(run("dispatch", f"--dir={self.chk}", *args))
        path = pathlib.Path(p.stdout.strip().split()[-1])
        self.assertTrue(path.is_file(), p.stdout)
        return path, path.read_text(encoding="utf-8")


class S1(Base):
    def test_s1_batch_embeds_section_text_and_related(self):
        path, t = self.disp("--stage=1", "--batch=1")
        self.assertEqual(path.name, "dispatch_s1_b1.md")
        self.assertIn("extracting-checker-rules", t)
        self.assertIn("D1", t)
        self.assertIn(QUOTE, t)  # RULINGS section that mentions section 2
        self.assertIn("categories.md", t)
        self.assertIn("--set=Status=draft", t)
        self.assertIn("s1_b1_s0.md", t)
        self.assertIn(f"{TOOL} pending --dir={self.chk} --as-stage=1", t)
        self.assertIn("不要直接编辑 pending.md", t)
        self.assertNotIn("追加一行", t)
        self.assertIn("'\\''", t)  # single-quote escaping advice

    def test_s1_rule_names_pending_and_dispositions(self):
        _, t = self.disp("--stage=1", "--batch=1")
        rule1 = next(l for l in t.splitlines() if l.startswith("1. 所有写入"))
        self.assertIn("add|set|delete <table>", rule1)
        self.assertNotIn("pending <table>", t)
        self.assertIn("pending", rule1)
        for f in ("--chk=", "--ref=", "--question="):
            self.assertIn(f, rule1)
        self.assertIn("Note 可选", t)
        self.assertIn("csr:<NAME>@§", t)
        for d in ("`rows`", "`none`", "`interface`"):
            self.assertIn(d, t)

    def test_s1_has_no_rtl_or_env_path(self):
        _, t = self.disp("--stage=1", "--batch=1")
        self.assertNotIn(self.rtl, t)
        self.assertNotIn(self.env, t)
        _, t = self.disp("--stage=1", "--reextract=" + CHK) if self._reextract() else (None, "")
        self.assertNotIn(self.rtl, t)
        self.assertNotIn(self.env, t)

    def _reextract(self):
        self.status(**{CHK: "reextract"})
        self.verdict()
        return True

    def test_s1_reextract_has_only_quotes(self):
        self._reextract()
        w = self.tdir() / "window.tsv"
        w.write_text("time\tgnt\n100\t1\n")
        rd = self.w.chk / "runs" / "round1"
        rd.mkdir(parents=True)
        (rd / "failures.json").write_text(json.dumps({CHK: dict(first_time=1, first_seed=1, count=1, msg=MSG)}))
        path, t = self.disp("--stage=1", f"--reextract={CHK}")
        self.assertEqual(path.name, f"dispatch_s1_re_{CHK}.md")
        self.assertIn(QUOTE, t)
        self.assertIn("prio 高者获得 grant", t)  # the row's current content
        self.assertNotIn("window.tsv", t)
        self.assertNotIn(MSG, t)
        self.assertNotIn(self.rtl, t)
        self.assertNotIn(self.env, t)
        self.assertIn("--set=Status=draft", t)

    def test_s1_reextract_category_escalation(self):
        self._reextract()
        _, t = self.disp("--stage=1", f"--reextract={CHK}")
        self.assertNotIn("除非引文表明类别本身错了", t)
        self.assertIn("永远不要改 Category", t)
        self.assertIn("类别应为 <X>（理由），需人工处理", t)
        self.assertIn("需要人工处理", t)
        self.assertIn("Status=pending", t)
        self.assertIn("Status=draft", t)

    def test_s1_reextract_needs_status(self):
        self.verdict()
        self.assertEqual(run("dispatch", f"--dir={self.chk}", "--stage=1", f"--reextract={CHK}").returncode, 2)


class S2(Base):
    def test_s2_batch_rows_and_paths(self):
        for r in ROWS:
            self.status(**{r["Chk_ID"]: "draft"})
        path, t = self.disp("--stage=2", "--batch=1")
        self.assertEqual(path.name, "dispatch_s2_b1.md")
        self.assertIn("mapping-checker-signals", t)
        for r in ROWS:
            self.assertIn(r["Chk_ID"], t)
        self.assertIn(self.rtl, t)
        self.assertIn(self.env, t)
        self.assertNotIn("analyse", t)  # analyse-tool was removed
        self.assertIn("s2_b1_CHK_ARB_001.md", t)

    def test_batches_stage2_chunks_of_15(self):
        for i in range(1, 32):
            Work.ok(self.w.add("checkers", 1, Chk_ID=f"CHK_LAT_{i:03d}", Spec_Ref="§1", Spec_Quote="x",
                               Category="LAT", Property="p", Status="draft"))
        p = Work.ok(run("batches", f"--dir={self.chk}", "--stage=2", "--json"))
        b = json.loads(p.stdout)
        self.assertEqual([len(x) for x in b], [15, 15, 1])
        self.assertEqual(self.disp("--stage=2", "--batch=3")[0].name, "dispatch_s2_b3.md")
        self.assertEqual(run("dispatch", f"--dir={self.chk}", "--stage=2", "--batch=4").returncode, 2)

    def test_batches_stage3_and_stage1(self):
        p = Work.ok(run("batches", f"--dir={self.chk}", "--stage=3", "--json"))
        self.assertEqual(json.loads(p.stdout), [[r["Chk_ID"] for r in ROWS]])
        b = json.loads(Work.ok(run("batches", f"--dir={self.chk}", "--stage=1", "--json")).stdout)
        self.assertEqual(b[0][0], "§0")
        self.assertEqual(json.loads(Work.ok(run("batches", f"--dir={self.chk}", "--stage=2", "--json")).stdout), [])

    def test_fix_rows_are_not_batched(self):
        self.status(CHK_ARB_001="fix_map", CHK_DISP_001="fix_code")
        p = Work.ok(run("batches", f"--dir={self.chk}", "--stage=3", "--json"))
        self.assertEqual(json.loads(p.stdout), [["CHK_ONCE_001", "CHK_ORD_001"]])

    def test_s2_env_only_batch(self):
        (self.w.chk / "env.toml").unlink()
        p = Work.ok(run("batches", f"--dir={self.chk}", "--stage=2", "--json"))
        self.assertEqual(json.loads(p.stdout), [[]])
        _, t = self.disp("--stage=2", "--batch=1")
        self.assertIn("no rows to map", t)
        self.assertIn("env.toml", t)

    def test_s2_fix_has_reason_and_fix_class(self):
        self.status(**{CHK: "fix_map"})
        self.verdict(verdict="DUT_CONFORMS", reason="gnt is the wrong signal", fix_class="mapping", doc_quotes=[])
        (self.tdir() / "review.json").write_text(json.dumps(dict(chk_id=CHK, result="fail", rows=[
            dict(concept="gnt", ok=False, driver="", note="REVIEW-NOTE-XYZ")])))
        path, t = self.disp("--stage=2", f"--fix={CHK}")
        self.assertEqual(path.name, f"dispatch_s2_fix_{CHK}.md")
        self.assertIn("gnt is the wrong signal", t)
        self.assertIn("mapping", t)
        self.assertIn("REVIEW-NOTE-XYZ", t)
        self.assertIn("Status=pending", t)  # mapping found correct: both sides' evidence, mapping untouched
        self.assertIn("双方证据", t)
        self.assertIn("不要为了让检查器通过而改映射", t)
        self.assertIn("设回 `mapped`", t)

    def test_s2_unique_report_paths(self):
        import re
        self.status(**{r["Chk_ID"]: "draft" for r in ROWS})

        def rpt(t):
            return re.search(r"`([^`]*/reports/[^`]+\.md)`", t).group(1)
        _, t1 = self.disp("--stage=2", "--batch=1")
        p1 = rpt(t1)
        pathlib.Path(p1).parent.mkdir(exist_ok=True)
        pathlib.Path(p1).write_text("first batch report")
        self.status(**{ROWS[0]["Chk_ID"]: "mapped"})  # batch numbers are recomputed from the remaining rows
        _, t2 = self.disp("--stage=2", "--batch=1")
        p2 = rpt(t2)
        self.assertNotEqual(p1, p2)
        self.assertIn(ROWS[0]["Chk_ID"], p1)
        self.assertIn(ROWS[1]["Chk_ID"], p2)
        # same rows again, but the report already exists: never pointed at it
        pathlib.Path(p2).write_text("x")
        _, t3 = self.disp("--stage=2", "--batch=1")
        self.assertNotIn(rpt(t3), (p1, p2))
        self.assertTrue(rpt(t3).endswith("_2.md"))


class S3(Base):
    def test_s3_pending_and_rescaffold_text(self):
        for args in (("--batch=1",), (f"--fix={CHK}",)):
            if args[0].startswith("--fix"):
                self.status(**{CHK: "fix_code"})
                self.verdict(verdict="DUT_CONFORMS", fix_class="code", doc_quotes=[])
            _, t = self.disp("--stage=3", *args)
            self.assertIn("set Status=pending", t, args)
            self.assertIn("pending --dir=", t, args)
            self.assertIn("--as-stage=3", t, args)
            self.assertIn("不要猜着实现", t, args)
            self.assertIn(f"scaffold --dir={self.chk}", t, args)
            self.assertIn("重新运行", t, args)
            self.assertLess(t.index("重新运行"), t.index(f"lint --dir={self.chk} --stage=3"), args)

    def test_s3_batch(self):
        path, t = self.disp("--stage=3", "--batch=1")
        self.assertEqual(path.name, "dispatch_s3_b1.md")
        self.assertIn("writing-behavior-checkers", t)
        self.assertIn("env.toml", t)
        self.assertIn("scaffold", t)
        self.assertIn("reference", t)
        self.assertIn("Concept", t)  # related signal_map rows
        self.assertIn("gnt", t)

    def test_s3_fix_sets_fix_scope(self):
        self.status(**{CHK: "fix_code"})
        self.verdict(verdict="DUT_CONFORMS", fix_class="code", doc_quotes=[])
        (self.tdir() / "window.tsv").write_text("time\tgnt\n")
        self.assertNotIn("fix_scope", self.w.meta())
        path, t = self.disp("--stage=3", f"--fix={CHK}")
        self.assertEqual(path.name, f"dispatch_s3_fix_{CHK}.md")
        self.assertEqual(self.w.meta()["fix_scope"], [CHK])
        self.assertIn("window.tsv", t)
        self.assertIn("fix_class", t)

    def test_s3_fix_scope_accumulates(self):
        self.status(**{CHK: "fix_code"})
        self.verdict(verdict="DUT_CONFORMS", fix_class="code", doc_quotes=[])
        (self.tdir() / "window.tsv").write_text("time\tgnt\n")
        self.disp("--stage=3", f"--fix={CHK}")
        m = self.w.meta()
        m["fix_scope"] = CHK  # old meta: a plain string counts as a 1-element list
        (self.w.chk / ".chk_meta.json").write_text(json.dumps(m))
        self.disp("--stage=3", f"--fix={CHK}")
        self.assertEqual(self.w.meta()["fix_scope"], [CHK])

    def test_s3_fix_has_own_fill_text(self):
        """R31: the fix dispatch says exactly what to do when it is not an implementation fix (pending + TODO
        stub + labelled question), instead of reusing the batch wording."""
        self.status(**{CHK: "fix_code"})
        self.verdict(verdict="DUT_CONFORMS", fix_class="code", doc_quotes=[])
        _, fix = self.disp("--stage=3", f"--fix={CHK}")
        self.status(**{CHK: "mapped"})
        _, batch = self.disp("--stage=3", "--batch=1")
        fix_only = ("需要语义修改：", "映射疑似错误：", f"// TODO(pending:{CHK})",
                    f"--key=Chk_ID={CHK} --set=Status=pending", f"--key=Chk_ID={CHK} --set=Status=generated",
                    f"pending --dir={self.chk} --as-stage=3 --chk={CHK}", "实现修复")
        for s in fix_only:
            self.assertIn(s, fix, s)
            self.assertNotIn(s, batch, s)
        self.assertLess(fix.index("// TODO(pending:"), fix.index(f"--set=Status=pending"))
        self.assertNotIn("对每一行写出 SystemVerilog 检查器", fix)
        self.assertIn("对每一行写出 SystemVerilog 检查器", batch)


class S4(Base):
    def setUp(self):
        super().setUp()
        self.status(**{CHK: "failing"})
        (self.tdir() / "package.md").write_text("# package\n")

    def test_s4_has_only_package(self):
        path, t = self.disp("--stage=4", f"--chk={CHK}")
        self.assertEqual(path.name, f"dispatch_s4_{CHK}.md")
        self.assertIn(str(self.w.chk / "triage" / CHK / "package.md"), t)
        self.assertIn(str(self.w.chk / "triage" / CHK / "verdict.json"), t)
        self.assertIn(str(TOOL), t)
        self.assertIn("verdict", t)
        self.assertIn("override_checked", t)
        self.assertIn("verdicts.md", t.split("## 写入规则")[1])
        self.assertIn("只列出小节号和标题", t.split("## 写入规则")[1])  # the title listing is allowed too
        for v in ("DUT_VIOLATES", "DUT_CONFORMS", "RULE_MISREAD", "ENV_VIOLATES_CONTRACT", "UNDECIDABLE"):
            self.assertIn(v, t)
        for bad in (self.rtl, self.env, self.env + "/checkers", "checkers/gen", str(self.w.chk / "checkers.csv"),
                    str(self.w.chk / "signal_map.csv")):
            self.assertNotIn(bad, t)
        for must in ("checkers.csv", "signal_map.csv", "RTL"):  # named only inside the prohibition
            self.assertIn(must, t)

    def test_s4_needs_package(self):
        (self.tdir() / "package.md").unlink()
        self.assertEqual(run("dispatch", f"--dir={self.chk}", "--stage=4", f"--chk={CHK}").returncode, 2)


class Pending(Base):
    def pend(self, *a, stage=1, chk=CHK, ref="§1 R1", q="是否包含 en"):
        return run("pending", f"--dir={self.chk}", f"--as-stage={stage}", f"--chk={chk}", f"--ref={ref}",
                   f"--question={q}", *a)

    def test_append_and_parse(self):
        from chklib import util
        Work.ok(self.pend())
        Work.ok(self.pend(chk="CHK_DISP_001", q="second"))
        text = (self.w.chk / "pending.md").read_text(encoding="utf-8")
        self.assertEqual(text.splitlines()[0], f"- [{CHK}] §1 R1 \u2014 是否包含 en")
        self.assertEqual(util.parse_pending(text), {CHK: ["§1 R1 \u2014 是否包含 en"],
                                                    "CHK_DISP_001": ["§1 R1 \u2014 second"]})
        Work.ok(self.pend(stage=2, chk="CHK_ONCE_001"))

    def test_stage3_pending_satisfies_lint(self):
        Work.ok(self.w.set("checkers", 3, {"Chk_ID": CHK}, Status="pending"))
        Work.ok(self.pend(stage=3, q="语义缺失，无法实现"))
        self.assertNotIn(("ERROR", "s1/pending-missing"), self.w.codes(1))

    def test_satisfies_lint(self):
        self.status(**{CHK: "pending"})
        self.assertIn(("ERROR", "s1/pending-missing"), self.w.codes(1))
        Work.ok(self.pend())
        self.assertNotIn(("ERROR", "s1/pending-missing"), self.w.codes(1))

    def test_refusals(self):
        self.assertEqual(self.pend(stage=4).returncode, 2)
        self.assertEqual(self.pend(chk="BAD").returncode, 2)
        self.assertEqual(self.pend(q="a\nb").returncode, 2)
        self.assertEqual(self.pend(ref=" ").returncode, 2)
        for bad in ("a\u2028b", "a\x0bb", "a\x0cb", "a\x85b", "a\u2029b"):
            self.assertEqual(self.pend(q=bad).returncode, 2, repr(bad))
        self.assertEqual(self.pend(ref="§1\nR1").returncode, 2)
        self.assertFalse((self.w.chk / "pending.md").exists())


class Review(Base):
    def test_review(self):
        self.status(**{CHK: "mapping_review"})
        self.verdict(verdict="DUT_VIOLATES", reason="r", override_checked=True, doc_quotes=[],
                     evidence=[dict(time=250, signal="gnt", value="0", note="EVID-NOTE")])
        m = self.w.meta()
        m["rounds"] = [{"n": 1, "sem_baseline": {}, "missing": [], "dumps": {"2": "build/chk_dump_s2.fsdb"}}]
        (self.w.chk / ".chk_meta.json").write_text(json.dumps(m))
        rd = self.w.chk / "runs" / "round1"
        rd.mkdir(parents=True)
        (rd / "failures.json").write_text(json.dumps({CHK: dict(first_time=1, first_seed=2, count=1, msg="m")}))
        path, t = self.disp("--review", f"--chk={CHK}")
        self.assertEqual(path.name, f"dispatch_review_{CHK}.md")
        self.assertIn("mapping-checker-signals", t)
        self.assertIn("EVID-NOTE", t)
        self.assertIn("chk_dump_s2.fsdb", t)
        self.assertIn(self.rtl, t)
        self.assertIn("fsdb-tool", t)
        self.assertIn("debugging-with-waveforms", t)
        self.assertNotIn("analyse", t)  # analyse-tool was removed
        self.assertIn(str(self.w.chk / "triage" / CHK / "review.json"), t)
        self.assertIn("req", t)
        self.assertIn("review_" + CHK + ".md", t)


class Common(Base):
    def forms(self):
        self.status(**{CHK: "reextract"})
        self.verdict()
        yield "--stage=1", "--batch=1"
        yield "--stage=1", f"--reextract={CHK}"
        self.status(**{CHK: "draft"})
        yield "--stage=2", "--batch=1"
        self.status(**{CHK: "fix_map"})
        yield "--stage=2", f"--fix={CHK}"
        self.status(**{CHK: "mapped"})
        yield "--stage=3", "--batch=1"
        self.status(**{CHK: "fix_code"})
        yield "--stage=3", f"--fix={CHK}"
        self.status(**{CHK: "failing"})
        (self.tdir() / "package.md").write_text("p")
        yield "--stage=4", f"--chk={CHK}"
        self.status(**{CHK: "mapping_review"})
        yield "--review", f"--chk={CHK}"

    def test_every_dispatch_has_headless_section(self):
        n = 0
        for args in self.forms():
            _, t = self.disp(*args)
            n += 1
            self.assertIn("禁止后台", t, args)
            self.assertIn("## 无人值守运行", t, args)
            for sec in ("## 任务", "## 输入", "## 你负责填写", "## 写入规则", "## 报告", "## 完成条件"):
                self.assertIn(sec, t, (args, sec))
            self.assertIn(f"python3 {TOOL} ", t, args)
            for tool in ("TodoWrite", "Task tool", "Agent tool"):
                self.assertNotIn(tool, t)
        self.assertEqual(n, 8)

    def test_report_is_explicit_deliverable(self):
        for args in self.forms():
            _, t = self.disp(*args)
            self.assertIn("明确要求的交付物", t, args)
            self.assertIn(".md 文件", t, args)

    def test_completion_conditions(self):
        for args in self.forms():
            _, t = self.disp(*args)
            if args[0] == "--stage=4":
                self.assertIn(f"verdict --dir={self.chk}", t)
            elif args[0] == "--review":
                self.assertIn(f"review --dir={self.chk}", t)
            else:
                self.assertIn(f"lint --dir={self.chk} --stage={args[0][-1]}", t)
                self.assertIn("ERROR", t)

    def test_usage_errors(self):
        for args in (("--stage=1",), ("--stage=1", "--batch=1", "--reextract=X"), ("--stage=4",), ("--review",),
                     ("--stage=2", "--reextract=X"), ("--stage=1", "--batch=0")):
            self.assertEqual(run("dispatch", f"--dir={self.chk}", *args).returncode, 2, args)


class Remap(Base):
    def remap(self, cid=CHK, concept="hq_streak", reason="need streak counter", stage=3):
        return run("remap", f"--dir={self.chk}", f"--as-stage={stage}", f"--chk={cid}",
                   f"--concept={concept}", f"--reason={reason}")

    def row(self, cid=CHK):
        return [r for r in store.read_table(self.chk, "checkers") if r["Chk_ID"] == cid][0]

    def test_round_trip(self):
        Work.ok(self.remap())
        r = self.row()
        self.assertEqual((r["Status"], r["Fix_Count"]), ("fix_map", "0"))
        rm = self.w.meta()["remaps"][CHK]
        self.assertEqual((rm["count"], rm["concept"], rm["reason"]), (1, "hq_streak", "need streak counter"))
        st = json.loads(Work.ok(run("status", f"--dir={self.chk}", "--json")).stdout)
        self.assertEqual(st["next"], "stage2")
        self.assertIn(CHK, st["fix"]["stage2"])
        path, t = self.disp("--stage=2", f"--fix={CHK}")
        self.assertIn("hq_streak", t)
        self.assertIn("need streak counter", t)
        self.assertIn("ambiguous", t)
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": CHK}, Map_Keys="req;gnt;hq_streak", Status="mapped"))
        self.assertEqual(self.row()["Status"], "mapped")
        self.assertEqual(self.row()["Fix_Count"], "0")
        _, t3 = self.disp("--stage=3", "--batch=1")
        self.assertIn(CHK, t3)

    def test_open_cleared_by_stage2_and_verdict_path_wins_later(self):
        Work.ok(self.remap())
        self.assertTrue(self.w.meta()["remaps"][CHK]["open"])
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": CHK}, Map_Keys="req;gnt;hq_streak", Status="mapped"))
        rm = self.w.meta()["remaps"][CHK]
        self.assertEqual((rm["open"], rm["count"]), (False, 1))
        # later a triage verdict sends the row to fix_map again: the verdict text, not the remap text
        self.status(**{CHK: "fix_map"})
        self.verdict(verdict="DUT_CONFORMS", reason="gnt is the wrong signal", fix_class="mapping", doc_quotes=[])
        _, t = self.disp("--stage=2", f"--fix={CHK}")
        self.assertIn("gnt is the wrong signal", t)
        self.assertNotIn("缺失的 Concept", t)

    def test_open_cleared_by_stage2_pending(self):
        Work.ok(self.remap())
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": CHK}, Status="pending"))
        self.assertFalse(self.w.meta()["remaps"][CHK]["open"])

    def test_remap_concept_checks(self):
        self.assertEqual(self.remap(concept="req").returncode, 2)  # already in Map_Keys
        for bad in ("`x`", "a;b", "a\nb", " a", "a ", "a\u2028b"):
            self.assertEqual(self.remap(concept=bad).returncode, 2, bad)
        self.assertEqual(self.row()["Status"], "mapped")

    def test_remap_allows_inner_spaces(self):
        Work.ok(self.remap(concept="CSR RATE_PERIOD"))
        self.assertEqual(self.w.meta()["remaps"][CHK]["concept"], "CSR RATE_PERIOD")

    def test_second_remap_refused(self):
        Work.ok(self.remap())
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": CHK}, Status="mapped"))
        p = self.remap(concept="other")
        self.assertEqual(p.returncode, 2)
        self.assertIn("pending", p.stderr)
        self.assertEqual(self.row()["Status"], "mapped")
        self.assertEqual(self.w.meta()["remaps"][CHK]["count"], 1)

    def test_remap_needs_mapped_stage3_and_reason(self):
        self.assertEqual(self.remap(stage=2).returncode, 2)
        self.assertEqual(self.remap(reason="  ").returncode, 2)
        self.status(**{CHK: "generated"})
        self.assertEqual(self.remap().returncode, 2)
        self.assertNotIn("remaps", self.w.meta())

    def test_set_fix_map_refused_for_stage3(self):
        p = self.w.set("checkers", 3, {"Chk_ID": CHK}, Status="fix_map")
        self.assertEqual(p.returncode, 2)
        self.assertIn("remap", p.stderr)

    def test_s3_batch_text(self):
        _, t = self.disp("--stage=3", "--batch=1")
        for s in ("remap", "每行只能 remap 一次", "set Status=pending", "TRIAGE.md", "SPEC_QUESTIONS", "参考模型",
                  "--show="):
            self.assertIn(s, t)


if __name__ == "__main__":
    unittest.main()
