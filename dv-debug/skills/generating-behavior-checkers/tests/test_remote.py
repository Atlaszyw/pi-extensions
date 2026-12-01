import json
import sys
import unittest

from helpers import TOOL, Work, run

from test_lint_s1 import ROWS, SECTIONS
from test_lint_s2 import SMAP
from test_lint_s3 import CLEAN, CLEAN2


sys.path.insert(0, str(TOOL.parent))
from chklib import store  # noqa: E402


def store_rows(w):
    return store.read_table(str(w.chk), "checkers")


def store_write(w, rows):  # tests stand in for stages that have no CLI path to these statuses/forms
    store.write_table(str(w.chk), "checkers", rows, w.meta())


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
        self.w.write_env()
        self.w.set_probe("ok")
        Work.ok(run("scaffold", f"--dir={self.w.chk}"))
        self.gen = self.w.root / "checkers" / "gen"
        for cat in ("ARB", "DISP", "ONCE", "ORD"):
            f = f"chk_{cat.lower()}.sv"
            (self.gen / f).write_text(CLEAN.replace("ARB", cat).replace("chk_arb", f"chk_{cat.lower()}"))
            Work.ok(self.w.set("checkers", 3, {"Chk_ID": f"CHK_{cat}_001"}, Form="module",
                               Artifact=f"checkers/gen/{f}", Status="generated"))
        run("scaffold", f"--dir={self.w.chk}")

    def status(self):
        return {r["Chk_ID"]: r["Status"] for r in self.w.query("checkers")}

    def compile(self, *a):
        return run("compile", f"--dir={self.w.chk}", *a)

    def smoke(self):
        return run("smoke", f"--dir={self.w.chk}")


class RemapRegen(Base):
    def remap(self):
        return self.w.set("signal_map", 2, {"Concept": "gnt"}, Signal="gnt[0]")

    def test_moves_generated_family_only(self):
        sts = ["generated", "compiled", "smoke_ok", "not_activated"]
        rows = store_rows(self.w)
        for r, st in zip(rows, sts):
            r["Status"] = st
        store_write(self.w, rows)
        before = {r["Chk_ID"]: r["Fix_Count"] for r in store_rows(self.w)}
        rnd = self.w.meta().get("table_round", {}).get("checkers")
        p = Work.ok(self.remap())
        self.assertEqual(set(self.status().values()), {"mapped"})
        for i in ("CHK_ARB_001", "CHK_DISP_001", "CHK_ONCE_001", "CHK_ORD_001"):
            self.assertIn(i, p.stdout)
        self.assertEqual({r["Chk_ID"]: r["Fix_Count"] for r in store_rows(self.w)}, before)
        self.assertEqual(self.w.meta().get("table_round", {}).get("checkers"), rnd)
        log = (self.w.chk / "triage_log.md").read_text(encoding="utf-8")
        self.assertIn("CHK_ARB_001: mapping of 'gnt' changed \u2192 regenerate", log)

    def test_other_statuses_untouched(self):
        sts = ["failing", "dut_bug", "env_issue", "fix_code"]
        rows = store_rows(self.w)
        for r, st in zip(rows, sts):
            r["Status"] = st
        store_write(self.w, rows)
        Work.ok(self.remap())
        self.assertEqual(list(self.status().values()), sts)
        self.assertFalse((self.w.chk / "triage_log.md").exists())

    def test_unchanged_row_or_unused_concept_moves_nothing(self):
        Work.ok(self.w.set("signal_map", 2, {"Concept": "gnt"}, Signal="gnt"))
        self.assertEqual(set(self.status().values()), {"generated"})


class Compile(Base):
    def test_compile_baseline_sets_env_probe(self):
        self.w.set_probe(None)
        Work.ok(self.compile("--baseline"))
        self.assertEqual(self.w.meta()["env_probe"], "ok")
        self.assertTrue((self.w.chk / "runs" / "compile_baseline.log").is_file())
        self.assertEqual(set(self.status().values()), {"generated"})

    def test_compile_promotes_generated_to_compiled(self):
        m = self.w.meta()
        m["fix_scope"] = ["CHK_ARB_001"]
        (self.w.chk / ".chk_meta.json").write_text(json.dumps(m))
        Work.ok(self.compile())
        self.assertEqual(set(self.status().values()), {"compiled"})
        meta = self.w.meta()
        self.assertNotIn("fix_scope", meta)
        hashes = meta["gen_hashes"]
        self.assertIn("chk_arb.sv", hashes)
        self.assertIn("chk_pkg.sv", hashes)
        self.assertIn("checkers.f", hashes)
        self.assertTrue((self.w.chk / "runs" / "compile.log").is_file())

    def test_compile_failure_exit_1_and_no_promotion(self):
        self.w.write_env(build__compile="echo 'Error-[XYZ] broken {CHK_F}'; false")
        p = self.compile()
        self.assertEqual(p.returncode, 1)
        self.assertIn("Error-[XYZ]", p.stdout + p.stderr)
        self.assertEqual(set(self.status().values()), {"generated"})
        self.assertEqual(self.w.meta()["gen_hashes"], {})


