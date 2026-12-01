import json
import unittest

from helpers import Work, run

from test_lint_s4 import A, IDS, S4Base


class Cmds(S4Base):
    def status_json(self):
        p = run("status", f"--dir={self.w.chk}", "--json")
        Work.ok(p)
        return json.loads(p.stdout)

    def set_all(self, st):
        self.status(**{i: st for i in IDS})

    def test_status_next_progression(self):
        # fresh init: stage1
        f = Work()
        self.addCleanup(f.cleanup)
        Work.ok(f.init())
        p = run("status", f"--dir={f.chk}", "--json")
        self.assertEqual(json.loads(p.stdout)["next"], "stage1")
        # lint-1-clean draft rows: stage2
        g = Work()
        self.addCleanup(g.cleanup)
        Work.ok(g.init())
        from test_lint_s1 import ROWS, SECTIONS
        for r in ROWS:
            Work.ok(g.add("checkers", 1, Status="draft", **r))
        for s in SECTIONS:
            Work.ok(g.add("sections", 1, **s))
        self.assertEqual(json.loads(run("status", f"--dir={g.chk}", "--json").stdout)["next"], "stage2")
        # the main fixture is lint-clean through stage 2
        seq = [("mapped", "stage3"), ("generated", "compile"), ("compiled", "smoke"), ("failing", "triage"),
               ("smoke_ok", "done")]
        for st, want in seq:
            self.set_all(st)
            self.assertEqual(self.status_json()["next"], want, st)
        self.set_all("mapped")
        self.edit_meta(lambda m: m.update(env_probe=None))
        self.assertEqual(self.status_json()["next"], "probe")
        self.w.set_probe("ok")
        self.set_all("reextract")
        self.assertEqual(self.status_json()["next"], "stage1")
        self.set_all("fix_map")
        self.assertEqual(self.status_json()["next"], "stage2")
        self.set_all("mapping_review")
        self.assertEqual(self.status_json()["next"], "triage")

    def nxt(self, d):
        return json.loads(run("status", f"--dir={d}", "--json").stdout)["next"]

    def test_next_pending_only_without_env_is_done(self):
        g = Work()
        self.addCleanup(g.cleanup)
        Work.ok(g.init())
        from test_lint_s1 import ROWS, SECTIONS
        for r in ROWS:
            Work.ok(g.add("checkers", 1, Status="pending", **r))
        (g.chk / "pending.md").write_text("".join(f"- [{r['Chk_ID']}] q\n" for r in ROWS), encoding="utf-8")
        for s in SECTIONS:
            Work.ok(g.add("sections", 1, **s))
        self.assertEqual(self.nxt(g.chk), "done")

    def test_next_blocked_on_tamper(self):
        p = self.w.chk / "checkers.csv"
        p.write_text(p.read_text(encoding="utf-8").replace("grant", "GRANT", 1), encoding="utf-8")
        j = self.status_json()
        self.assertEqual(j["next"], "blocked")
        self.assertIn("ext/external-write", j["lint_errors"])

    def test_next_blocked_on_unknown_id_and_done_means_clean(self):
        self.assertEqual(self.status_json()["next"], "done")
        self.assertEqual(self.status_json()["lint_errors"], [])
        self.round(2, unknown=["CHK_ARB_099"])
        j = self.status_json()
        self.assertEqual(j["next"], "blocked")
        self.assertEqual(j["lint_errors"], ["s4/unknown-id"])

    def test_next_smoke_when_latest_round_missing(self):
        self.edit_meta(lambda m: m["rounds"][-1].__setitem__("missing", [2]))
        self.assertEqual(self.status_json()["next"], "smoke")

    def test_status_smoke_when_tables_written_after_round(self):
        Work.ok(self.w.add("sections", 1, Doc="SPEC.md", Section="§9", Title="x", Disposition="none", Note="n"))
        self.assertEqual(self.status_json()["next"], "smoke")

    def test_status_fix_code_row(self):
        self.status(**{A: "fix_code"})
        j = self.status_json()
        self.assertEqual(j["next"], "stage3")
        self.assertEqual(j["fix"], {"stage1": [], "stage2": [], "stage3": [A]})
        self.assertEqual(j["round"], 1)
        self.assertEqual(j["by_status"]["fix_code"], 1)
        self.assertEqual(j["review"], [])

    def test_status_fix_and_review_lists(self):
        self.status(**{"CHK_ARB_001": "reextract", "CHK_DISP_001": "fix_map", "CHK_ONCE_001": "mapping_review",
                       "CHK_ORD_001": "fix_code"})
        j = self.status_json()
        self.assertEqual(j["fix"], {"stage1": ["CHK_ARB_001"], "stage2": ["CHK_DISP_001"],
                                    "stage3": ["CHK_ORD_001"]})
        self.assertEqual(j["review"], ["CHK_ONCE_001"])

    def test_stats_matrix(self):
        self.status(**{"CHK_ORD_001": "pending", A: "dut_bug"})
        p = Work.ok(run("stats", f"--dir={self.w.chk}"))
        self.assertIn("ARB", p.stdout)
        self.assertIn("dut_bug", p.stdout)
        self.assertIn("覆盖类别数 = 3", p.stdout)  # ORD only has a pending row

    def test_report_lists_and_coverage(self):
        self.status(**{A: "dut_bug", "CHK_DISP_001": "env_issue", "CHK_ONCE_001": "not_activated",
                       "CHK_ORD_001": "pending"})
        (self.w.chk / "bugs").mkdir()
        (self.w.chk / "bugs" / f"{A}.md").write_text("bug")
        Work.ok(run("report", f"--dir={self.w.chk}"))
        t = (self.w.chk / "report.md").read_text(encoding="utf-8")
        order = [t.index(s) for s in ("## dut_bug", "## env_issue", "## pending", "## not_activated", "## stuck", "## 覆盖类别数")]
        self.assertEqual(order, sorted(order))
        self.assertIn(f"bugs/{A}.md", t)
        self.assertIn("覆盖类别数 = 3", t)
        self.assertIn("缺少的类别", t)
        for c in ("LAT", "SHAPE", "ISO"):
            self.assertIn(c, t.split("缺少的类别")[1])
        self.assertNotIn("ARB", t.split("缺少的类别")[1])

    def test_report_ord_listed_missing_when_pending(self):
        self.status(**{"CHK_ORD_001": "pending"})
        Work.ok(run("report", f"--dir={self.w.chk}"))
        t = (self.w.chk / "report.md").read_text(encoding="utf-8")
        self.assertIn("ORD", t.split("缺少的类别")[1])


if __name__ == "__main__":
    unittest.main()
