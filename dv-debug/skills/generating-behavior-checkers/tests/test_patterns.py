"""The reference patterns of writing-behavior-checkers (reference/patterns/*.sv) are what stage-3 agents copy,
so each one must (1) compile with slang against the scaffold's chk_pkg, (2) pass the stage-3 gate when it is
installed as a checker (labels a_/c_/chk_register, no raw [CHK: lines, no forbidden SVA), and (3) follow the
conventions the gate cannot see (one module + its bind per file, reporting only through chk_pkg, chk_on() only
called once and stored)."""
import os
import sys
import pathlib
import re
import shutil
import subprocess
import tempfile
import unittest

from helpers import TOOL, Work, run

SKILLS = TOOL.parent.parent
PATTERNS = SKILLS / "writing-behavior-checkers" / "reference" / "patterns"
TEMPLATES = TOOL.parent / "chklib" / "templates"
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from chklib.lint import find_slang  # noqa: E402
SLANG = find_slang()
UVM_SRC = os.environ.get("CHKGEN_UVM_SRC", "/home/main/Projects/uvm_learn/src")

EXPECTED = {"ord_seq.sv", "lat_exact.sv", "disp_qualified.sv", "arb_prio.sv", "gate_never.sv", "cap_shadow.sv",
            "once_track.sv", "cancel_after.sv", "cnt_shadow.sv", "lossy_count.sv", "race_order.sv", "eot_final.sv",
            "uvm_comp_tracker.sv"}
UVM_PATTERNS = {"uvm_comp_tracker.sv"}

# Stand-in for the DUT every sva_bind pattern binds to: one variable per signal a bind statement connects.
# Its vocabulary is deliberately unrelated to any fixture (see test_neutral_vocabulary).
DEMO_DUT = """
module demo_dut (input logic clk, input logic rst_n);
  logic        ch_paused [4];
  logic [3:0]  fetch_go;
  logic [2:0]  fetch_ent [4];
  logic [3:0]  ent_tag [8];
  logic [3:0]  rd_req;
  logic [3:0]  rd_tag [4];
  logic [1:0]  mode_q;
  logic [1:0]  ent_state [8];
  logic        inq_nempty;
  logic        issue_go;
  logic [3:0]  issue_id;
  logic [7:0]  req_elig;
  logic [1:0]  req_pri [8];
  logic [7:0]  req_age [8];
  logic        gnt_valid;
  logic [2:0]  gnt_idx;
  logic        buf_alloc;
  logic [2:0]  buf_alloc_idx;
  logic        buf_free;
  logic [2:0]  buf_free_idx;
  logic        in_valid, in_ready;
  logic [3:0]  in_id;
  logic [7:0]  in_tag;
  logic        out_valid, out_ready;
  logic [3:0]  out_id;
  logic [7:0]  out_tag;
  logic        flush_valid;
  logic [3:0]  flush_id;
  logic        wr_valid, wr_ready;
  logic [3:0]  wr_id;
  logic        reg_wr;
  logic [7:0]  reg_addr;
  logic [31:0] reg_wdata;
  logic [15:0] stat_q [4];
  logic [3:0]  int_stat_q;
  logic [7:0]  cfg_q;
  logic        log_valid, log_ready;
  logic [3:0]  log_id;
  logic [7:0]  log_drop_q;
endmodule
"""

# Stand-in for an existing UVM env (env.toml: env_class="demo_env", env_pkg="demo_env_pkg",
# monitors=["env.in_mon.ap", "env.out_mon.ap"]); the item type lives in a package of its own.
DEMO_ENV = """
package demo_item_pkg;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  class demo_item extends uvm_sequence_item;
    `uvm_object_utils(demo_item)
    bit         rst;
    logic [3:0] id;
    logic [7:0] tag;
    function new(string name = "demo_item");
      super.new(name);
    endfunction
  endclass
endpackage

package demo_env_pkg;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import demo_item_pkg::*;
  class demo_monitor extends uvm_monitor;
    `uvm_component_utils(demo_monitor)
    uvm_analysis_port #(demo_item) ap;
    function new(string name, uvm_component parent);
      super.new(name, parent);
      ap = new("ap", this);
    endfunction
  endclass
  class demo_env extends uvm_env;
    `uvm_component_utils(demo_env)
    demo_monitor in_mon;
    demo_monitor out_mon;
    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction
    function void build_phase(uvm_phase phase);
      super.build_phase(phase);
      in_mon  = demo_monitor::type_id::create("in_mon", this);
      out_mon = demo_monitor::type_id::create("out_mon", this);
    endfunction
  endclass
endpackage
"""