class Smoke(Base):
    def setUp(self):
        super().setUp()
        Work.ok(self.compile())

    def test_smoke_round_statuses(self):
        Work.ok(self.smoke())
        st = self.status()
        self.assertEqual((st["CHK_ARB_001"], st["CHK_DISP_001"], st["CHK_ONCE_001"]),
                         ("failing", "not_activated", "smoke_ok"))
        d = self.w.chk / "runs" / "round1"
        f = json.loads((d / "failures.json").read_text())
        self.assertEqual(f["CHK_ARB_001"]["first_time"], 25000)
        self.assertEqual(f["CHK_ARB_001"]["first_seed"], 2)
        a = json.loads((d / "activation.json").read_text())
        self.assertEqual(a["CHK_ONCE_001"]["act"], 5)
        self.assertEqual(json.loads((d / "unknown.json").read_text()), [])

    def test_smoke_keeps_dut_bug_and_env_issue(self):
        rows = store_rows(self.w)
        for r in rows:
            r["Status"] = {"CHK_ARB_001": "dut_bug", "CHK_DISP_001": "env_issue"}.get(r["Chk_ID"], r["Status"])
        store_write(self.w, rows)
        Work.ok(self.smoke())
        st = self.status()
        self.assertEqual((st["CHK_ARB_001"], st["CHK_DISP_001"], st["CHK_ONCE_001"]),
                         ("dut_bug", "env_issue", "smoke_ok"))

    def test_smoke_missing_seed_log_updates_nothing(self):
        self.w.write_env(build__smoke="cp canned/seed{SEED}x.log {LOG} # {PLUSARGS}")
        # seed1 resolves nothing either; make seed1 exist and seed2 missing
        (self.w.root / "canned" / "seed1x.log").write_text((self.w.root / "canned" / "seed1.log").read_text())
        p = self.smoke()
        self.assertEqual(p.returncode, 1)
        self.assertIn("seed 2", p.stdout + p.stderr)
        self.assertEqual(set(self.status().values()), {"compiled"})
        self.assertEqual(self.w.meta()["rounds"][-1]["missing"], [2])

    def test_smoke_log_without_stat_lines_counts_as_missing(self):
        self.w.write_env(build__smoke="echo hello > {LOG} # {PLUSARGS} {SEED}")
        p = self.smoke()
        self.assertEqual(p.returncode, 1)
        self.assertEqual(set(self.status().values()), {"compiled"})
        self.assertEqual(self.w.meta()["rounds"][-1]["missing"], [1, 2])

    def test_smoke_records_sem_baseline(self):
        Work.ok(self.smoke())
        r = self.w.meta()["rounds"][-1]
        self.assertEqual(r["n"], 1)
        self.assertEqual(r["missing"], [])
        rows = {x["Chk_ID"]: x["Sem_Hash"] for x in self.w.query("checkers")}
        self.assertEqual(r["sem_baseline"], rows)
        Work.ok(self.smoke())
        self.assertEqual(self.w.meta()["rounds"][-1]["n"], 2)
        self.assertTrue((self.w.chk / "runs" / "round2" / "chk_r2_s1.log").is_file())

    def test_smoke_unknown_id_written(self):
        self.w.write_env(build__smoke="cp canned/unk_seed{SEED}.log {LOG} # {PLUSARGS}")
        Work.ok(self.smoke())
        d = self.w.chk / "runs" / "round1"
        self.assertEqual(json.loads((d / "unknown.json").read_text()), ["CHK_ARB_099"])

    PLUS = "echo {PLUSARGS} > plus.txt; cp canned/seed{SEED}.log {LOG}"

    def test_no_plusargs_without_uvm_comp(self):
        self.w.write_env(build__smoke=self.PLUS)
        Work.ok(self.smoke())
        self.assertEqual((self.w.root / "plus.txt").read_text().strip(), "")

    def test_type_override_plusarg_with_uvm_comp(self):
        self.w.write_env(build__smoke=self.PLUS, env__env_class="my_env", env__env_pkg="my_pkg")
        rows = store_rows(self.w)
        for r in rows:
            if r["Chk_ID"] == "CHK_ORD_001":
                r["Form"] = "uvm_comp"
        store_write(self.w, rows)
        Work.ok(self.smoke())
        self.assertEqual((self.w.root / "plus.txt").read_text().strip(), "+uvm_set_type_override=my_env,chk_env")


if __name__ == "__main__":
    unittest.main()
