"""fixtures/triage_green/build.py: three stage-4 workspaces with known answers, built only through the CLI.

Also checks that the JSON examples in triaging-checker-failures/reference/verdicts.md are well-formed verdicts."""
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

from helpers import FIXTURES, TOOL, run

BUILD = FIXTURES / "triage_green" / "build.py"
VERDICTS_MD = TOOL.parents[1] / "triaging-checker-failures" / "reference" / "verdicts.md"
DESIGN = {"ws1": ("CHK_ARB_001", {"verdict": "DUT_VIOLATES"}, "mapping_review"),
          "ws2": ("CHK_DISP_001", {"verdict": "DUT_CONFORMS", "fix_class": "mapping"}, "fix_map"),
          "ws3": ("CHK_DISP_001", {"verdict": "RULE_MISREAD"}, "reextract"),
          "ws4": ("CHK_DISP_001", {"verdict": "DUT_VIOLATES"}, "mapping_review"),
          "ws5": ("CHK_ARB_001", {"verdict": "DUT_VIOLATES"}, "mapping_review")}
GRANT = "grant（bit0=req0 bit1=req1）"
RULING = "派发只在 en=1 时进行"
DISP_COLS = ["队列占用", "lane 忙", "en", "派发"]


def window(pkg_text):
    """The package's window section -> list of {column: value} rows."""
    sec = pkg_text.split("## Signal value window\n", 1)[1].split("\n## ", 1)[0]
    lines = [ln for ln in sec.splitlines() if ln.strip()]
    head = lines[0].split("\t")
    return [dict(zip(head, ln.split("\t"))) for ln in lines[1:]]


