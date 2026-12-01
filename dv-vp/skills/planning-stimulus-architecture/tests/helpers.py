"""Shared fixtures for stimplan tests. Tests drive the CLI exactly as callers do."""
import csv
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

TOOL = pathlib.Path(__file__).resolve().parent.parent / "stimplan.py"
VCOLS = ["Feature_ID", "Feature", "Description", "Verification_Goal", "Method", "Link_to_Coverage"]

ITEM_SV = """\
class bus_item extends uvm_sequence_item;
  rand bit [1:0]  chan;
  rand bit [31:0] payload;
  rand int unsigned delay;
  bit [31:0] rdata;
  constraint c_chan_legal { chan inside {[0:2]}; }
  `uvm_object_utils(bus_item)
  function new(string name = "bus_item");
    super.new(name);
  endfunction
endclass
"""


def run(*args):
    return subprocess.run([sys.executable, str(TOOL), *map(str, args)], capture_output=True, text=True)


def write_vplan(path, rows, cols=VCOLS, bom=False, crlf=False):
    with open(path, "w", newline="", encoding="utf-8-sig" if bom else "utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols, lineterminator="\r\n" if crlf else "\n")
        w.writeheader()
        for r in rows:
            w.writerow({c: r.get(c, "") for c in cols})


class Workspace:
    """A temp dir holding vplan.csv, rtl/, agent/ and (after init) stim/."""

    def __init__(self, rows=None, cols=VCOLS, rtl="module dut(input logic clk); endmodule\n", agent=ITEM_SV):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self._tmp.name)
        self.vplan = self.root / "vplan.csv"
        write_vplan(self.vplan, rows if rows is not None else
                    [{"Feature_ID": "F1", "Description": "basic write", "Method": "sim"}], cols)
        (self.root / "rtl").mkdir()
        (self.root / "rtl" / "dut.sv").write_text(rtl)
        (self.root / "agent").mkdir()
        (self.root / "agent" / "bus_item.sv").write_text(agent)
        self.stim = self.root / "stim"

    def clone(self):
        """Copy only stim/ into a fresh temp dir; inputs stay shared and must not be mutated."""
        c = Workspace.__new__(Workspace)
        c._tmp = tempfile.TemporaryDirectory()
        c.root, c.vplan = self.root, self.vplan
        c.stim = pathlib.Path(c._tmp.name) / "stim"
        shutil.copytree(self.stim, c.stim)
        return c

    def cleanup(self):
        self._tmp.cleanup()

    def init(self, *extra, vplan=None):
        return run("init", f"--vplan={vplan or self.vplan}", f"--rtl={self.root / 'rtl'}",
                   f"--agent-src={self.root / 'agent'}", f"--out={self.stim}", *extra)

    def add(self, table, stage, **cols):
        return run("add", table, f"--dir={self.stim}", f"--as-stage={stage}",
                   *[f"--set={k}={v}" for k, v in cols.items()])

    def set(self, table, stage, key, **cols):
        return run("set", table, f"--dir={self.stim}", f"--as-stage={stage}",
                   *[f"--key={k}={v}" for k, v in key.items()], *[f"--set={k}={v}" for k, v in cols.items()])

    def delete(self, table, stage, key):
        return run("delete", table, f"--dir={self.stim}", f"--as-stage={stage}",
                   *[f"--key={k}={v}" for k, v in key.items()])

    def query(self, table, *extra):
        p = run("query", table, f"--dir={self.stim}", "--json", *extra)
        assert p.returncode == 0, p.stderr
        return json.loads(p.stdout)

    def lint(self, stage):
        p = run("lint", f"--dir={self.stim}", f"--stage={stage}", "--json")
        assert p.returncode in (0, 1), p.stderr
        return p.returncode, json.loads(p.stdout)

    def codes(self, stage):
        return {(f["level"], f["code"]) for f in self.lint(stage)[1]["findings"]}

    @staticmethod
    def ok(p):
        assert p.returncode == 0, f"exit {p.returncode}\nstdout:{p.stdout}\nstderr:{p.stderr}"
        return p


# ---- a minimal plan that is lint-clean at every stage -------------------------

CLEAN_ROWS = [
    {"Feature_ID": "F1", "Feature": "write", "Description": "master issues write traffic", "Method": "sim",
     "Link_to_Coverage": "cg_xfer.cp_len"},
    {"Feature_ID": "F2", "Feature": "peer", "Description": "peer FSM responds with done handshake", "Method": "sim"},
    {"Feature_ID": "F3", "Feature": "deep", "Description": "unreachable deep corner", "Method": "sim"},
    {"Feature_ID": "F4", "Feature": "formal only", "Description": "onehot invariant", "Method": "formal"},
]
CLEAN_RTL = "module dut(input logic clk);\n  logic [1:0] state_q;\nendmodule\n"
CONTRACT = "is_background=0;needs_exclusive=0;changes_config=0;reset_safe=1;excludes_lifecycle=0"
ITEM = dict(Agent="bus", Item="bus_item")

