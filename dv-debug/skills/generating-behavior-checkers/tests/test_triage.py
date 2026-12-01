import json
import sys
import unittest

from helpers import FIXTURES, TOOL, Work, run

from test_lint_s1 import ROWS, SECTIONS
from test_lint_s2 import SMAP

sys.path.insert(0, str(TOOL.parent))
from chklib import store  # noqa: E402

CHK = "CHK_ARB_001"
FSDB = "build/chk_dump_s2.fsdb"
RULING = "派发只在 en=1 时进行"  # RULINGS.md §1: outside CHK_ARB_001's own section §1


class Base(unittest.TestCase):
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
        self.w.write_env(remote__fsdbq=str(self.w.root / "fake_fsdbq.sh"))
        self.w.set_probe("ok")
        self.round(failures={CHK: dict(first_time=25000, first_seed=2, count=3, msg="arb: bad grant")})
        self.status(**{CHK: "failing"})
        (self.w.root / "build").mkdir(exist_ok=True)
        (self.w.root / FSDB).write_text("fsdb placeholder")

    def round(self, failures, n=1):
        m = self.w.meta()
        m["rounds"] = [{"n": n, "sem_baseline": {}, "missing": []}]
        (self.w.chk / ".chk_meta.json").write_text(json.dumps(m))
        d = self.w.chk / "runs" / f"round{n}"
        d.mkdir(parents=True, exist_ok=True)
        (d / "failures.json").write_text(json.dumps(failures))

    def status(self, **st):
        self.setcol("Status", **st)

    def setcol(self, col, **vals):  # stands in for stages whose CLI path refuses rows in later statuses
        rows = store.read_table(str(self.w.chk), "checkers")
        for r in rows:
            if r["Chk_ID"] in vals:
                r[col] = vals[r["Chk_ID"]]
        store.write_table(str(self.w.chk), "checkers", rows, self.w.meta())

    def row(self, cid=CHK):
        return next(r for r in self.w.query("checkers") if r["Chk_ID"] == cid)

    def cmd(self, name, *extra, chk=CHK):
        return run(name, f"--dir={self.w.chk}", f"--chk={chk}", *extra)

    def jf(self, data, name="v.json"):
        p = self.w.root / name
        p.write_text(data if isinstance(data, str) else json.dumps(data))
        return f"--file={p}"


class Batch(Base):
    def keys(self, **m):
        self.setcol("Map_Keys", **m)

    def test_select_batch_defers_cascade(self):
        self.keys(CHK_ARB_001="q", CHK_DISP_001="q", CHK_ONCE_001="g")
        self.round({"CHK_ARB_001": dict(first_time=100, first_seed=1, count=1, msg="a"),
                    "CHK_DISP_001": dict(first_time=200, first_seed=1, count=1, msg="b"),
                    "CHK_ONCE_001": dict(first_time=150, first_seed=1, count=1, msg="c"),
                    "CHK_NOPE_999": dict(first_time=1, first_seed=1, count=1, msg="x")})
        self.status(CHK_DISP_001="failing", CHK_ONCE_001="failing")
        p = Work.ok(run("triage-batch", f"--dir={self.w.chk}", "--json"))
        self.assertEqual(json.loads(p.stdout), ["CHK_ARB_001", "CHK_ONCE_001"])

    def test_select_batch_limit_and_missing_record_last(self):
        self.keys(CHK_ARB_001="a", CHK_DISP_001="b", CHK_ONCE_001="c")
        self.round({"CHK_DISP_001": dict(first_time=200, first_seed=1, count=1, msg="b"),
                    "CHK_ONCE_001": dict(first_time=100, first_seed=1, count=1, msg="c")})
        self.status(CHK_ARB_001="failing", CHK_DISP_001="failing", CHK_ONCE_001="failing")
        p = Work.ok(run("triage-batch", f"--dir={self.w.chk}", "--json"))
        self.assertEqual(json.loads(p.stdout), ["CHK_ONCE_001", "CHK_DISP_001", "CHK_ARB_001"])
        p = Work.ok(run("triage-batch", f"--dir={self.w.chk}", "--k=2", "--json"))
        self.assertEqual(json.loads(p.stdout), ["CHK_ONCE_001", "CHK_DISP_001"])


