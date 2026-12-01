import json
import sys
import unittest

from helpers import TOOL, Work, run

from test_lint_s1 import ROWS, SECTIONS
from test_lint_s2 import SMAP
from test_lint_s3 import CLEAN

sys.path.insert(0, str(TOOL.parent))
from chklib import store  # noqa: E402

IDS = [r["Chk_ID"] for r in ROWS]
A = "CHK_ARB_001"


class S4Base(unittest.TestCase):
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
        Work.ok(run("scaffold", f"--dir={self.w.chk}"))
        gen = self.w.root / "checkers" / "gen"
        for cat in ("ARB", "DISP", "ONCE", "ORD"):
            f = f"chk_{cat.lower()}.sv"
            (gen / f).write_text(CLEAN.replace("ARB", cat).replace("chk_arb", f"chk_{cat.lower()}"))
            self.tbl(lambda rows, c=cat, f=f: [r.update(Form="module", Artifact=f"checkers/gen/{f}")
                                               for r in rows if r["Chk_ID"] == f"CHK_{c}_001"])
        Work.ok(run("scaffold", f"--dir={self.w.chk}"))
        self.status(**{i: "smoke_ok" for i in IDS})
        self.round(1)

    # tool-internal writes: stand-ins for compile/smoke/verdict, they must not record table_round
    def tbl(self, fn):
        d = str(self.w.chk)
        rows = store.read_table(d, "checkers")
        fn(rows)
        store.write_table(d, "checkers", rows, self.w.meta())

    def status(self, **st):
        self.tbl(lambda rows: [r.update(Status=st[r["Chk_ID"]]) for r in rows if r["Chk_ID"] in st])

    def hashes(self):
        return {r["Chk_ID"]: r["Sem_Hash"] for r in self.w.query("checkers")}

    def statuses(self):
        return {r["Chk_ID"]: r["Status"] for r in self.w.query("checkers")}

    def edit_meta(self, fn):
        m = self.w.meta()
        fn(m)
        (self.w.chk / ".chk_meta.json").write_text(json.dumps(m))

    def round(self, n, base=None, status_base=None, act=None, unknown=(), failures=None):
        base = self.hashes() if base is None else base
        act = {i: {"act": 5, "fail": 0} for i in IDS} if act is None else act
        d = self.w.chk / "runs" / f"round{n}"
        d.mkdir(parents=True, exist_ok=True)
        (d / "activation.json").write_text(json.dumps(act))
        (d / "failures.json").write_text(json.dumps(failures or {}))
        (d / "unknown.json").write_text(json.dumps(list(unknown)))
        ent = {"n": n, "sem_baseline": base, "status_baseline": status_base or {}, "missing": []}
        self.edit_meta(lambda m: m.setdefault("rounds", []).append(ent))

    def verdict(self, cid, rnd, v):
        self.edit_meta(lambda m: m.setdefault("verdicts", {}).setdefault(cid, []).append(
            {"round": rnd, "verdict": v, "reason": "r", "time": "t"}))

    def has(self, level, code):
        return (level, code) in self.w.codes(4)

    def where(self, code):
        return {f["where"] for f in self.w.lint(4)[1]["findings"] if f["code"] == code}


