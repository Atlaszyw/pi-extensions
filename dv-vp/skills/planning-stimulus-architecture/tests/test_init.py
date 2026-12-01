import json
import sqlite3
import unittest

from helpers import Workspace, run, write_vplan


class TestInit(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()

    def tearDown(self):
        self.ws.cleanup()

    def meta(self):
        return json.loads((self.ws.stim / ".stim_meta.json").read_text(encoding="utf-8"))

    def test_init_creates_tables_and_meta(self):
        p = self.ws.ok(self.ws.init())
        self.assertIn("1 vPlan rows (1 sim/emulation)", p.stdout)
        for name in ["stim_plan", "stim_items", "stim_infra", "stim_seqlib", "stim_compose", "stim_scenarios",
                     "stim_ops_map"]:
            self.assertTrue((self.ws.stim / f"{name}.csv").exists(), name)
        meta = self.meta()
        self.assertEqual(set(meta["vplan_rows"]), {"F1"})
        self.assertIn("dut.sv", meta["rtl_files"])
        self.assertIn("bus_item.sv", meta["agent_files"])
        self.assertEqual(len(meta["tables"]), 7)

    def test_reports_absent_optional_columns(self):
        p = self.ws.ok(self.ws.init())
        self.assertIn("optional vPlan columns absent (degraded): Sub_Feature", p.stdout)

    def test_bom_crlf_chinese_vplan(self):
        write_vplan(self.ws.vplan, [{"Feature_ID": "F1", "Description": "对端握手，完成上报", "Method": "sim"}],
                    bom=True, crlf=True)
        self.ws.ok(self.ws.init())
        self.assertEqual(list(self.meta()["vplan_rows"]), ["F1"])

    def test_sqlite_vplan_is_read_only(self):
        db = self.ws.root / "vplan.db"
        con = sqlite3.connect(db)
        con.execute("CREATE TABLE vplan (Feature_ID TEXT, Description TEXT, Method TEXT)")
        con.execute("INSERT INTO vplan VALUES ('F7', 'desc', 'sim')")
        con.commit()
        con.close()
        before = db.read_bytes()
        p = self.ws.ok(self.ws.init(vplan=db))
        self.assertIn("1 vPlan rows", p.stdout)
        self.assertEqual(db.read_bytes(), before)

    def test_missing_method_column(self):
        write_vplan(self.ws.vplan, [{"Feature_ID": "F1", "Description": "x"}], cols=["Feature_ID", "Description"])
        p = self.ws.init()
        self.assertEqual(p.returncode, 2)
        self.assertIn("Method", p.stderr)

    def test_missing_text_column(self):
        write_vplan(self.ws.vplan, [{"Feature_ID": "F1", "Method": "sim"}], cols=["Feature_ID", "Method"])
        p = self.ws.init()
        self.assertEqual(p.returncode, 2)
        self.assertIn("Description|Verification_Goal", p.stderr)

    def test_duplicate_feature_id(self):
        write_vplan(self.ws.vplan, [{"Feature_ID": "F1", "Description": "a", "Method": "sim"},
                                    {"Feature_ID": "F1", "Description": "b", "Method": "sim"}])
        p = self.ws.init()
        self.assertEqual(p.returncode, 2)
        self.assertIn("duplicate Feature_ID F1", p.stderr)

    def test_missing_rtl_path(self):
        p = run("init", f"--vplan={self.ws.vplan}", f"--rtl={self.ws.root / 'nope'}",
                f"--agent-src={self.ws.root / 'agent'}", f"--out={self.ws.stim}")
        self.assertEqual(p.returncode, 2)
        self.assertIn("path not found", p.stderr)

    def test_agent_dir_without_sources(self):
        (self.ws.root / "agent" / "bus_item.sv").unlink()
        p = self.ws.init()
        self.assertEqual(p.returncode, 2)
        self.assertIn("no SystemVerilog sources", p.stderr)

    def test_reinit_requires_force(self):
        self.ws.ok(self.ws.init())
        p = self.ws.init()
        self.assertEqual(p.returncode, 2)
        self.assertIn("--force", p.stderr)
        self.ws.ok(self.ws.init("--force"))

    def test_gbk_vplan_from_chinese_windows_excel(self):
        self.ws.vplan.write_bytes("Feature_ID,Description,Method\r\nF1,写操作,sim\r\n".encode("gbk"))
        p = self.ws.ok(self.ws.init())
        self.assertIn("1 vPlan rows (1 sim/emulation)", p.stdout)

    def test_padded_ids_headers_and_blank_rows(self):
        self.ws.vplan.write_text("Feature_ID ,Description,Method\nF1 ,write,sim\n,,\n")
        self.ws.ok(self.ws.init())
        self.assertEqual(list(self.meta()["vplan_rows"]), ["F1"])

    def test_unexpected_failure_exits_2_not_1(self):
        self.ws.ok(self.ws.init())
        p = run("export-mas", f"--dir={self.ws.stim}", f"--out={self.ws.root / 'no' / 'such' / 'mas.md'}")
        self.assertEqual(p.returncode, 2)
        self.assertIn("error:", p.stderr)


if __name__ == "__main__":
    unittest.main()