class Window(Base):
    def test_window_builds_full_paths_and_range(self):
        Work.ok(self.cmd("window"))
        args = (self.w.root / "fsdbq_args.txt").read_text().split()
        self.assertEqual(args[:2], ["sample", FSDB])
        self.assertIn("tb_top.u_dut.mini_hub.req[1:0]", args)
        self.assertIn("tb_top.u_dut.mini_hub.gnt", args)
        self.assertEqual(args[args.index("--clk") + 1], "tb_top.clk")
        self.assertEqual(args[args.index("-b") + 1], "0")  # 25000-320000 < 0, clamped
        self.assertEqual(args[args.index("-e") + 1], "45000")
        self.assertTrue((self.w.chk / "triage" / CHK / "window.tsv").read_text().startswith("edge\ttime_ps\treq\tgnt\n"))
        self.assertEqual(self.w.meta()["rounds"][-1]["dumps"], {"2": FSDB})

    def test_window_range_for_late_failure(self):
        self.round({CHK: dict(first_time=1000000, first_seed=2, count=1, msg="m")})
        Work.ok(self.cmd("window"))
        args = (self.w.root / "fsdbq_args.txt").read_text().split()
        self.assertEqual((args[args.index("-b") + 1], args[args.index("-e") + 1]), ("680000", "1020000"))

    def test_window_empty_scope_is_omitted(self):
        Work.ok(self.w.set("signal_map", 2, {"Concept": "gnt"}, Scope=""))
        Work.ok(self.cmd("window"))
        self.assertIn("tb_top.u_dut.gnt", (self.w.root / "fsdbq_args.txt").read_text().split())

    def test_window_reruns_seed_with_dump_plusarg_once(self):
        (self.w.root / FSDB).unlink()
        self.w.write_env(remote__fsdbq=str(self.w.root / "fake_fsdbq.sh"),
                         build__smoke="echo {PLUSARGS} > plus.txt; touch build/chk_dump_s{SEED}.fsdb; cp canned/seed{SEED}.log {LOG}")
        Work.ok(self.cmd("window"))
        self.assertEqual((self.w.root / "plus.txt").read_text().strip(), f"+CHK_DUMP={FSDB}")
        self.assertEqual(len(self.w.meta()["rounds"]), 1)

    def test_window_missing_dump_after_rerun_exit_1(self):
        (self.w.root / FSDB).unlink()
        p = self.cmd("window")
        self.assertEqual(p.returncode, 1)
        self.assertIn("no dump produced", p.stderr)
        self.assertFalse((self.w.chk / "triage" / CHK / "window.tsv").exists())

    def test_window_without_failure_record_is_clean_error(self):
        self.round({})
        p = self.cmd("window")
        self.assertEqual(p.returncode, 1)
        self.assertIn("no first-failure record", p.stderr)
        self.assertNotIn("Traceback", p.stderr)


class Delete(Base):
    def test_delete_refused_with_fix_count_or_reextract(self):
        self.status(**{CHK: "reextract"})
        p = self.w.delete("checkers", 1, {"Chk_ID": CHK})
        self.assertEqual(p.returncode, 2)
        self.assertIn("use set in re-extract mode", p.stderr)
        self.status(**{CHK: "pending"})
        self.setcol("Fix_Count", **{CHK: "1"})
        self.assertEqual(self.w.delete("checkers", 1, {"Chk_ID": CHK}).returncode, 2)
        self.assertEqual(len(self.w.query("checkers", f"--where=Chk_ID={CHK}")), 1)