STEPS = {
    1: [
        ("add", "stim_plan", 1, dict(Feature_ID="F1", Group="G1", Entry="E-INIT", Structure="S-BASIC",
                                     Control="C-RAND", Driver_Side="INIT", Agents="bus", Ops="write burst",
                                     Status="classified")),
        ("add", "stim_plan", 1, dict(Feature_ID="F2", Group="G1", Entry="E-PEER", Structure="S-INTERLEAVE|S-QUIESCE",
                                     Control="C-TRIG", Driver_Side="RESP", Agents="bus",
                                     Ops="respond done;wait quiesce", Status="classified")),
        ("add", "stim_plan", 1, dict(Feature_ID="F3", Group="G1", Control="C-NOSIM", Status="nosim",
                                     Notes="needs formal")),
    ],
    2: [
        ("add", "stim_items", 2, dict(ITEM, Field="chan", Origin="agent", Group="PROTO", Type="bit [1:0]", Rand="y",
                                      Range="[0:2]", Legal_Constraint="c_chan_legal: chan <= 2",
                                      Default_Dist="c_chan_dist: uniform", Source="agent")),
        ("add", "stim_items", 2, dict(ITEM, Field="payload", Origin="agent", Group="PROTO", Type="bit [31:0]",
                                      Rand="y", Range="[0:'hFFFFFFFF]", Legal_Constraint="c_payload_legal: any",
                                      Default_Dist="c_payload_dist: 0 and max weighted", Source="rtl")),
        ("add", "stim_items", 2, dict(ITEM, Field="delay", Origin="agent", Group="TIMING", Type="int unsigned",
                                      Rand="y", Range="[0:16]", Legal_Constraint="c_delay_legal: delay <= 16",
                                      Default_Dist="c_delay_dist: 0 weighted", Driver_Req="existing", Source="rtl")),
        ("add", "stim_items", 2, dict(ITEM, Field="rdata", Origin="agent", Group="RSP", Type="bit [31:0]", Rand="n",
                                      Source="agent")),
        ("add", "stim_items", 2, dict(ITEM, Field="txn_id", Origin="ext", Group="CTRL", Type="int unsigned", Rand="n",
                                      Driver_Req="engine assigns; driver echoes it on the response", Source="vplan")),
        ("add", "stim_items", 2, dict(ITEM, Field="err_kind", Origin="ext", Group="INJECT", Type="err_e", Rand="y",
                                      Range="{NONE,BAD_CHAN}", Default_Dist="c_err_dist: NONE:=100",
                                      Paired_Legal="BAD_CHAN->c_chan_legal", Driver_Req="drive chan=3 when BAD_CHAN",
                                      Source="vplan")),
        ("add", "stim_items", 2, dict(ITEM, Field="t_done", Origin="ext", Group="OBS", Type="time", Rand="n",
                                      Driver_Req="monitor stamps completion time", Source="vplan")),
        ("add", "stim_seqlib", 2, dict(Seq_ID="bus_write_seq", Layer="L1", Agents="bus", Item="bus_item",
                                       Role="master", Knobs="n_items:int:1:[1:16];delay:int:0:[0:16]",
                                       Reuse_Scope="agent", Intent="issue writes")),
        ("add", "stim_seqlib", 2, dict(Seq_ID="bus_rsp_seq", Layer="L1", Agents="bus", Item="bus_item", Role="slave",
                                       Knobs="delay:int:0:[0:16]", Reuse_Scope="agent", Intent="answer one request")),
    ],
    3: [
        ("add", "stim_infra", 3, dict(Infra_ID="bus_eng", Kind="engine", Entry="E-INIT", Interfaces="bus",
                                      Policies="max_outstanding:[1:8]:1 weighted", Uses_L1="bus_write_seq")),
        ("add", "stim_infra", 3, dict(Infra_ID="bus_peer", Kind="peer", Entry="E-PEER", Interfaces="bus",
                                      Policies="latency:[0:20]:0 and 20 weighted;order:{IN,OOO}:IN",
                                      Injection_Channels="item:bus_item.err_kind",
                                      Consistency_Rules="idle stays low while busy", Uses_L1="bus_rsp_seq")),
        ("add", "stim_infra", 3, dict(Infra_ID="peer_slow_ooo", Kind="preset", Preset_Of="bus_peer",
                                      Policies="latency:[10:20]:uniform;order:{OOO}:OOO")),
        ("add", "stim_infra", 3, dict(Infra_ID="fsm_probe", Kind="probe", Interfaces="dut.state_q")),
        ("add", "stim_seqlib", 3, dict(Seq_ID="bus_eng", Layer="ENG", Agents="bus",
                                       Knobs="max_outstanding:int:1:[1:8]", Reuse_Scope="agent",
                                       Intent="issue engine")),
        ("add", "stim_seqlib", 3, dict(Seq_ID="bus_peer", Layer="ENG", Agents="bus", Knobs="latency:int:0:[0:20]",
                                       Reuse_Scope="module", Intent="peer model")),
    ],
    4: [
        ("add", "stim_seqlib", 4, dict(Seq_ID="boot", Layer="L2", Agents="bus", Pre="ST_RESET", Post="ST_IDLE",
                                       Contract=CONTRACT, Reuse_Scope="module", Intent="leave reset")),
        ("add", "stim_seqlib", 4, dict(Seq_ID="write_burst", Layer="L2", Agents="bus", Knobs="n_items:int:4:[1:16]",
                                       Calls="bus_write_seq", Pre="ST_IDLE", Post="ST_IDLE", Contract=CONTRACT,
                                       Reuse_Scope="module", Intent="burst of writes")),
        ("add", "stim_seqlib", 4, dict(Seq_ID="wait_quiesce", Layer="L2", Agents="bus",
                                       Knobs="timeout_us:int:50:[1:1000]", Pre="ST_IDLE", Post="ST_IDLE",
                                       Contract=CONTRACT, Reuse_Scope="module", Intent="wait until idle")),
        ("add", "stim_ops_map", 4, dict(Feature_ID="F1", Op="write burst", Seq_ID="write_burst")),
        ("add", "stim_ops_map", 4, dict(Feature_ID="F2", Op="respond done", Seq_ID="bus_rsp_seq")),
        ("add", "stim_ops_map", 4, dict(Feature_ID="F2", Op="wait quiesce", Seq_ID="wait_quiesce")),
    ],
    5: [
        ("add", "stim_scenarios", 5, dict(Scenario="xfer_k", Profile="rand", Layer="L3", Group="G1",
                                          Intent="random traffic", Contract=CONTRACT, Claims="bus_peer:Shared",
                                          Pre="ST_RESET", Post="ST_IDLE", L4_Role="none", Regression_Tier="ci",
                                          Weight="1")),
        ("add", "stim_scenarios", 5, dict(Scenario="xfer_k", Profile="interleave", Layer="L3", Group="G1",
                                          Intent="skewed peer latency", Contract=CONTRACT,
                                          Claims="bus_peer:Exclusive", Pre="ST_IDLE", Post="ST_IDLE",
                                          L4_Role="quiesce", Regression_Tier="nightly", Weight="2")),
        ("add", "stim_compose", 5, dict(Scenario="xfer_k", Profile="rand", Step="1", Op="SEQ", Seq_ID="boot")),
        ("add", "stim_compose", 5, dict(Scenario="xfer_k", Profile="rand", Step="2", Op="SEQ", Seq_ID="write_burst",
                                        Bindings="n_items=4")),
        ("add", "stim_compose", 5, dict(Scenario="xfer_k", Profile="interleave", Step="1", Op="POLICY",
                                        Seq_ID="bus_peer", Bindings="preset=peer_slow_ooo")),
        ("add", "stim_compose", 5, dict(Scenario="xfer_k", Profile="interleave", Step="2", Op="PAR",
                                        Seq_ID="write_burst", Bindings="n_items=8")),
        ("add", "stim_compose", 5, dict(Scenario="xfer_k", Profile="interleave", Step="3", Op="ALIGN",
                                        Seq_ID="bus_write_seq", Anchor="done_ack", Offset="{0,±1}")),
        ("add", "stim_compose", 5, dict(Scenario="xfer_k", Profile="interleave", Step="4", Op="SEQ",
                                        Seq_ID="wait_quiesce", Bindings="timeout_us=50")),
        ("set", "stim_plan", 5, ({"Feature_ID": "F1"},
                                 dict(Scenario="xfer_k", Profile="rand", Campaign_Role="none", Status="mapped"))),
        ("set", "stim_plan", 5, ({"Feature_ID": "F2"},
                                 dict(Scenario="xfer_k", Profile="interleave", Campaign_Role="quiesce",
                                      Status="mapped"))),
    ],
}


