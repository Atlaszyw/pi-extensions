import json
import subprocess
import sys
import unittest

from helpers import TOOL, Workspace, run

PLAN = dict(Feature_ID="F1", Group="G1", Entry="E-INIT", Structure="S-BASIC", Control="C-RAND",
            Driver_Side="INIT", Agents="bus", Ops="write", Status="classified")


class TestWrite(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.ws.ok(self.ws.init())

    def tearDown(self):
        self.ws.cleanup()

    def test_roundtrip_keeps_commas_quotes_pipes_newlines(self):
        notes = '含逗号, "引号" 与 | 竖线\n第二行'
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN, Notes=notes))
        row = self.ws.query("stim_plan")[0]
        self.assertEqual((row["Notes"], row["Entry"]), (notes, "E-INIT"))

    def test_duplicate_key_rejected(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        p = self.ws.add("stim_plan", 1, **PLAN)
        self.assertEqual(p.returncode, 2)
        self.assertIn("already exists", p.stderr)

    def test_illegal_enum_rejected(self):
        p = self.ws.add("stim_plan", 1, **{**PLAN, "Entry": "E-BOGUS"})
        self.assertEqual(p.returncode, 2)
        self.assertIn("illegal value(s) E-BOGUS", p.stderr)

    def test_multi_valued_enum_accepted(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **{**PLAN, "Entry": "E-INIT|E-PEER"}))

    def test_campaign_role_tokens(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        self.ws.ok(self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Campaign_Role="pair:other_k|quiesce"))
        self.assertEqual(self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Campaign_Role="bogus").returncode, 2)

    def test_stim_plan_column_ownership(self):
        p = self.ws.add("stim_plan", 2, **PLAN)
        self.assertEqual(p.returncode, 2)
        self.assertIn("stage 2 may not add stim_plan", p.stderr)
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        p = self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Entry="E-PEER")
        self.assertEqual(p.returncode, 2)
        self.assertIn("Entry", p.stderr)
        self.ws.ok(self.ws.set("stim_plan", 5, {"Feature_ID": "F1"}, Scenario="k", Profile="p"))
        self.assertEqual(self.ws.add("stim_plan", 5, **{**PLAN, "Feature_ID": "F2"}).returncode, 2)

    def test_seqlib_owned_per_layer(self):
        l1 = dict(Seq_ID="s1", Layer="L1", Agents="bus", Item="bus_item", Role="master", Reuse_Scope="agent",
                  Intent="x")
        p = self.ws.add("stim_seqlib", 3, **l1)
        self.assertEqual(p.returncode, 2)
        self.assertIn("belongs to stage 2", p.stderr)
        self.ws.ok(self.ws.add("stim_seqlib", 2, **l1))
        self.ws.ok(self.ws.add("stim_seqlib", 4, Seq_ID="s2", Layer="L2", Reuse_Scope="module", Intent="y"))
        self.assertEqual(self.ws.query("stim_seqlib", "--where=Seq_ID=s2")[0]["Owner"], "4")
        self.assertEqual(self.ws.set("stim_seqlib", 4, {"Seq_ID": "s2"}, Layer="L1").returncode, 2)
        p = self.ws.set("stim_seqlib", 4, {"Seq_ID": "s2"}, Owner="2")
        self.assertEqual(p.returncode, 2)
        self.assertIn("derived from Layer", p.stderr)

    def test_set_and_delete(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        self.assertEqual(self.ws.set("stim_plan", 1, {"Feature_ID": "F1"}, Feature_ID="F9").returncode, 2)
        p = self.ws.set("stim_plan", 1, {"Feature_ID": "NOPE"}, Group="G2")
        self.assertEqual(p.returncode, 2)
        self.assertIn("no row", p.stderr)
        self.ws.ok(self.ws.delete("stim_plan", 1, {"Feature_ID": "F1"}))
        self.assertEqual(self.ws.query("stim_plan"), [])

    def test_row_validators(self):
        cases = [
            ("stim_seqlib", 4, dict(Seq_ID="k", Layer="L2", Knobs="oops", Reuse_Scope="module", Intent="x"),
             "bad knob"),
            ("stim_seqlib", 4, dict(Seq_ID="k", Layer="L2", Reuse_Scope="private", Intent="x"), "Private_Reason"),
            ("stim_seqlib", 2, dict(Seq_ID="k", Layer="L1", Item="bus_item", Reuse_Scope="agent", Intent="x"),
             "Role"),
            ("stim_seqlib", 4, dict(Seq_ID="k", Layer="L2", Contract="is_background=2", Reuse_Scope="module",
                                    Intent="x"), "Contract"),
            ("stim_compose", 5, dict(Scenario="a", Profile="p", Step="1", Op="ALIGN", Seq_ID="s"), "Anchor"),
            ("stim_scenarios", 5, dict(Scenario="a", Profile="p", Layer="L3", Group="G", Intent="i",
                                       L4_Role="none", Regression_Tier="ci", Weight="0"), "Weight"),
            ("stim_infra", 3, dict(Infra_ID="p", Kind="preset"), "Preset_Of"),
        ]
        for table, stage, cols, msg in cases:
            with self.subTest(table=table, msg=msg):
                p = self.ws.add(table, stage, **cols)
                self.assertEqual(p.returncode, 2)
                self.assertIn(msg, p.stderr)

    def test_knob_types_with_brackets_and_spaces(self):
        self.ws.ok(self.ws.add("stim_seqlib", 4, Seq_ID="k", Layer="L2",
                               Knobs="addr:bit[31:0]:0:[0:'hFFFF];n:int unsigned:1:[1:8]",
                               Reuse_Scope="module", Intent="x"))

    def test_external_write_blocks_writes_until_rehash(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        path = self.ws.stim / "stim_plan.csv"
        path.write_text(path.read_text().replace("G1", "G9"))
        p = self.ws.add("stim_plan", 1, **{**PLAN, "Feature_ID": "F2"})
        self.assertEqual(p.returncode, 2)
        self.assertIn("external-write", p.stderr)
        self.ws.ok(run("rehash", "stim_plan", f"--dir={self.ws.stim}", "--reason=manual fix reviewed"))
        self.ws.ok(self.ws.add("stim_plan", 1, **{**PLAN, "Feature_ID": "F2"}))
        meta = json.loads((self.ws.stim / ".stim_meta.json").read_text())
        self.assertEqual(meta["external_accepts"][0]["reason"], "manual fix reviewed")

    def test_concurrent_writers_lose_nothing(self):
        procs = [subprocess.Popen([sys.executable, str(TOOL), "add", "stim_plan", f"--dir={self.ws.stim}",
                                   "--as-stage=1", *[f"--set={k}={v}" for k, v in {**PLAN, "Feature_ID": f"F{i}"}.items()]],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True) for i in range(20)]
        for p in procs:
            _out, err = p.communicate()
            self.assertEqual(p.returncode, 0, err)
        self.assertEqual(len(self.ws.query("stim_plan")), 20)

    def test_query_where_and_fields(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        self.ws.ok(self.ws.add("stim_plan", 1, **{**PLAN, "Feature_ID": "F2", "Group": "G2"}))
        self.assertEqual(self.ws.query("stim_plan", "--where=Group=G2", "--fields=Feature_ID,Group"),
                         [{"Feature_ID": "F2", "Group": "G2"}])
        self.assertEqual(len(self.ws.query("stim_plan", "--where=Ops~wri")), 2)

    def resave_like_excel(self, mutate=lambda text: text):
        path = self.ws.stim / "stim_plan.csv"
        text = mutate(path.read_text(encoding="utf-8"))
        path.write_text(text.replace("\n", "\r\n"), encoding="utf-8-sig", newline="")

    def test_rehash_after_excel_resave_keeps_existing_keys(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        self.resave_like_excel()
        self.ws.ok(run("rehash", "stim_plan", f"--dir={self.ws.stim}", "--reason=excel"))
        self.ws.ok(self.ws.add("stim_plan", 1, **{**PLAN, "Feature_ID": "F2"}))
        self.assertEqual([r["Feature_ID"] for r in self.ws.query("stim_plan")], ["F1", "F2"])

    def test_rehash_refuses_a_broken_header(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        self.resave_like_excel(lambda t: t.replace(",Status,Notes", ",Notes", 1))
        p = run("rehash", "stim_plan", f"--dir={self.ws.stim}", "--reason=excel")
        self.assertEqual(p.returncode, 2)
        self.assertIn("header", p.stderr)

    def test_rehash_refuses_duplicate_keys(self):
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        path = self.ws.stim / "stim_plan.csv"
        lines = path.read_text().splitlines()
        path.write_text("\n".join(lines + [lines[1]]) + "\n")
        p = run("rehash", "stim_plan", f"--dir={self.ws.stim}", "--reason=dup")
        self.assertEqual(p.returncode, 2)
        self.assertIn("duplicate key", p.stderr)

    def test_wrong_dir_is_a_usage_error(self):
        p = run("add", "stim_plan", f"--dir={self.ws.root / 'nope'}", "--as-stage=1",
                *[f"--set={k}={v}" for k, v in PLAN.items()])
        self.assertEqual(p.returncode, 2)
        self.assertIn("not a stim directory", p.stderr)

    def test_missing_table_file_does_not_block_other_tables(self):
        (self.ws.stim / "stim_infra.csv").unlink()
        self.ws.ok(self.ws.add("stim_plan", 1, **PLAN))
        p = run("lint", f"--dir={self.ws.stim}", "--stage=1")
        self.assertEqual(p.returncode, 1)
        self.assertIn("[ext/external-write] stim_infra", p.stdout)


if __name__ == "__main__":
    unittest.main()
