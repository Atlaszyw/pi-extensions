import unittest

from helpers import CLEAN_ROWS, ITEM_SV, build_clean, run, write_vplan


class TestDiffInputs(unittest.TestCase):
    def setUp(self):
        self.ws = build_clean(2)

    def tearDown(self):
        self.ws.cleanup()

    def diff(self, *extra):
        p = run("diff-inputs", f"--dir={self.ws.stim}", *extra)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout

    def test_no_changes(self):
        self.assertIn("no input changes", self.diff())

    def test_vplan_changes_and_rebaseline(self):
        rows = [dict(r) for r in CLEAN_ROWS]
        rows[0]["Description"] = "changed text"
        write_vplan(self.ws.vplan, rows + [{"Feature_ID": "F5", "Description": "new", "Method": "sim"}])
        out = self.diff("--rebaseline")
        self.assertIn("added: F5", out)
        self.assertIn("modified: F1", out)
        self.assertIn("baseline updated", out)
        self.assertIn("no input changes", self.diff())

    def test_rtl_change(self):
        with open(self.ws.root / "rtl" / "dut.sv", "a") as f:
            f.write("// touched\n")
        out = self.diff()
        self.assertIn("RTL files changed: 1", out)
        self.assertIn("dut.sv", out)

    def test_regenerated_item_with_new_field(self):
        (self.ws.root / "agent" / "bus_item.sv").write_text(
            ITEM_SV.replace("  bit [31:0] rdata;", "  bit [31:0] rdata;\n  rand bit [3:0] prio;"))
        out = self.diff()
        self.assertIn("agent files changed: 1", out)
        self.assertIn("bus_item: not in stim_items: prio", out)

    def test_non_classifying_column_change_is_not_a_reclassification(self):
        rows = [dict(r) for r in CLEAN_ROWS]
        rows[0]["Link_to_Coverage"] = "cg_new.cp_x"
        write_vplan(self.ws.vplan, rows)
        out = self.diff()
        self.assertIn("vPlan: +0 -0 ~0", out)
        self.assertIn("other columns changed: F1", out)

    def test_added_column_is_reported(self):
        write_vplan(self.ws.vplan, CLEAN_ROWS, cols=["Feature_ID", "Feature", "Description", "Verification_Goal",
                                                   "Method", "Link_to_Coverage", "Gen"])
        self.assertIn("vPlan columns added: Gen", self.diff())


if __name__ == "__main__":
    unittest.main()