class Window2(Base):
    def test_window_and_package_hide_scope(self):
        Work.ok(self.cmd("window"))
        Work.ok(self.cmd("package"))
        for f in ("window.tsv", "package.md"):
            t = (self.w.chk / "triage" / CHK / f).read_text()
            self.assertNotIn("tb_top.u_dut", t)
            self.assertNotIn("mini_hub.req", t)

    def test_window_is_deleted_when_rerun_fails(self):
        Work.ok(self.cmd("window"))
        (self.w.root / FSDB).unlink()
        self.assertEqual(self.cmd("window").returncode, 1)
        self.assertFalse((self.w.chk / "triage" / CHK / "window.tsv").exists())

    def test_semicolon_keys_with_inner_space(self):
        Work.ok(self.w.add(
            "signal_map", 2, Concept="hdq 缓冲", Scope="", Signal="hdq", Width="1", Align="same", Evidence="x:1",
            Confidence="certain"))
        self.setcol("Map_Keys", **{CHK: "req ; hdq 缓冲"})
        Work.ok(self.cmd("window"))
        args = (self.w.root / "fsdbq_args.txt").read_text().split()
        self.assertIn("tb_top.u_dut.hdq", args)
        self.assertIn("hdq 缓冲", (self.w.chk / "triage" / CHK / "window.tsv").read_text())
        self.assertEqual(self.cmd("package").returncode, 0)


class Package(Base):
    def test_package_excludes_checker_and_rtl(self):
        self.setcol("Artifact", **{CHK: "checkers/gen/chk_arb.sv"})
        Work.ok(self.cmd("window"))
        self.w.write_env(remote__fsdbq=str(self.w.root / "fake_fsdbq.sh"), env__contract_sections=["§0"])
        Work.ok(self.cmd("package"))
        t = (self.w.chk / "triage" / CHK / "package.md").read_text()
        for bad in ("checkers/", "rtl/", "Artifact", "mini_hub.sv:4", "mini_hub.sv:7"):
            self.assertNotIn(bad, t)
        for good in ("prio 高者获得 grant", "arb: bad grant", "25000", "edge\ttime_ps\treq\tgnt\npos\t100\t1", "所有信号在 clk 上升沿采样",
                     str(self.w.root / "SPEC.md"), "sections --dir=", "--show=<sid>", "| req | req[1:0] | 2 | same |"):
            self.assertIn(good, t)
        self.assertLess(t.index("## Rule"), t.index("## Failure"))
        self.assertLess(t.index("## Failure"), t.index("## Signal mapping"))
        self.assertLess(t.index("## Signal value window"), t.index("## Environment contract"))
        self.assertLess(t.index("## Environment contract"), t.index("## Searchable docs"))

    def test_package_no_contract_says_none(self):
        Work.ok(self.cmd("window"))
        Work.ok(self.cmd("package"))
        self.assertIn("(none", (self.w.chk / "triage" / CHK / "package.md").read_text())

    def test_package_without_failure_record(self):
        self.round({})
        p = self.cmd("package")
        self.assertEqual(p.returncode, 1)
        self.assertIn("no first-failure record", p.stderr)


def good(**kw):
    d = dict(chk_id=CHK, verdict="DUT_CONFORMS", fix_class="code", override_checked=False,
             evidence=[dict(time=100, signal="req", value="1", note="prio ok")], reason="checker bug",
             doc_quotes=[])
    d.update(kw)
    return d


class VerdictBase(Base):
    def setUp(self):
        super().setUp()
        self.w.write_env(remote__fsdbq=str(self.w.root / "fake_fsdbq.sh"), env__contract_sections=["§0"])
        # the fake fsdbq's only window row is at 100: put the failure there so evidence can cite it
        self.round({CHK: dict(first_time=100, first_seed=2, count=3, msg="arb: bad grant")})
        Work.ok(self.cmd("window"))

    def snapshot(self):
        names = ("checkers.csv", ".chk_meta.json")
        return [(self.w.chk / n).read_bytes() for n in names], sorted(p.name for p in self.w.chk.iterdir())

    def reject(self, data, *extra):
        before = self.snapshot()
        p = self.cmd("verdict", self.jf(data), *extra)
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertEqual(self.row()["Status"], "failing")
        self.assertEqual(self.snapshot(), before)
        return p


