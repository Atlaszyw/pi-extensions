import unittest

from helpers import CONTRACT, StageCase

RAND2 = {"Scenario": "xfer_k", "Profile": "rand", "Step": "2"}
F1, F2 = {"Feature_ID": "F1"}, {"Feature_ID": "F2"}


class TestLintStage5(StageCase, unittest.TestCase):
    STAGE = 5

    def comp(self, scenario, profile, step, op, seq, **cols):
        self.ws.ok(self.ws.add("stim_compose", 5, Scenario=scenario, Profile=profile, Step=step, Op=op, Seq_ID=seq,
                               **cols))

    def scen(self, name, profile="p", **cols):
        row = dict(Layer="L3", Group="G1", Intent="i", Contract=CONTRACT, L4_Role="none", Regression_Tier="ci",
                   Weight="1")
        row.update(cols)
        self.ws.ok(self.ws.add("stim_scenarios", 5, Scenario=name, Profile=profile, **row))

    def test_anonymous_seq(self):
        self.comp("xfer_k", "rand", "3", "SEQ", "ghost")
        self.assertCode("ERROR", "s5/anon-seq")

    def test_compose_without_scenario(self):
        self.comp("ghost_k", "p", "1", "SEQ", "boot")
        self.assertCode("ERROR", "s5/compose-no-scenario")

    def test_l3_scenario_without_compose(self):
        self.scen("lonely_k")
        self.assertCode("ERROR", "s5/scenario-no-compose")

    def test_binding_unknown_knob(self):
        self.ws.ok(self.ws.set("stim_compose", 5, RAND2, Bindings="bogus=1"))
        self.assertCode("ERROR", "s5/binding-unknown-knob")

    def test_binding_out_of_range(self):
        self.ws.ok(self.ws.set("stim_compose", 5, RAND2, Bindings="n_items=99"))
        self.assertCode("ERROR", "s5/binding-oob")

    def test_symbolic_knob_range_is_not_an_error(self):
        self.ws.ok(self.ws.set("stim_seqlib", 4, {"Seq_ID": "write_burst"}, Knobs="n_items:int:4:[1:MAX_N]"))
        self.ws.ok(self.ws.set("stim_compose", 5, RAND2, Bindings="n_items=99"))
        self.assertNotIn(("ERROR", "s5/binding-oob"), self.ws.codes(5))

    def test_policy_must_target_eng(self):
        self.ws.ok(self.ws.set("stim_compose", 5, {"Scenario": "xfer_k", "Profile": "interleave", "Step": "1"},
                               Op="SEQ"))
        self.assertCode("ERROR", "s5/op-layer")

    def test_bg_may_not_reference_l1(self):
        self.comp("xfer_k", "rand", "3", "BG", "bus_write_seq")
        self.assertCode("ERROR", "s5/op-layer")

    def test_scenario_reference_needs_profile(self):
        self.scen("wrap_k")
        self.comp("wrap_k", "p", "1", "SEQ", "scn:xfer_k")
        self.assertCode("ERROR", "s5/scn-ref-profile")

    def test_nesting_depth_over_two(self):
        for name in ("a_k", "b_k", "c_k"):
            self.scen(name)
        self.comp("a_k", "p", "1", "SEQ", "scn:b_k", Bindings="profile=p")
        self.comp("b_k", "p", "1", "SEQ", "scn:c_k", Bindings="profile=p")
        self.comp("c_k", "p", "1", "SEQ", "boot")
        self.assertCode("ERROR", "s5/nesting")

    def test_reference_cycle(self):
        self.scen("x_k")
        self.scen("y_k")
        self.comp("x_k", "p", "1", "SEQ", "scn:y_k", Bindings="profile=p")
        self.comp("y_k", "p", "1", "SEQ", "scn:x_k", Bindings="profile=p")
        self.assertCode("ERROR", "s5/nesting")

    def test_row_still_classified(self):
        self.ws.ok(self.ws.set("stim_plan", 5, F1, Status="classified"))
        self.assertCode("ERROR", "s5/row-unmapped")

    def test_mapped_row_with_unknown_pair(self):
        self.ws.ok(self.ws.set("stim_plan", 5, F1, Profile="nope"))
        self.assertCode("ERROR", "s5/row-unmapped")

    def test_quiesce_row_needs_l4_role(self):
        self.ws.ok(self.ws.set("stim_plan", 5, F2, Campaign_Role="none"))
        self.assertCode("ERROR", "s5/l4-role-missing")

    def test_pair_role_names_unknown_scenario(self):
        self.ws.ok(self.ws.set("stim_plan", 5, F1, Campaign_Role="pair:ghost_k"))
        self.assertCode("ERROR", "s5/pair-unknown")

    def test_claim_on_unknown_infra(self):
        self.ws.ok(self.ws.set("stim_scenarios", 5, {"Scenario": "xfer_k", "Profile": "rand"}, Claims="ghost:Shared"))
        self.assertCode("ERROR", "s5/claim-unknown")

    def test_background_step_conflicts_with_policy(self):
        self.ws.ok(self.ws.set("stim_seqlib", 4, {"Seq_ID": "write_burst"}, Claims="bus_peer:Shared"))
        self.comp("xfer_k", "interleave", "5", "BG", "write_burst")
        self.assertCode("ERROR", "s5/claim-conflict")

    def test_pair_conflict(self):
        self.scen("pair_k", Layer="L4", L4_Role="pair", Pair_With="xfer_k", Claims="bus_peer:Exclusive")
        self.assertCode("ERROR", "s5/pair-conflict")

    def test_unreachable_pre_state(self):
        self.ws.ok(self.ws.set("stim_scenarios", 5, {"Scenario": "xfer_k", "Profile": "interleave"}, Pre="ST_LIMBO"))
        self.assertCode("ERROR", "s5/unreachable-pre")

    def test_unused_preset_warns(self):
        self.ws.ok(self.ws.delete("stim_compose", 5, {"Scenario": "xfer_k", "Profile": "interleave", "Step": "1"}))
        self.assertCode("WARN", "s5/preset-unused")

    def test_unused_seq_warns(self):
        self.ws.ok(self.ws.add("stim_seqlib", 4, Seq_ID="lonely", Layer="L2", Agents="bus", Pre="ST_IDLE",
                               Post="ST_IDLE", Contract=CONTRACT, Reuse_Scope="module", Intent="unused"))
        self.assertCode("WARN", "s5/unused-seq")

    def test_single_use_l2_warns(self):
        self.assertCode("WARN", "s5/l2-single-use")


