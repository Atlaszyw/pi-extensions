import sys
import unittest

from helpers import TOOL

sys.path.insert(0, str(TOOL.parent))
from chklib import logs  # noqa: E402

DISPLAY = "[CHK:CHK_ARB_001] @35000 gnt wrong\n[CHK_STAT:CHK_ARB_001] act=4 fail=3\n"
UVM = ("UVM_ERROR tb.sv(12) @ 25000: reporter [CHK] [CHK:CHK_ORD_001] @25000 out of order\n"
       "[CHK_STAT:CHK_ORD_001] act=2 fail=1\n")


class Logs(unittest.TestCase):
    def test_parse_uvm_and_display_lines(self):
        fails, stats, _ = logs.parse_log(DISPLAY + UVM)
        self.assertEqual([(f["id"], f["time"], f["msg"]) for f in fails],
                         [("CHK_ARB_001", 35000, "gnt wrong"), ("CHK_ORD_001", 25000, "out of order")])
        self.assertEqual(stats["CHK_ARB_001"], {"act": 4, "fail": 3})
        self.assertEqual(stats["CHK_ORD_001"], {"act": 2, "fail": 1})

    def test_merge_takes_min_first_time(self):
        a = logs.parse_log(DISPLAY)[:2]
        b = logs.parse_log("[CHK:CHK_ARB_001] @25000 early\n[CHK_STAT:CHK_ARB_001] act=3 fail=1\n")[:2]
        failures, act = logs.merge({1: a, 2: b})
        self.assertEqual(failures["CHK_ARB_001"], {"first_time": 25000, "first_seed": 2, "count": 4, "msg": "early"})
        self.assertEqual(act["CHK_ARB_001"], {"act": 7, "fail": 4})

    def test_unknown_id_collected(self):
        _, _, unk = logs.parse_log(DISPLAY + UVM, known={"CHK_ARB_001"})
        self.assertEqual(unk, {"CHK_ORD_001"})
        self.assertEqual(logs.parse_log(DISPLAY)[2], set())


if __name__ == "__main__":
    unittest.main()
