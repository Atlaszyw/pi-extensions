import unittest

from helpers import ITEM_SV, StageCase, build_clean

F1 = {"Feature_ID": "F1"}


class TestLintStage2(StageCase, unittest.TestCase):
    STAGE = 2

    def item(self, field, **cols):
        self.ws.ok(self.ws.set("stim_items", 2, {"Item": "bus_item", "Field": field}, **cols))

    def drop(self, field):
        self.ws.ok(self.ws.delete("stim_items", 2, {"Item": "bus_item", "Field": field}))

    def test_agent_without_items(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Agents="bus|dma"))
        self.assertCode("ERROR", "s2/agent-no-items")

    def test_scan_missing(self):
        self.drop("payload")
        self.assertCode("ERROR", "s2/scan-missing")

    def test_scan_extra(self):
        self.ws.ok(self.ws.add("stim_items", 2, Agent="bus", Item="bus_item", Field="ghost", Origin="agent",
                               Group="PROTO", Type="bit", Rand="y", Range="[0:1]", Default_Dist="d", Source="agent"))
        self.assertCode("WARN", "s2/scan-extra")

    def test_ext_duplicates_existing_field(self):
        self.item("chan", Origin="ext")
        self.assertCode("ERROR", "s2/ext-dup")

    def test_timing_range_excludes_zero(self):
        self.item("delay", Range="[1:16]")
        self.assertCode("ERROR", "s2/timing-no-zero")

    def test_symbolic_range_warns_instead_of_failing(self):
        self.item("delay", Range="[0:MAX_DLY]")
        codes = self.ws.codes(2)
        self.assertIn(("WARN", "s2/range-unparsed"), codes)
        self.assertNotIn(("ERROR", "s2/timing-no-zero"), codes)

    def test_inject_without_none(self):
        self.item("err_kind", Range="{BAD_CHAN}")
        self.assertCode("ERROR", "s2/inject-no-none")

    def test_inject_without_paired_legal(self):
        self.item("err_kind", Paired_Legal="")
        self.assertCode("ERROR", "s2/paired-legal-missing")

    def test_paired_legal_names_unknown_constraint(self):
        self.item("err_kind", Paired_Legal="BAD_CHAN->c_nope_legal")
        self.assertCode("ERROR", "s2/paired-legal-unknown")

    def test_obs_field_must_not_be_rand(self):
        self.item("t_done", Rand="y")
        self.assertCode("ERROR", "s2/obs-rand")

    def test_peer_traffic_needs_txn_id(self):
        self.drop("txn_id")
        self.assertCode("ERROR", "s2/no-txn-id")

    def test_driver_req_required(self):
        self.item("delay", Driver_Req="")
        self.assertCode("ERROR", "s2/driver-req-empty")

    def test_role_without_l1(self):
        self.ws.ok(self.ws.delete("stim_seqlib", 2, {"Seq_ID": "bus_rsp_seq"}))
        self.assertCode("ERROR", "s2/role-no-l1")

    def test_l1_knob_must_be_item_field(self):
        self.ws.ok(self.ws.set("stim_seqlib", 2, {"Seq_ID": "bus_write_seq"},
                               Knobs="n_items:int:1:[1:16];bogus:int:0:[0:1]"))
        self.assertCode("ERROR", "s2/l1-bad-knob")

    def test_l1_unknown_item(self):
        self.ws.ok(self.ws.set("stim_seqlib", 2, {"Seq_ID": "bus_write_seq"}, Item="ghost_item"))
        self.assertCode("ERROR", "s2/l1-unknown-item")

    def test_inferred_source_warns(self):
        self.item("payload", Source="inferred")
        self.assertCode("WARN", "s2/inferred")

    def test_err_rows_without_inject_fields_warn(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Structure="S-BASIC|S-ERR"))
        self.drop("err_kind")
        self.assertCode("WARN", "s2/err-no-inject")

    def test_clean_item_has_no_macro_warning(self):
        self.assertNotIn(("WARN", "s2/scan-macros"), self.ws.codes(2))

    def test_symbolic_inject_range_warns(self):
        self.item("err_kind", Range="[0:ERR_MAX]")
        codes = self.ws.codes(2)
        self.assertIn(("WARN", "s2/range-unparsed"), codes)
        self.assertNotIn(("ERROR", "s2/inject-no-none"), codes)

    def test_pipe_separated_inject_range_accepted(self):
        self.item("err_kind", Range="NONE|BAD_CHAN")
        self.assertNotIn(("ERROR", "s2/inject-no-none"), self.ws.codes(2))

    def test_item_shared_by_two_agents(self):
        self.ws.ok(self.ws.set("stim_plan", 1, F1, Agents="bus2"))
        for f in ("chan", "payload", "delay", "rdata", "txn_id", "err_kind", "t_done"):
            self.item(f, Agent="bus|bus2")
        self.ws.ok(self.ws.set("stim_seqlib", 2, {"Seq_ID": "bus_write_seq"}, Agents="bus|bus2"))
        rc, data = self.ws.lint(2)
        self.assertEqual(data["errors"], 0, data["findings"])


class TestScanMacros(unittest.TestCase):
    def test_macro_declared_fields_warn(self):
        agent = ITEM_SV.replace("  `uvm_object_utils(bus_item)",
                                "  `gen_field(rand bit [7:0], extra)\n  `uvm_object_utils(bus_item)")
        ws = build_clean(2, agent=agent)
        try:
            self.assertIn(("WARN", "s2/scan-macros"), ws.codes(2))
        finally:
            ws.cleanup()


class TestLintStage2Extra(StageCase, unittest.TestCase):
    STAGE = 2

    def test_rand_mismatch_with_source(self):
        self.ws.ok(self.ws.set("stim_items", 2, {"Item": "bus_item", "Field": "rdata"}, Rand="y"))
        self.assertCode("ERROR", "s2/rand-mismatch")

    def test_qualified_entry_limits_roles_to_its_agent(self):
        self.ws.ok(self.ws.add("stim_items", 2, Agent="aux", Item="aux_item", Field="x", Origin="ext",
                               Group="PROTO", Type="bit", Rand="y", Range="[0:1]", Default_Dist="d", Source="vplan"))
        self.ws.ok(self.ws.set("stim_plan", 1, {"Feature_ID": "F2"}, Agents="bus|aux", Entry="E-PEER@bus|E-INIT@aux",
                               Structure="S-QUIESCE"))
        where = {(f["code"], f["where"]) for f in self.ws.lint(2)[1]["findings"]}
        self.assertIn(("s2/role-no-l1", "aux:master"), where)
        self.assertNotIn(("s2/role-no-l1", "aux:slave"), where)
        self.assertNotIn(("s2/no-txn-id", "aux"), where)


if __name__ == "__main__":
    unittest.main()