class Verdict(VerdictBase):
    def test_verdict_rejects_malformed_json(self):
        self.reject('{"chk_id": "CHK_ARB_001", "verdict": "DUT_CONFORMS",}')

    def test_verdict_rejects_missing_file_and_non_object(self):
        self.reject("[1,2]")
        p = self.cmd("verdict", f"--file={self.w.root / 'nope.json'}")
        self.assertEqual(p.returncode, 2)

    def test_verdict_rejects_empty_evidence(self):
        self.reject(good(evidence=[]))
        self.reject(good(evidence=[dict(time="25000", signal="gnt", value="1", note="n")]))
        self.reject(good(evidence=[dict(time=1, signal="gnt", value="1")]))

    def test_verdict_rejects_wrong_chk_id(self):
        self.reject(good(chk_id="CHK_DISP_001"))

    def test_verdict_rejects_bad_fields(self):
        self.reject(good(verdict="MAYBE"))
        self.reject(good(reason="  "))
        self.reject(good(fix_class="other"))
        self.reject(good(verdict="DUT_VIOLATES", override_checked=False))

    def test_verdict_misread_requires_real_quote(self):
        self.reject(good(verdict="RULE_MISREAD", doc_quotes=[]))
        self.reject(good(verdict="RULE_MISREAD", doc_quotes=["this sentence is not in any doc"]))
        Work.ok(self.cmd("verdict", self.jf(good(verdict="RULE_MISREAD", doc_quotes=[RULING]))))
        self.assertEqual(self.row()["Status"], "reextract")

    def test_verdict_rejects_degenerate_quotes(self):
        for q in (" || ", "**", "||"):
            self.reject(good(verdict="RULE_MISREAD", doc_quotes=[q]))

    def test_stale_window_needs_no_wave(self):
        self.round({CHK: dict(first_time=25000, first_seed=2, count=3, msg="m")}, n=2)
        self.status(**{CHK: "failing"})
        self.reject(good(verdict="DUT_VIOLATES", override_checked=True))
        self.reject(good(verdict="DUT_VIOLATES", override_checked=True), "--no-wave")
        Work.ok(self.cmd("package"))
        self.assertIn("no window for this round", (self.w.chk / "triage" / CHK / "package.md").read_text())

    def test_log_entry_is_self_contained_and_round_uses_n(self):
        self.round({CHK: dict(first_time=25000, first_seed=2, count=3, msg="m")}, n=7)
        self.status(**{CHK: "failing"})
        Work.ok(self.cmd("window"))
        Work.ok(self.cmd("verdict", self.jf(good(verdict="RULE_MISREAD", doc_quotes=[RULING], fix_class="code"))))
        t = (self.w.chk / "triage_log.md").read_text()
        for x in ("RULE_MISREAD", "checker bug", "fix_class: code", f"doc_quote: {RULING}", "@100 req=1: prio ok"):
            self.assertIn(x, t)
        self.assertEqual(self.w.meta()["verdicts"][CHK][0]["round"], 7)

    def test_verdict_closes_open_remap(self):
        meta = self.w.meta()
        meta["remaps"] = {CHK: {"count": 1, "concept": "c", "reason": "r", "open": True}}
        store.save_meta(str(self.w.chk), meta)
        self.status(**{CHK: "failing"})
        Work.ok(self.cmd("verdict", self.jf(good(fix_class="mapping"))))
        self.assertFalse(self.w.meta()["remaps"][CHK]["open"])

    def test_verdict_requires_failing_row(self):
        self.status(**{CHK: "smoke_ok"})
        p = self.cmd("verdict", self.jf(good()))
        self.assertEqual(p.returncode, 2)

    def test_verdict_transitions(self):
        cases = [
            (good(verdict="DUT_VIOLATES", override_checked=True), "mapping_review", "0"),
            (good(fix_class="mapping"), "fix_map", "1"),
            (good(fix_class="code"), "fix_code", "1"),
            (good(verdict="RULE_MISREAD", doc_quotes=[RULING]), "reextract", "1"),
            (good(verdict="ENV_VIOLATES_CONTRACT", doc_quotes=["rst_n 低有效"]), "env_issue", "0"),
            (good(verdict="UNDECIDABLE", reason="spec says\nnothing"), "pending", "0"),
        ]
        for data, status, fc in cases:
            self.status(**{CHK: "failing"})
            rows = store.read_table(str(self.w.chk), "checkers")
            for r in rows:
                r["Fix_Count"] = "0"
            store.write_table(str(self.w.chk), "checkers", rows, self.w.meta())
            Work.ok(self.cmd("verdict", self.jf(data)))
            r = self.row()
            self.assertEqual((r["Status"], r["Fix_Count"]), (status, fc), data["verdict"])
        meta = self.w.meta()
        self.assertEqual(len(meta["verdicts"][CHK]), 6)
        v = meta["verdicts"][CHK][0]
        self.assertEqual((v["round"], v["verdict"], v["reason"]), (1, "DUT_VIOLATES", "checker bug"))
        self.assertIn("time", v)
        self.assertIn("UNDECIDABLE", (self.w.chk / "triage_log.md").read_text())
        pend = (self.w.chk / "pending.md").read_text()
        self.assertIn(f"- [{CHK}] §1 R1 — spec says nothing", pend)
        from chklib import util
        self.assertEqual(util.parse_pending(pend), {CHK: ["§1 R1 — spec says nothing"]})
        env = (self.w.chk / "env_issues" / f"{CHK}.md").read_text()
        self.assertIn("rst_n 低有效", env)

    def test_fix_count_limit_goes_stuck(self):
        seen = []
        for _ in range(3):
            self.status(**{CHK: "failing"})
            Work.ok(self.cmd("verdict", self.jf(good())))
            seen.append(self.row()["Status"])
        self.assertEqual(seen, ["fix_code", "fix_code", "stuck"])
        self.assertEqual(self.row()["Fix_Count"], "3")

    def test_no_wave_forbids_dut_violates(self):
        (self.w.chk / "triage" / CHK / "window.tsv").unlink()
        self.reject(good(verdict="DUT_VIOLATES", override_checked=True), "--no-wave")
        self.reject(good(verdict="UNDECIDABLE"))  # no window and no --no-wave
        Work.ok(self.cmd("verdict", self.jf(good(verdict="UNDECIDABLE")), "--no-wave"))
        self.assertEqual(self.row()["Status"], "pending")


