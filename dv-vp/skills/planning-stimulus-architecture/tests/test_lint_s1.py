import unittest

from helpers import CLEAN_ROWS, StageCase, Workspace, build_clean, run, write_vplan

F1, F2 = {"Feature_ID": "F1"}, {"Feature_ID": "F2"}


class TestLintStage1(StageCase, unittest.TestCase):
    STAGE = 1

    def test_missing_row(self):
        ws = build_clean(1)
        try:
            write_vplan(ws.vplan, CLEAN_ROWS + [{"Feature_ID": "F5", "Description": "new", "Method": "sim"}])
            self.assertIn(("ERROR", "s1/missing-row"), ws.codes(1))
        finally:
            ws.cleanup()

    def test_orphan_row(self):
        self.ws.ok(self.ws.add("stim_plan", 1, Feature_ID="F99", Group="G1", Entry="E-INIT", Structure="S-BASIC",
                               Control="C-RAND", Ops="x", Status="classified"))
        self.assertCode("ERROR", "s1/orphan-row")

    def test_missing_axis(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Structure=""))
        self.assertCode("ERROR", "s1/missing-axis")

    def test_needs_input_row_needs_no_axes(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Entry="", Structure="", Control="", Status="needs-input"))
        self.assertEqual(self.ws.lint(1)[1]["errors"], 0)

    def test_nosim_mismatch(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Status="nosim"))
        self.assertCode("ERROR", "s1/nosim-mismatch")

    def test_response_side_warning(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F2, Entry="E-INIT"))
        self.assertCode("WARN", "s1/resp-side")

    def test_preload_on_fsm_warning(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F2, Control="C-PRELOAD"))
        self.assertCode("WARN", "s1/preload-fsm")

    def test_ops_empty_warning(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Ops=""))
        self.assertCode("WARN", "s1/ops-empty")

    def test_external_write_is_an_error(self):
        p = self.ws.stim / "stim_plan.csv"
        p.write_text(p.read_text().replace("G1", "G7"))
        self.assertCode("ERROR", "ext/external-write")

    def test_text_output_and_exit_code(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Structure=""))
        p = run("lint", f"--dir={self.ws.stim}", "--stage=1")
        self.assertEqual(p.returncode, 1)
        self.assertIn("ERROR [s1/missing-axis] F1", p.stdout)
        self.assertIn("lint stage 1: 1 error(s)", p.stdout)

    def findings(self, stage=1):
        return self.ws.lint(stage)[1]["findings"]

    def test_doorbell_text_is_not_response_side(self):
        write_vplan(self.ws.vplan, [dict(CLEAN_ROWS[0], Description="host rings the doorbell")] + CLEAN_ROWS[1:])
        self.assertFalse([f for f in self.findings() if f["code"] == "s1/resp-side" and f["where"] == "F1"])

    def test_quiesce_hint(self):
        write_vplan(self.ws.vplan, [dict(CLEAN_ROWS[0], Description="all_idle reported once drained")]
                    + CLEAN_ROWS[1:])
        self.assertTrue([f for f in self.findings() if f["code"] == "s1/quiesce-hint" and f["where"] == "F1"])

    def test_entry_may_name_its_agent(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F2, Entry="E-PEER@bus|E-SIG"))
        self.assertEqual(self.ws.lint(1)[1]["errors"], 0)

    def test_entry_agent_must_be_in_agents(self):
        p = self.ws.set("stim_plan", 1, F2, Entry="E-PEER@dma")
        self.assertNotEqual(p.returncode, 0)
        self.assertIn("dma", p.stdout + p.stderr)


class TestLintRobustness(StageCase, unittest.TestCase):
    STAGE = 1

    def test_duplicate_keys_and_broken_header_are_findings_not_crashes(self):
        path = self.ws.stim / "stim_plan.csv"
        lines = path.read_text().splitlines()
        path.write_text("\n".join(lines + [lines[1]]) + "\n")
        self.assertIn(("ERROR", "schema/dup-key"), self.ws.codes(1))
        path.write_text(path.read_text().replace(",Status,", ",", 1))
        rc, data = self.ws.lint(1)
        self.assertEqual(rc, 1)
        self.assertIn(("ERROR", "schema/header"), {(f["level"], f["code"]) for f in data["findings"]})

    def test_lint_waits_for_an_inflight_write(self):
        import subprocess, sys, time
        from helpers import TOOL
        writer = subprocess.Popen([sys.executable, "-c", f"""
import sys, time
sys.path.insert(0, {str(TOOL.parent)!r})
from stimlib import store
d = {str(self.ws.stim)!r}
with store.locked(d):
    meta = store.load_meta(d)
    rows = store.read_table(d, "stim_plan")
    rows[0]["Notes"] = "mid-write"
    data = store.serialize("stim_plan", rows)
    open(store.table_path(d, "stim_plan"), "wb").write(data)
    time.sleep(1.0)
    meta["tables"]["stim_plan"] = store.sha(data)
    store.save_meta(d, meta)
"""])
        time.sleep(0.3)
        codes = self.ws.codes(1)
        writer.wait()
        self.assertNotIn(("ERROR", "ext/external-write"), codes)

    def test_padded_feature_id_in_vplan_matches(self):
        ws = Workspace(rows=None)
        try:
            ws.vplan.write_text("Feature_ID,Description,Method\nF1 ,write,sim\n")
            ws.ok(ws.init())
            ws.ok(ws.add("stim_plan", 1, Feature_ID="F1", Group="G", Entry="E-INIT", Structure="S-BASIC",
                         Control="C-RAND", Agents="bus", Ops="w", Status="classified"))
            codes = ws.codes(1)
            self.assertNotIn(("ERROR", "s1/missing-row"), codes)
            self.assertNotIn(("ERROR", "s1/orphan-row"), codes)
        finally:
            ws.cleanup()


if __name__ == "__main__":
    unittest.main()