class TestLintStage5Structure(StageCase, unittest.TestCase):
    STAGE = 5

    def test_compose_may_not_drive_a_slave_l1(self):
        self.ws.ok(self.ws.add("stim_compose", 5, Scenario="xfer_k", Profile="rand", Step="3", Op="PAR",
                               Seq_ID="bus_rsp_seq"))
        self.assertCode("ERROR", "s5/slave-l1-direct")

    def test_l3_needs_contract_and_states(self):
        self.ws.ok(self.ws.set("stim_scenarios", 5, {"Scenario": "xfer_k", "Profile": "rand"}, Contract="", Pre=""))
        self.assertCode("ERROR", "s5/l3-no-contract")

    def test_l4_is_registry_data_not_composition(self):
        self.ws.ok(self.ws.add("stim_scenarios", 5, Scenario="camp_k", Profile="p", Layer="L4", Group="G1",
                               Intent="i", L4_Role="stress", Regression_Tier="weekly", Weight="1"))
        self.ws.ok(self.ws.add("stim_compose", 5, Scenario="camp_k", Profile="p", Step="1", Op="SEQ", Seq_ID="boot"))
        self.assertCode("ERROR", "s5/l4-composed")

    def test_race_row_needs_align(self):
        self.ws.ok(self.ws.set("stim_plan", 1, {"Feature_ID": "F1"}, Structure="S-RACE"))
        self.assertCode("ERROR", "s5/race-no-align")

    def test_race_row_with_align_is_clean(self):
        self.ws.ok(self.ws.set("stim_plan", 1, {"Feature_ID": "F2"}, Structure="S-RACE|S-QUIESCE"))
        self.assertNotIn(("ERROR", "s5/race-no-align"), self.ws.codes(5))

    def test_race_align_offsets_must_cover_zero(self):
        self.ws.ok(self.ws.set("stim_plan", 1, {"Feature_ID": "F2"}, Structure="S-RACE|S-QUIESCE"))
        self.ws.ok(self.ws.set("stim_compose", 5, {"Scenario": "xfer_k", "Profile": "interleave", "Step": "3"},
                               Offset="±2"))
        self.assertCode("ERROR", "s5/race-offset")

    def test_meta_key_on_wrong_op(self):
        self.ws.ok(self.ws.set("stim_compose", 5, {"Scenario": "xfer_k", "Profile": "rand", "Step": "2"},
                               Bindings="n_items=4,repeat=3"))
        self.assertCode("ERROR", "s5/meta-misuse")

    def test_policy_needs_bindings(self):
        self.ws.ok(self.ws.set("stim_compose", 5, {"Scenario": "xfer_k", "Profile": "interleave", "Step": "1"},
                               Bindings=""))
        self.assertCode("ERROR", "s5/policy-empty")


if __name__ == "__main__":
    unittest.main()
