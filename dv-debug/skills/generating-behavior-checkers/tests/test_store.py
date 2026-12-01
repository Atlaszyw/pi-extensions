import pathlib
import csv
import hashlib
import subprocess
import sys
import unittest

import helpers
from helpers import ROW, TOOL, Work

sys.path.insert(0, str(helpers.HERE.parent))
from chklib import util  # noqa: E402


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.w = Work()
        Work.ok(self.w.init())

    def tearDown(self):
        self.w.cleanup()

    def add1(self, cid="CHK_ARB_001", cat="ARB", **kw):
        return self.w.add("checkers", 1, Chk_ID=cid, Category=cat, **{**ROW, **kw})

    def test_init_warns_when_out_inside_env_or_rtl(self):
        p = self.w.init("--force")  # Work puts chk/ inside the env dir
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("WARN", p.stderr)
        self.assertIn("--env", p.stderr)
        w2 = helpers.Work()
        try:
            import tempfile
            with tempfile.TemporaryDirectory() as t:
                w2.chk = pathlib.Path(t) / "chk"
                p = w2.init()
                self.assertEqual(p.returncode, 0, p.stderr)
                self.assertNotIn("WARN", p.stderr + p.stdout)
        finally:
            w2.cleanup()

    def test_init_creates_meta_and_empty_tables(self):
        m = self.w.meta()
        self.assertEqual([(d["role"], d["prio"]) for d in m["docs"]], [("spec", 0), ("ruling", 10)])
        self.assertEqual(m["rule_id_regex"], helpers.RULE_RE)
        for k in ("rounds", "gen_hashes", "verdicts", "tables", "global"):
            self.assertIn(k, m)
        self.assertIsNone(m["env_probe"])
        for name, n in (("checkers", 15), ("signal_map", 7), ("sections", 5)):
            with open(self.w.chk / f"{name}.csv", encoding="utf-8", newline="") as f:
                recs = list(csv.reader(f))
            self.assertEqual(len(recs), 1)
            self.assertEqual(len(recs[0]), n)
        self.assertTrue((self.w.chk / ".chk.lock").exists())

    def test_init_without_rule_id_regex_disables_scanning(self):
        w = Work()
        self.addCleanup(w.cleanup)
        p = helpers.run("init", f"--doc={w.root / 'SPEC.md'}:spec", f"--rtl={w.root / 'rtl'}",
                        f"--env={w.root}", f"--out={w.chk}")
        Work.ok(p)
        self.assertEqual(w.meta()["rule_id_regex"], "")
        w2 = Work()
        self.addCleanup(w2.cleanup)
        Work.ok(w2.init(rule_re=""))
        self.assertEqual(w2.meta()["rule_id_regex"], "")

    def test_init_doc_prio_and_global(self):
        w = Work()
        self.addCleanup(w.cleanup)
        Work.ok(w.init("--global=§0,§13", docs=[f"{w.root / 'SPEC.md'}:spec:3", f"{w.root / 'RULINGS.md'}:notes"]))
        m = w.meta()
        self.assertEqual([d["prio"] for d in m["docs"]], [3, -10])
        self.assertEqual(m["global"], ["§0", "§13"])

    def test_init_refuses_existing_dir_without_force(self):
        p = self.w.init()
        self.assertEqual(p.returncode, 2)
        self.assertIn("already initialised", p.stderr + p.stdout)
        Work.ok(self.w.init("--force"))

    def test_stage2_cannot_write_semantic_column(self):
        Work.ok(self.add1())
        p = self.w.set("checkers", 2, {"Chk_ID": "CHK_ARB_001"}, Property="x")
        self.assertEqual(p.returncode, 2)
        self.assertIn("may not write", p.stderr + p.stdout)

    def test_stage1_status_values_limited(self):
        Work.ok(self.add1())
        p = self.w.set("checkers", 1, {"Chk_ID": "CHK_ARB_001"}, Status="mapped")
        self.assertEqual(p.returncode, 2)
        Work.ok(self.w.set("checkers", 1, {"Chk_ID": "CHK_ARB_001"}, Status="draft"))

    def test_stage2_only_from_allowed_status(self):
        Work.ok(self.add1(Status="draft"))
        Work.ok(self.w.set("checkers", 2, {"Chk_ID": "CHK_ARB_001"}, Status="mapped", Map_Keys="a"))
        Work.ok(self.w.set("checkers", 3, {"Chk_ID": "CHK_ARB_001"}, Status="generated", Form="sva"))
        p = self.w.set("checkers", 2, {"Chk_ID": "CHK_ARB_001"}, Map_Keys="b")
        self.assertEqual(p.returncode, 2)
        self.assertIn("Status='generated'", p.stderr)

    def test_sem_hash_computed_on_stage1_write(self):
        Work.ok(self.add1())
        r = self.w.query("checkers")[0]
        self.assertEqual(r["Sem_Hash"], util.sem_hash(r))
        self.assertEqual(r["Fix_Count"], "0")
        Work.ok(self.w.set("checkers", 1, {"Chk_ID": "CHK_ARB_001"}, Property="其他性质"))
        r2 = self.w.query("checkers")[0]
        self.assertNotEqual(r2["Sem_Hash"], r["Sem_Hash"])
        self.assertEqual(r2["Sem_Hash"], util.sem_hash(r2))

    def test_sem_hash_definition(self):
        row = {"Spec_Quote": "a", "Property": "b", "Preconditions": "c", "Switches": "d", "Threshold": "e"}
        want = hashlib.sha256("a\x1fb\x1fc\x1fd\x1fe".encode()).hexdigest()[:16]
        self.assertEqual(util.sem_hash(row), want)

    def test_parse_pending(self):
        t = "# x\n- [CHK_X_001] §5 — 问题一\n- [CHK_X_001] §6 — 问题二\n- [CHK_Y_002] ok\nnoise\n"
        self.assertEqual(util.parse_pending(t),
                         {"CHK_X_001": ["§5 — 问题一", "§6 — 问题二"], "CHK_Y_002": ["ok"]})

    def test_tool_only_columns_rejected(self):
        Work.ok(self.add1())
        for col in ("Fix_Count", "Sem_Hash"):
            for stage in (1, 2, 3):
                p = self.w.set("checkers", stage, {"Chk_ID": "CHK_ARB_001"}, **{col: "1"})
                self.assertEqual(p.returncode, 2, (col, stage))
        self.assertEqual(self.add1("CHK_ARB_002", Fix_Count="1").returncode, 2)

    def test_external_write_detected(self):
        Work.ok(self.add1())
        p = self.w.chk / "checkers.csv"
        p.write_text(p.read_text(encoding="utf-8") + "\n", encoding="utf-8")
        r = self.w.set("checkers", 1, {"Chk_ID": "CHK_ARB_001"}, Property="y")
        self.assertEqual(r.returncode, 2)
        self.assertIn("external-write", r.stderr + r.stdout)
        Work.ok(helpers.run("rehash", "checkers", f"--dir={self.w.chk}", "--reason=test"))
        Work.ok(self.w.set("checkers", 1, {"Chk_ID": "CHK_ARB_001"}, Property="y"))

    def test_concurrent_adds_both_land(self):
        def start(cid):
            return subprocess.Popen(
                [sys.executable, str(TOOL), "add", "checkers", f"--dir={self.w.chk}", "--as-stage=1",
                 f"--set=Chk_ID={cid}", "--set=Category=ARB", "--set=Property=p"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        procs = [start(f"CHK_ARB_{i:03d}") for i in range(1, 9)]
        for p in procs:
            out, err = p.communicate()
            self.assertEqual(p.returncode, 0, err)
        ids = {r["Chk_ID"] for r in self.w.query("checkers")}
        self.assertEqual(ids, {f"CHK_ARB_{i:03d}" for i in range(1, 9)})
        data = (self.w.chk / "checkers.csv").read_bytes()
        self.assertEqual(self.w.meta()["tables"]["checkers"], hashlib.sha256(data).hexdigest())
        Work.ok(self.w.set("checkers", 1, {"Chk_ID": "CHK_ARB_001"}, Property="after"))  # no external-write

    def test_chk_id_must_match_category(self):
        p = self.add1(cid="CHK_ARB_001", cat="ORD")
        self.assertEqual(p.returncode, 2)
        self.assertIn("does not match", p.stderr)
        Work.ok(self.add1(cid="CHK_NEW_001", cat="NEW:Foo-1"))
        self.assertEqual(self.add1(cid="CHK_ARB_002", cat="BOGUS").returncode, 2)

    def test_signal_map_signal_syntax_and_sections(self):
        Work.ok(self.w.add("signal_map", 2, Concept="grant", Signal="gnt[1:0]"))
        self.assertEqual(self.w.add("signal_map", 2, Concept="x", Signal="a & b").returncode, 2)
        self.assertEqual(self.w.add("signal_map", 1, Concept="y", Signal="a").returncode, 2)
        Work.ok(self.w.add("sections", 1, Doc="SPEC.md", Section="§4", Disposition="interface"))
        self.assertEqual(self.w.add("sections", 1, Doc="SPEC.md", Section="§5", Disposition="bad").returncode, 2)

    def test_query_where(self):
        Work.ok(self.add1())
        Work.ok(self.add1("CHK_ORD_001", "ORD"))
        self.assertEqual(len(self.w.query("checkers", "--where=Category=ORD")), 1)
        self.assertEqual(len(self.w.query("checkers", "--where=Property~gnt")), 2)


if __name__ == "__main__":
    unittest.main()