class Grounding(VerdictBase):
    """Evidence must be cells of the window; quotes must come from the right doc sections."""

    def ev(self, time=100, signal="req", value="1"):
        return [dict(time=time, signal=signal, value=value, note="n")]

    def test_evidence_must_be_a_window_cell(self):
        for ev, msg in ((self.ev(time=25000), "time 25000 is not a row of the window"),
                        (self.ev(signal="grant"), "signal 'grant' is not a window column"),
                        (self.ev(value="0"), "does not match the window (req @ 100 = '1')")):
            self.assertIn(msg, self.reject(good(evidence=ev)).stderr)
        p = self.reject(good(evidence=self.ev() + self.ev(time=7)))
        self.assertIn("evidence[1]", p.stderr)
        self.assertNotIn("evidence[0]", p.stderr)
        Work.ok(self.cmd("verdict", self.jf(good(evidence=self.ev(value="01") + [dict(time=100, signal="req", value=1, note="n")]))))

    def test_no_wave_refused_while_the_round_has_a_window(self):
        undecidable = good(verdict="UNDECIDABLE", evidence=self.ev(time=25000, value="无窗口"))
        for v in (undecidable, good(verdict="ENV_VIOLATES_CONTRACT", doc_quotes=["rst_n 低有效"]), good()):
            p = self.reject(v, "--no-wave")
            self.assertIn("--no-wave is only for a round without a window", p.stderr)
        (self.w.chk / "triage" / CHK / "window.tsv").unlink()
        Work.ok(self.cmd("verdict", self.jf(undecidable), "--no-wave"))  # no window: evidence is not grounded
        self.assertEqual(self.row()["Status"], "pending")

    def test_violation_and_code_fix_cite_the_failure(self):
        self.round({CHK: dict(first_time=50000, first_seed=2, count=3, msg="m")})
        Work.ok(self.cmd("window"))  # the only window row (100) is far before the failure
        for v in (good(verdict="DUT_VIOLATES", override_checked=True), good(fix_class="code")):
            p = self.reject(v)
            self.assertIn("needs at least one evidence item at the failure: time in [30000, 50000]", p.stderr)
        Work.ok(self.cmd("verdict", self.jf(good(fix_class="mapping"))))  # a mapping verdict may cite anywhere
        self.assertEqual(self.row()["Status"], "fix_map")

    def test_misread_quote_from_the_rules_own_section_is_not_enough(self):
        p = self.reject(good(verdict="RULE_MISREAD", doc_quotes=["prio 高者获得"]))
        self.assertIn("outside the rule's own section §1", p.stderr)
        # a subsection of §1 is still the rule's own section
        spec = self.w.root / "SPEC.md"
        spec.write_text(spec.read_text(encoding="utf-8").replace(
            "## 2. 派发", "### 1.1 细则\n\ngrant 在请求撤销前保持不变。\n\n## 2. 派发"), encoding="utf-8")
        self.reject(good(verdict="RULE_MISREAD", doc_quotes=["grant 在请求撤销前保持不变"]))
        # a revision the row already quotes is not one it misses
        self.setcol("Spec_Quote", **{CHK: f"prio 高者获得 grant || {RULING}"})
        self.reject(good(verdict="RULE_MISREAD", doc_quotes=[RULING]))
        self.setcol("Spec_Quote", **{CHK: "prio 高者获得 grant"})
        Work.ok(self.cmd("verdict", self.jf(good(verdict="RULE_MISREAD", doc_quotes=["prio 高者获得", RULING]))))

    def test_misread_omitted_must_be_a_whole_clause(self):
        sq = "队列非空且 lane 空闲时，必须在下一拍派发（disp 拉高）"  # SPEC §2 D1, two clauses
        self.setcol("Spec_Quote", **{CHK: sq})
        self.setcol("Property", **{CHK: "队列非空时下一拍 disp 拉高"})
        self.setcol("Preconditions", **{CHK: "队列非空"})
        om = "队列非空且 lane 空闲时"
        bad = [dict(omitted="必须在", reason="漏了 必须在"),                # a fragment, not a clause
               dict(omitted="lane 空闲", reason="漏了 lane 空闲"),          # part of a clause
               dict(omitted="派发只在 en=1 时进行", reason="漏了 派发只在 en=1 时进行"),  # not in the row's Spec_Quote
               dict(omitted=om, reason="漏了一个条件"),                     # reason does not name it
               dict(omitted=om, reason=f"漏了 {om}", doc_quotes=[RULING])]  # not in any doc_quote
        for kw in bad:
            self.reject(good(**{"verdict": "RULE_MISREAD", "doc_quotes": [sq], **kw}))
        self.setcol("Switches", **{CHK: f"cond={om}"})  # present in Switches: it was not omitted
        self.reject(good(verdict="RULE_MISREAD", doc_quotes=[sq], omitted=om, reason=f"Preconditions 缺少 {om}"))
        self.setcol("Switches", **{CHK: ""})
        Work.ok(self.cmd("verdict", self.jf(good(verdict="RULE_MISREAD", doc_quotes=[sq], omitted=f"{om}，",
                                                 reason=f"Preconditions 缺少“{om}”"))))
        self.assertEqual(self.row()["Status"], "reextract")

    def test_env_quote_must_come_from_a_contract_section(self):
        p = self.reject(good(verdict="ENV_VIOLATES_CONTRACT", doc_quotes=["prio 高者获得"]))
        self.assertIn("environment contract section (§0)", p.stderr)
        self.w.write_env(remote__fsdbq=str(self.w.root / "fake_fsdbq.sh"), env__contract_sections=[])
        self.reject(good(verdict="ENV_VIOLATES_CONTRACT", doc_quotes=["rst_n 低有效"]))
        self.w.write_env(remote__fsdbq=str(self.w.root / "fake_fsdbq.sh"), env__contract_sections=["§1"])
        Work.ok(self.cmd("verdict", self.jf(good(verdict="ENV_VIOLATES_CONTRACT", doc_quotes=["prio 高者获得"]))))
        self.assertEqual(self.row()["Status"], "env_issue")

    def test_package_states_clock_period(self):
        Work.ok(self.cmd("package"))
        t = (self.w.chk / "triage" / CHK / "package.md").read_text(encoding="utf-8")
        self.assertIn("- clk_period_ticks: 10000 (one clock", t.split("## Failure")[1].split("## Signal mapping")[0])


