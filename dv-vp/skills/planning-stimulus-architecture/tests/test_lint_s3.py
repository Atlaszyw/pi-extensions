import unittest

from helpers import StageCase


class TestLintStage3(StageCase, unittest.TestCase):
    STAGE = 3

    def infra(self, iid, **cols):
        self.ws.ok(self.ws.set("stim_infra", 3, {"Infra_ID": iid}, **cols))

    def test_entry_uncovered(self):
        self.infra("bus_eng", Entry="E-STREAM")
        self.assertCode("ERROR", "s3/entry-uncovered")

    def test_error_rows_need_an_injection_channel(self):
        self.ws.ok(self.ws.set("stim_plan", 1, {"Feature_ID": "F1"}, Structure="S-BASIC|S-ERR"))
        self.assertCode("ERROR", "s3/err-no-channel")

    def test_injection_channel_must_name_an_inject_field(self):
        self.infra("bus_peer", Injection_Channels="item:bus_item.payload")
        self.assertCode("ERROR", "s3/inject-field-unknown")

    def test_peer_needs_consistency_rules(self):
        self.infra("bus_peer", Consistency_Rules="")
        self.assertCode("ERROR", "s3/peer-no-rules")

    def test_trig_rows_need_a_probe(self):
        self.ws.ok(self.ws.delete("stim_infra", 3, {"Infra_ID": "fsm_probe"}))
        self.assertCode("ERROR", "s3/trig-no-probe")

    def test_uses_l1_must_exist(self):
        self.infra("bus_eng", Uses_L1="nope_seq")
        self.assertCode("ERROR", "s3/uses-l1-unknown")

    def test_preset_must_target_an_engine(self):
        self.infra("peer_slow_ooo", Preset_Of="fsm_probe")
        self.assertCode("ERROR", "s3/preset-of-unknown")

    def test_engine_needs_eng_seq(self):
        self.ws.ok(self.ws.delete("stim_seqlib", 3, {"Seq_ID": "bus_eng"}))
        self.assertCode("ERROR", "s3/eng-missing")

    def test_eng_seq_needs_infra(self):
        self.ws.ok(self.ws.add("stim_seqlib", 3, Seq_ID="ghost_eng", Layer="ENG", Reuse_Scope="module", Intent="x"))
        self.assertCode("ERROR", "s3/eng-orphan")

    def test_probe_path_not_in_rtl_warns(self):
        self.infra("fsm_probe", Interfaces="dut.nope_q")
        self.assertCode("WARN", "s3/probe-not-in-rtl")

    def test_clock_reset_entry_is_not_bound_to_the_bus_agent(self):
        self.ws.ok(self.ws.set("stim_plan", 1, {"Feature_ID": "F1"}, Entry="E-INIT|E-CLKRST"))
        self.ws.ok(self.ws.add("stim_infra", 3, Infra_ID="clk", Kind="clkrst", Entry="E-CLKRST",
                               Interfaces="clk_rst_if"))
        self.assertNotIn(("ERROR", "s3/entry-uncovered"), self.ws.codes(3))


if __name__ == "__main__":
    unittest.main()
