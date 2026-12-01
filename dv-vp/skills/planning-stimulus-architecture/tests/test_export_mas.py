import unittest

from helpers import build_clean, run


class TestExportMas(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ws = build_clean(5)
        out = cls.ws.root / "mas.md"
        p = run("export-mas", f"--dir={cls.ws.stim}", f"--out={out}")
        assert p.returncode == 0, p.stderr
        cls.text = out.read_text(encoding="utf-8")

    @classmethod
    def tearDownClass(cls):
        cls.ws.cleanup()

    def test_all_sections_present(self):
        for n in range(1, 11):
            self.assertIn(f"## X.{n} ", self.text)

    def test_transaction_layer(self):
        self.assertIn("#### bus_item（扩展子类 `bus_item_ext`", self.text)
        self.assertIn("| err_kind | drive chan=3 when BAD_CHAN |", self.text)
        self.assertNotIn("| delay | existing |", self.text)

    def test_composition_and_scripts(self):
        self.assertIn("组合 `xfer_k:interleave`", self.text)
        self.assertIn("| xfer_k:interleave | 1 | bus_peer | preset=peer_slow_ooo |", self.text)
        self.assertIn("| xfer_k:interleave | 3 | bus_write_seq | done_ack | {0,±1} |", self.text)

    def test_traceability(self):
        self.assertIn("| F1 | xfer_k:rand | boot, bus_write_seq, write_burst | cg_xfer.cp_len |", self.text)

if __name__ == "__main__":
    unittest.main()