# The patterns must not pre-write the acceptance fixture's checkers: no fixture vocabulary, no colliding IDs.
FIXTURE_RTL = TOOL.parent / "fixtures" / "ctxsw_hub" / "rtl" / "ctxsw_hub.sv"
FIXTURE_WORDS = ("ctxsw", "SLOT_STATE", "静默状态", "CQ 非空", "prb_", "TRC_", "CPL_CNT", "PERI_WORDS", "IRQ_STAT",
                 "EV_RESET", "rm_evt", "hq_streak", "PREEMPT", "周边", "slot", "lane")
PATTERN_ID_MIN = 900

LINE_COMMENT_RE = re.compile(r"//[^\n]*")
BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
REGISTER_RE = re.compile(r'chk_register\s*\(\s*"(CHK_[A-Z]+_\d{3})"\s*\)')
DIRECT_REPORT_RE = re.compile(r"\$(error|fatal|warning|info|display|write|monitor|strobe)\b"
                              r"|\buvm_(error|fatal|warning|info)\b|\buvm_report_(error|fatal|warning|info)\b")
GATE_CODES = {"s3/no-artifact", "s3/label-missing", "s3/pending-active", "s3/raw-report", "s3/forbidden-sva"}


def strip_comments(text):
    return LINE_COMMENT_RE.sub("", BLOCK_COMMENT_RE.sub("", text))


def pattern_files():
    return sorted(PATTERNS.glob("*.sv")) if PATTERNS.is_dir() else []


def ids_of(path):
    return sorted(set(REGISTER_RE.findall(strip_comments(path.read_text(encoding="utf-8")))))


def slang_ok():
    return os.path.isfile(SLANG) and os.access(SLANG, os.X_OK)