def build_clean(upto, agent=ITEM_SV):
    """A workspace filled through stage `upto`; lint at that stage reports zero errors."""
    ws = Workspace(rows=CLEAN_ROWS, rtl=CLEAN_RTL, agent=agent)
    ws.ok(ws.init())
    for stage in range(1, upto + 1):
        for verb, table, st, cols in STEPS[stage]:
            if verb == "add":
                ws.ok(ws.add(table, st, **cols))
            else:
                key, vals = cols
                ws.ok(ws.set(table, st, key, **vals))
    return ws


class StageCase:
    """Mixin: build the clean workspace once per class, hand each test a private clone."""
    STAGE = 1

    @classmethod
    def setUpClass(cls):
        cls.base = build_clean(cls.STAGE)

    @classmethod
    def tearDownClass(cls):
        cls.base.cleanup()

    def setUp(self):
        self.ws = self.base.clone()

    def tearDown(self):
        self.ws.cleanup()

    def assertCode(self, level, code, stage=None):
        codes = self.ws.codes(stage or self.STAGE)
        self.assertIn((level, code), codes, codes)

    def test_clean_workspace_has_no_errors(self):
        rc, data = self.ws.lint(self.STAGE)
        self.assertEqual((rc, data["errors"]), (0, 0), data["findings"])