class LintS4(S4Base):
    def test_clean_gate(self):
        errs = [f for f in self.w.lint(4)[1]["findings"] if f["level"] == "ERROR"]
        self.assertEqual(errs, [])

    def test_untriaged(self):
        self.status(**{A: "failing"})
        self.assertTrue(self.has("ERROR", "s4/untriaged"))

    def test_open_fix(self):
        for st in ("fix_map", "fix_code", "reextract", "mapping_review"):
            self.status(**{A: st})
            self.assertEqual(self.where("s4/open-fix"), {f"checkers {A}"}, st)

    def test_not_compiled(self):
        self.status(**{A: "generated"})
        self.assertTrue(self.has("ERROR", "s4/not-compiled"))

    def test_stale_round_only_from_stage_writes(self):
        self.status(**{A: "smoke_ok"})  # tool-internal write
        self.assertFalse(self.has("ERROR", "s4/stale-round"))
        Work.ok(self.w.add("sections", 1, Doc="SPEC.md", Section="§9", Title="x", Disposition="none", Note="n"))
        self.assertEqual(self.w.meta()["table_round"]["sections"], 1)
        self.assertTrue(self.has("ERROR", "s4/stale-round"))

    def test_stale_round_cleared_by_next_round(self):
        Work.ok(self.w.add("sections", 1, Doc="SPEC.md", Section="§9", Title="x", Disposition="none", Note="n"))
        self.round(2)
        self.assertFalse(self.has("ERROR", "s4/stale-round"))

    def test_stage_write_before_any_round_not_stale(self):
        self.assertEqual(self.w.meta()["table_round"]["checkers"], 0)
        self.assertFalse(self.has("ERROR", "s4/stale-round"))

    def test_tool_writes_do_not_record_table_round(self):
        before = dict(self.w.meta()["table_round"])
        self.status(**{A: "smoke_ok"})
        self.assertEqual(self.w.meta()["table_round"], before)

    def test_no_stat(self):
        self.round(2, act={i: {"act": 1, "fail": 0} for i in IDS if i != A})
        self.assertEqual(self.where("s4/no-stat"), {f"checkers {A}"})

    def test_no_stat_ignores_pending_and_generated(self):
        self.status(**{A: "pending"})
        self.round(2, act={i: {"act": 1, "fail": 0} for i in IDS if i != A})
        self.assertNotIn(f"checkers {A}", self.where("s4/no-stat"))

    def test_unknown_id(self):
        self.round(2, unknown=["CHK_ARB_099"])
        self.assertTrue(self.has("ERROR", "s4/unknown-id"))
        self.assertFalse(self.has("ERROR", "s4/untriaged"))

    def test_unknown_id_empty_ok(self):
        self.assertFalse(self.has("ERROR", "s4/unknown-id"))

    def test_warnings(self):
        self.status(**{A: "not_activated", "CHK_ONCE_001": "stuck", "CHK_ORD_001": "pending"})
        self.assertTrue(self.has("WARN", "s4/not-activated"))
        self.assertTrue(self.has("WARN", "s4/stuck"))
        f = [f for f in self.w.lint(4)[1]["findings"] if f["code"] == "s4/pending"]
        self.assertEqual(len(f), 1)
        self.assertIn("1", f[0]["msg"])

    def test_focus_missing(self):
        self.status(**{"CHK_ORD_001": "pending"})
        self.assertEqual(self.where("s4/focus-missing"), {"category ORD"})
        self.assertFalse([f for f in self.w.lint(4)[1]["findings"]
                          if f["code"] == "s4/focus-missing" and f["where"] != "category ORD"])


class SemUnjustified(S4Base):
    """A hash change between a round's baseline and the next snapshot needs a reason."""

    def setUp(self):
        super().setUp()
        self.edit_meta(lambda m: m["rounds"][0]["sem_baseline"].__setitem__(A, "0" * 16))

    def test_unjustified_change(self):
        self.assertEqual(self.where("s4/sem-unjustified"), {f"checkers {A}"})

    def test_a_rule_misread_in_that_round(self):
        self.verdict(A, 1, "RULE_MISREAD")
        self.assertFalse(self.has("ERROR", "s4/sem-unjustified"))

    def test_a_undecidable_in_that_round(self):
        self.verdict(A, 1, "UNDECIDABLE")
        self.assertFalse(self.has("ERROR", "s4/sem-unjustified"))

    def test_a_wrong_round_or_verdict_does_not_count(self):
        self.verdict(A, 2, "RULE_MISREAD")
        self.verdict(A, 1, "DUT_CONFORMS")
        self.assertTrue(self.has("ERROR", "s4/sem-unjustified"))

    def test_b_pending_at_snapshot(self):
        self.edit_meta(lambda m: m["rounds"][0].__setitem__("status_baseline", {A: "pending"}))
        self.assertFalse(self.has("ERROR", "s4/sem-unjustified"))

    def test_b_other_status_does_not_count(self):
        self.edit_meta(lambda m: m["rounds"][0].__setitem__("status_baseline", {A: "compiled"}))
        self.assertTrue(self.has("ERROR", "s4/sem-unjustified"))

    def test_c_absent_from_snapshot(self):
        self.edit_meta(lambda m: m["rounds"][0]["sem_baseline"].pop(A))
        self.assertFalse(self.has("ERROR", "s4/sem-unjustified"))

    def test_between_two_rounds_uses_that_rounds_verdict(self):
        cur = self.hashes()
        self.edit_meta(lambda m: m["rounds"][0]["sem_baseline"].__setitem__(A, cur[A]))
        self.round(2, base={**cur, A: "1" * 16})  # r1 -> r2 changed
        self.assertEqual(self.where("s4/sem-unjustified"), {f"checkers {A}"})  # r2 -> now changed as well
        self.verdict(A, 1, "RULE_MISREAD")
        self.verdict(A, 2, "RULE_MISREAD")
        self.assertFalse(self.has("ERROR", "s4/sem-unjustified"))
        self.edit_meta(lambda m: m["verdicts"][A].pop(1))  # only r1's verdict left: r2 -> now unjustified
        self.assertTrue(self.has("ERROR", "s4/sem-unjustified"))

    def test_smoke_records_status_baseline(self):
        import re
        src = (TOOL.parent / "chklib" / "commands.py").read_text(encoding="utf-8")
        self.assertTrue(re.search(r'"status_baseline":\s*\{', src))


if __name__ == "__main__":
    unittest.main()