class Patterns(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = pathlib.Path(self._tmp.name)

    def _write(self, name, text):
        p = self.tmp / name
        p.write_text(text, encoding="utf-8")
        return str(p)

    def _infra(self, uvm):
        pkg = (TEMPLATES / "chk_pkg.sv").read_text(encoding="utf-8")
        rep = (TEMPLATES / "chk_report.sv").read_text(encoding="utf-8")
        pkg = pkg.replace("@@UVM_DEFINE@@", "`define CHK_UVM" if uvm else "")
        rep = rep.replace("@@UVM_PKG_IMPORT@@", "  import chk_uvm_pkg::*;" if uvm else "")
        return self._write("chk_pkg.sv", pkg), self._write("chk_report.sv", rep)

    def test_all_patterns_present(self):
        names = {p.name for p in pattern_files()}
        self.assertTrue(names, f"no patterns under {PATTERNS}")
        self.assertEqual(EXPECTED - names, set(), "missing patterns")

    def test_each_pattern_compiles_with_slang(self):
        files = pattern_files()
        self.assertTrue(files, f"no patterns under {PATTERNS}")
        if not slang_ok():
            self.skipTest(f"slang not found at {SLANG}; set CHKGEN_SLANG")
        for p in files:
            with self.subTest(pattern=p.name):
                uvm = p.name in UVM_PATTERNS
                pkg, rep = self._infra(uvm)
                if uvm:
                    if not os.path.isfile(os.path.join(UVM_SRC, "uvm_pkg.sv")):
                        self.skipTest(f"UVM source not found at {UVM_SRC}; set CHKGEN_UVM_SRC")
                    cmd = [SLANG, "-I", UVM_SRC, os.path.join(UVM_SRC, "uvm_pkg.sv"), pkg,
                           self._write("demo_env.sv", DEMO_ENV), str(p), rep]
                else:
                    cmd = [SLANG, pkg, self._write("demo_dut.sv", DEMO_DUT), str(p), rep]
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
                out = r.stdout + r.stderr
                self.assertEqual(r.returncode, 0, out)
                self.assertRegex(out, r"Build succeeded: 0 errors", out)

    def test_conventions(self):
        files = pattern_files()
        self.assertTrue(files, f"no patterns under {PATTERNS}")
        for p in files:
            with self.subTest(pattern=p.name):
                code = strip_comments(p.read_text(encoding="utf-8"))
                ids = ids_of(p)
                self.assertTrue(ids, "no chk_register(\"CHK_<CAT>_<NNN>\") call")
                for cid in ids:
                    self.assertRegex(code, rf"(?<![\w$])a_{cid}\s*:\s*assert\b", f"a_{cid}: assert ... missing")
                    self.assertRegex(code, rf"(?<![\w$])c_{cid}\s*:\s*cover\b", f"c_{cid}: cover ... missing")
                    self.assertRegex(code, rf'chk_act\s*\(\s*"{cid}"\s*\)', f'chk_act("{cid}") missing')
                    self.assertRegex(code, rf'chk_fail\s*\(\s*"{cid}"', f'chk_fail("{cid}", ...) missing')
                self.assertIsNone(DIRECT_REPORT_RE.search(code), "report only through chk_pkg::chk_fail")
                for ln in code.splitlines():  # chk_on() prints a warning: call it once, keep the result in a bit
                    if re.search(r"\bchk_on\s*\(", ln):
                        self.assertRegex(ln, r"^\s*\w+\s*=\s*(chk_pkg::)?chk_on\s*\(", "chk_on() result must be stored")
                if p.name in UVM_PATTERNS:
                    self.assertRegex(code, r"\bpackage\s+chk_uvm_pkg\s*;")
                    self.assertRegex(code, r"\bclass\s+chk_env\s+extends\s+\w+")
                    self.assertRegex(code, r"\bfunction\s+void\s+connect_phase\b")
                    self.assertNotRegex(code, r"\bbind\b")
                else:
                    self.assertEqual(len(re.findall(r"^\s*module\b", code, re.M)), 1, "exactly one module")
                    m = re.search(r"\bendmodule\b(.*)$", code, re.S)
                    self.assertIsNotNone(m)
                    self.assertRegex(m.group(1), r"^\s*bind\s+demo_dut\s+\w+\s+\w+\s*\(", "bind after endmodule")

    def test_neutral_vocabulary(self):
        """IDs >= 900 and no signal or concept name of the acceptance fixture, so a stage-3 agent copying a pattern
        cannot pick up a ready-made answer for a fixture row."""
        files = pattern_files()
        self.assertTrue(files, f"no patterns under {PATTERNS}")
        rtl = strip_comments(FIXTURE_RTL.read_text(encoding="utf-8"))
        names = set(re.findall(r"\b(?:input|output|inout)\s+(?:logic|wire|bit)?\s*(?:\[[^\]]*\]\s*)*([A-Za-z_]\w*)", rtl))
        names |= set(re.findall(r"^\s*(?:logic|bit|wire|reg)\b[^;=]*?\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)*;", rtl, re.M))
        names -= {"clk", "rst_n"}
        self.assertGreater(len(names), 50, "fixture RTL declarations not found")
        for p in files:
            with self.subTest(pattern=p.name):
                text = p.read_text(encoding="utf-8")
                code = strip_comments(text)
                for cid in ids_of(p):
                    self.assertGreaterEqual(int(cid[-3:]), PATTERN_ID_MIN, f"{cid}: pattern IDs use 9xx numbers")
                for word in FIXTURE_WORDS:
                    self.assertNotIn(word, text, f"fixture vocabulary {word!r}")
                ports = set(re.findall(r"\binput\s+logic\s*(?:\[[^\]]*\]\s*)?([A-Za-z_]\w*)", code))
                ports |= set(re.findall(r"\.\s*[A-Za-z_]\w*\s*\(\s*([A-Za-z_]\w*)", code))
                ports |= set(re.findall(r"^\s*(?:logic|bit|int)\b[^;=]*?\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\]\s*)*;", code, re.M))
                self.assertEqual(sorted(ports & names), [], "signal names taken from the fixture RTL")

    def test_stage3_gate_clean(self):
        files = pattern_files()
        self.assertTrue(files, f"no patterns under {PATTERNS}")
        w = Work()
        self.addCleanup(w.cleanup)
        Work.ok(w.init())
        w.write_env()
        gen = w.root / "checkers" / "gen"
        installed = {}
        for p in files:
            name = "chk_uvm_pkg.sv" if p.name in UVM_PATTERNS else f"chk_pat_{p.stem}.sv"
            form = "uvm_comp" if p.name in UVM_PATTERNS else ("eot" if p.stem.startswith("eot") else "sva_bind")
            for cid in ids_of(p):
                self.assertNotIn(cid, installed, f"{cid} used by two patterns")
                installed[cid] = (name, form)
        Work.ok(run("scaffold", f"--dir={w.chk}"))
        for p in files:
            shutil.copy(p, gen / ("chk_uvm_pkg.sv" if p.name in UVM_PATTERNS else f"chk_pat_{p.stem}.sv"))
        for cid, (name, form) in installed.items():
            cat = cid.split("_")[1]
            Work.ok(w.add("checkers", 1, Chk_ID=cid, Category=cat, Spec_Ref="§1", Spec_Quote="x", Property="x",
                          Status="draft"))
            Work.ok(w.set("checkers", 2, {"Chk_ID": cid}, Observability="port", Map_Keys="req;gnt", Status="mapped"))
            Work.ok(w.set("checkers", 3, {"Chk_ID": cid}, Form=form, Artifact=f"checkers/gen/{name}",
                          Status="generated"))
        Work.ok(run("scaffold", f"--dir={w.chk}"))
        _, out = w.lint(3)
        bad = [f for f in out["findings"] if f["code"] in GATE_CODES]
        self.assertEqual(bad, [])


if __name__ == "__main__":
    unittest.main()
