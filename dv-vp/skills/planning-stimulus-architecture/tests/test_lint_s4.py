import unittest

from helpers import CONTRACT, StageCase

WB = {"Feature_ID": "F1", "Op": "write burst"}


class TestLintStage4(StageCase, unittest.TestCase):
    STAGE = 4

    def lib(self, sid, **cols):
        self.ws.ok(self.ws.set("stim_seqlib", 4, {"Seq_ID": sid}, **cols))

    def test_op_unmapped(self):
        self.ws.ok(self.ws.delete("stim_ops_map", 4, WB))
        self.assertCode("ERROR", "s4/op-unmapped")

    def test_opsmap_orphan(self):
        self.ws.ok(self.ws.add("stim_ops_map", 4, Feature_ID="F1", Op="teleport", Seq_ID="write_burst"))
        self.assertCode("ERROR", "s4/opsmap-orphan")

    def test_opsmap_must_target_l1_or_l2(self):
        self.ws.ok(self.ws.set("stim_ops_map", 4, WB, Seq_ID="bus_eng"))
        self.assertCode("ERROR", "s4/opsmap-bad-seq")

    def test_l2_needs_full_contract(self):
        self.lib("wait_quiesce", Contract="reset_safe=1")
        self.assertCode("ERROR", "s4/l2-no-contract")

    def test_calls_unknown(self):
        self.lib("write_burst", Calls="nope")
        self.assertCode("ERROR", "s4/calls-unknown")

    def test_l2_may_not_call_eng(self):
        self.lib("write_burst", Calls="bus_eng")
        self.assertCode("ERROR", "s4/calls-layer")

    def test_duplicate_suspect(self):
        self.ws.ok(self.ws.add("stim_seqlib", 4, Seq_ID="write_burst2", Layer="L2", Agents="bus",
                               Knobs="n_items:int:4:[1:16]", Pre="ST_IDLE", Post="ST_IDLE", Contract=CONTRACT,
                               Reuse_Scope="module", Intent="also writes"))
        self.assertCode("WARN", "s4/dup-suspect")


class TestLintStage4Slave(StageCase, unittest.TestCase):
    STAGE = 4

    def test_l2_may_not_call_slave_l1(self):
        self.ws.ok(self.ws.set("stim_seqlib", 4, {"Seq_ID": "write_burst"}, Calls="bus_rsp_seq"))
        self.assertCode("ERROR", "s4/calls-slave-l1")


if __name__ == "__main__":
    unittest.main()