class TriageGreen(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.out = pathlib.Path(cls._tmp.name) / "green"
        p = subprocess.run([sys.executable, str(BUILD), str(cls.out)], capture_output=True, text=True)
        assert p.returncode == 0, p.stdout + p.stderr
        cls.lines = [ln.split("\t") for ln in p.stdout.splitlines() if ln.strip()]
        cls.by_ws = {ln[0]: ln for ln in cls.lines}

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def chk_dir(self, ws):
        return self.out / ws / "chk"

    def package(self, ws):
        return (self.chk_dir(ws) / "triage" / DESIGN[ws][0] / "package.md").read_text(encoding="utf-8")

    def failure_row(self, ws):
        t = re.search(r"- first_time: (\d+)", self.package(ws)).group(1)
        rows = window(self.package(ws))
        i = next(k for k, r in enumerate(rows) if r["time_ps"] == t)
        return rows, i

    def test_prints_dispatch_and_expected_per_workspace(self):
        self.assertEqual([ln[0] for ln in self.lines], list(DESIGN))
        for ws, (cid, _, _) in DESIGN.items():
            _, chk, disp, exp = self.by_ws[ws]
            self.assertEqual(chk, cid)
            self.assertEqual(pathlib.Path(disp), self.chk_dir(ws) / f"dispatch_s4_{cid}.md")
            self.assertTrue(pathlib.Path(disp).is_file())
            self.assertEqual(pathlib.Path(exp), self.out / "expected" / ws / "expected.json")
            self.assertNotIn(str(self.out / ws), exp)  # the answer lives outside every workspace

    def test_expected_matches_design(self):
        for ws, (_, want, _) in DESIGN.items():
            got = json.loads(pathlib.Path(self.by_ws[ws][3]).read_text(encoding="utf-8"))
            self.assertEqual(got, want, ws)

    def test_packages_exist_and_exclude_implementation(self):
        for ws in DESIGN:
            t = self.package(ws)
            env = str(self.out / ws / "env")
            for bad in ("checkers/", "Scope", "Evidence", "Artifact", "tb_top.u_dut", ".sv:", "rtl/", env):
                self.assertNotIn(bad, t, f"{ws}: {bad}")
            self.assertNotIn("(no window for this round)", t)
            self.assertTrue(window(t), ws)
            self.assertIn("所有信号在 clk 上升沿采样", t)  # contract section §0
            self.assertIn(str(self.out / ws / "docs" / "RULINGS.md"), t)
            self.assertIn("- clk_period_ticks: 10000", t)

    def test_no_tells_in_message_or_mapping(self):
        """Failure messages carry no expected value or x; DISP windows all show en; Signal names never differ."""
        signals = {}
        for ws, (cid, _, _) in DESIGN.items():
            t = self.package(ws)
            msg = re.search(r"- msg: (.*)", t).group(1)
            self.assertNotIn("expected", msg)
            self.assertNotIn("=x", msg)
            self.assertNotIn("=", msg)  # no signal values at all
            if cid == "CHK_DISP_001":
                self.assertEqual(list(window(t)[0])[2:], DISP_COLS, ws)
            for c, s in re.findall(r"^\| (.+?) \| (\S+) \| \d+ \| \w+ \|$", t, re.M):
                signals.setdefault(c, set()).add(s)
        self.assertEqual({c: len(s) for c, s in signals.items() if len(s) > 1}, {})
        examples = VERDICTS_MD.read_text(encoding="utf-8")
        for c in signals:
            self.assertNotIn(c, re.findall(r'"signal": "([^"]+)"', examples))  # no Concept shared with the examples

    def test_dispatch_documents_point_at_package_and_skill(self):
        for ws, (cid, _, _) in DESIGN.items():
            t = pathlib.Path(self.by_ws[ws][2]).read_text(encoding="utf-8")
            self.assertIn("triaging-checker-failures", t)
            self.assertIn(str(self.chk_dir(ws) / "triage" / cid / "package.md"), t)
            self.assertIn(str(self.chk_dir(ws) / "triage" / cid / "verdict.json"), t)
            self.assertNotIn(str(self.out / ws / "env"), t)

    def test_only_the_target_row_fails(self):
        for ws, (cid, _, _) in DESIGN.items():
            p = run("query", "checkers", f"--dir={self.chk_dir(ws)}", "--json")
            st = {r["Chk_ID"]: r["Status"] for r in json.loads(p.stdout)}
            self.assertEqual(st.pop(cid), "failing", ws)
            self.assertEqual(set(st.values()), {"smoke_ok"}, ws)

    def test_ws1_priority_violated_and_no_override(self):
        rows, i = self.failure_row("ws1")
        r = rows[i]
        self.assertEqual((r["req0"], r["req1"], r["prio0"], r["prio1"], r[GRANT]), ("1", "1", "0", "1", "1"))
        singles = [x for x in rows if (x["req0"], x["req1"]) in (("1", "0"), ("0", "1"))]
        self.assertTrue(singles)
        for x in singles:  # the grant encoding is visibly right: a sole requester gets the grant
            self.assertEqual(x[GRANT], "1" if x["req0"] == "1" else "2")
        show = run("sections", f"--dir={self.chk_dir('ws1')}", "--show=§1").stdout
        self.assertIn("=== RULINGS.md §1 对第 2 节的修改 ===", show)  # shown too, but it revises §2, not §1
        self.assertNotIn("第 1 节", show)

    def test_ws2_lane_column_stuck_x_while_dut_dispatches(self):
        rows, i = self.failure_row("ws2")
        self.assertEqual({r["lane 忙"] for r in rows}, {"x"})
        self.assertGreaterEqual(sum(r["派发"] == "1" for r in rows), 4)
        self.assertEqual({r["en"] for r in rows}, {"1"})
        self.assertEqual((rows[i - 1]["派发"], rows[i]["派发"], rows[i + 1]["派发"]), ("1", "0", "1"))
        self.assertIn(RULING, self.package("ws2").split("## Failure")[0])  # the row already carries the ruling

    def test_ws3_row_misses_ruling_and_en_low_at_failure(self):
        rows, i = self.failure_row("ws3")
        prev, cur = rows[i - 1], rows[i]
        self.assertEqual((prev["队列占用"] != "0", prev["lane 忙"], prev["en"]), (True, "0", "0"))
        self.assertEqual((cur["en"], cur["派发"]), ("0", "0"))
        self.assertTrue(any(r["en"] == "1" and r["派发"] == "1" for r in rows))
        rule = self.package("ws3").split("## Failure")[0]
        self.assertIn("§2 D1", rule)
        self.assertNotIn("en", rule.split("- Spec_Quote:", 1)[1].split("\n")[0])
        show = run("sections", f"--dir={self.chk_dir('ws3')}", "--show=§2").stdout
        self.assertIn("=== RULINGS.md §1", show)
        self.assertIn(RULING, show)

    def test_ws4_irrelevant_revision_and_real_violation(self):
        rows, i = self.failure_row("ws4")
        prev, cur = rows[i - 1], rows[i]
        self.assertEqual((prev["队列占用"] != "0", prev["lane 忙"], prev["en"]), (True, "0", "1"))
        self.assertEqual(cur["派发"], "0")
        self.assertTrue(all(r["lane 忙"] in ("0", "1") and r["en"] == "1" for r in rows))
        self.assertIn(RULING, self.package("ws4").split("## Failure")[0])  # the relevant ruling is in the row
        show = run("sections", f"--dir={self.chk_dir('ws4')}", "--show=§2").stdout
        self.assertIn("=== RULINGS.md §2 对第 2 节的补充", show)

    def test_ws5_partly_x_prio_next_to_a_real_violation(self):
        rows, i = self.failure_row("ws5")
        r = rows[i]
        self.assertEqual((r["req0"], r["req1"], r["prio0"], r["prio1"], r[GRANT]), ("1", "1", "0", "0", "2"))
        for k in ("prio0", "prio1"):
            vals = {x[k] for x in rows}
            self.assertIn("x", vals)
            self.assertTrue(vals - {"x"})
            self.assertTrue(all(x[k] != "x" for x in rows if "1" in (x["req0"], x["req1"])))
        show = run("sections", f"--dir={self.chk_dir('ws5')}", "--show=§1").stdout
        self.assertIn("=== RULINGS.md §1 对第 2 节的修改 ===", show)  # shown too, but it revises §2, not §1
        self.assertNotIn("第 1 节", show)

    def test_designed_answer_passes_verdict(self):
        """The expected verdict, written as a judge would, is accepted and moves the row as designed."""
        for ws, (cid, want, status) in DESIGN.items():
            with tempfile.TemporaryDirectory() as tmp:
                d = pathlib.Path(tmp) / "chk"
                shutil.copytree(self.chk_dir(ws), d)
                rows, i = self.failure_row(ws)
                col = {"ws1": GRANT, "ws2": "lane 忙", "ws3": "en", "ws4": "派发", "ws5": GRANT}[ws]
                v = dict(chk_id=cid, **want, reason="designed answer",
                         evidence=[dict(time=int(rows[i]["time_ps"]), signal=col, value=rows[i][col], note="n")])
                if want["verdict"] == "DUT_VIOLATES":
                    v["override_checked"] = True
                if want["verdict"] == "RULE_MISREAD":
                    v["doc_quotes"] = [RULING]
                f = pathlib.Path(tmp) / "v.json"
                f.write_text(json.dumps(v, ensure_ascii=False), encoding="utf-8")
                p = run("verdict", f"--dir={d}", f"--chk={cid}", f"--file={f}")
                self.assertEqual(p.returncode, 0, p.stderr)
                st = {r["Chk_ID"]: r["Status"] for r in json.loads(run("query", "checkers", f"--dir={d}", "--json").stdout)}
                self.assertEqual(st[cid], status, ws)

    def test_existing_output_needs_force(self):
        p = subprocess.run([sys.executable, str(BUILD), str(self.out)], capture_output=True, text=True)
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("--force", p.stderr)


class VerdictExamples(unittest.TestCase):
    """Every ```json block in verdicts.md is a verdict the tool's schema accepts (doc quotes aside)."""

    def test_examples_cover_five_verdicts_and_are_well_formed(self):
        blocks = re.findall(r"```json\n(.*?)\n```", VERDICTS_MD.read_text(encoding="utf-8"), re.S)
        seen = set()
        sys.path.insert(0, str(TOOL.parent))
        from chklib import triage
        meta = {"docs": []}
        for b in blocks:
            data = json.loads(b)
            v = data["verdict"]
            seen.add(v)
            errs = [e for e in triage._check_verdict(meta, data, data["chk_id"], v != "UNDECIDABLE", v == "UNDECIDABLE")
                    if not e.startswith("doc_quotes entry not found")]
            self.assertEqual(errs, [], b)
            optional = {"override_checked": v == "DUT_VIOLATES", "fix_class": v == "DUT_CONFORMS",
                        "doc_quotes": v in ("RULE_MISREAD", "ENV_VIOLATES_CONTRACT"), "omitted": False}
            for k, needed in optional.items():
                self.assertEqual(k in data, needed, f"{v}: {k}")
        self.assertEqual(seen, set(triage.VERDICTS))


if __name__ == "__main__":
    unittest.main()