def review_json(result="pass", ok=True, **kw):
    d = dict(chk_id=CHK, result=result, rows=[
        dict(concept="req", ok=ok, driver="mini_hub.sv:4", note="x"),
        dict(concept="gnt", ok=True, driver="mini_hub.sv:7", note="y")])
    d.update(kw)
    return d


class Review(Base):
    def setUp(self):
        super().setUp()
        Work.ok(self.cmd("window"))
        self.status(**{CHK: "mapping_review"})

    def test_review_pass_creates_bug_report(self):
        Work.ok(self.cmd("review", self.jf(review_json())))
        self.assertEqual(self.row()["Status"], "dut_bug")
        t = (self.w.chk / "bugs" / f"{CHK}.md").read_text()
        self.assertLess(t.index("prio 高者获得 grant"), t.index("arb: bad grant"))
        self.assertLess(t.index("arb: bad grant"), t.index("edge\ttime_ps"))
        self.assertLess(t.index("edge\ttime_ps"), t.index("mini_hub.sv:4"))

    def test_review_log_has_rows(self):
        Work.ok(self.cmd("review", self.jf(review_json())))
        self.assertIn("row req: ok=True driver=mini_hub.sv:4 note=x", (self.w.chk / "triage_log.md").read_text())

    def test_review_fail_goes_fix_map(self):
        Work.ok(self.cmd("review", self.jf(review_json("fail", ok=False))))
        r = self.row()
        self.assertEqual((r["Status"], r["Fix_Count"]), ("fix_map", "1"))
        self.assertFalse((self.w.chk / "bugs" / f"{CHK}.md").exists())

    def test_review_closes_open_remap(self):
        meta = self.w.meta()
        meta["remaps"] = {CHK: {"count": 1, "concept": "c", "reason": "r", "open": True}}
        store.save_meta(str(self.w.chk), meta)
        Work.ok(self.cmd("review", self.jf(review_json("fail", ok=False))))
        self.assertEqual(self.row()["Status"], "fix_map")
        self.assertFalse(self.w.meta()["remaps"][CHK]["open"])

    def test_review_rejections_change_nothing(self):
        bad = [review_json("pass", ok=False), review_json(chk_id="CHK_DISP_001"), review_json("maybe"),
               review_json(rows=[dict(concept="req", ok=True, driver="mini_hub.sv:4", note="")]),
               "{not json"]
        for b in bad:
            p = self.cmd("review", self.jf(b))
            self.assertEqual(p.returncode, 2, b)
            self.assertEqual(self.row()["Status"], "mapping_review")
        self.assertFalse((self.w.chk / "bugs").exists())

    def test_review_requires_mapping_review_status(self):
        self.status(**{CHK: "failing"})
        self.assertEqual(self.cmd("review", self.jf(review_json())).returncode, 2)


if __name__ == "__main__":
    unittest.main()
