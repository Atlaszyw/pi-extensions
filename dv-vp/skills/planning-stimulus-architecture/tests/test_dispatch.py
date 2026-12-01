import unittest

from helpers import TOOL, Workspace, run


class TestDispatch(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.ws.ok(self.ws.init())

    def tearDown(self):
        self.ws.cleanup()

    def doc(self, stage):
        p = run("dispatch", f"--dir={self.ws.stim}", f"--stage={stage}")
        self.assertEqual(p.returncode, 0, p.stderr)
        path = p.stdout.strip()
        self.assertTrue(path.endswith(f"dispatch_stage{stage}.md"))
        with open(path, encoding="utf-8") as f:
            return f.read()

    def test_writer_stage(self):
        text = self.doc(2)
        self.assertIn("designing-transaction-layer", text)
        self.assertIn("--as-stage=2", text)
        self.assertIn(f"python3 {TOOL} lint --dir=", text)
        self.assertIn("--stage=2", text)
        self.assertIn("stim_items", text)

    def test_warn_is_answered_in_writing_not_by_new_artifacts(self):
        text = self.doc(5)
        self.assertIn("不得为了消除 WARN", text)
        self.assertIn("跑完 lint 后立即", text)

    def test_tells_writers_to_quote_multi_values(self):
        self.assertIn("--set='Agents=a|b'", self.doc(1))

    def test_audit_stage_is_read_only(self):
        text = self.doc(6)
        self.assertIn("本阶段只读", text)
        self.assertNotIn("--as-stage", text)

    def test_lists_only_earlier_reports(self):
        (self.ws.stim / "stage1_classification_report.md").write_text("r")
        self.assertIn("- 前序报告：`", self.doc(2))
        self.assertIn("- 前序报告：无", self.doc(1))

if __name__ == "__main__":
    unittest.main()
