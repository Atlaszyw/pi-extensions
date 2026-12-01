import json
import pathlib
import tempfile
import unittest

from helpers import ITEM_SV, run

PARAM_SV = """\
class base_item #(int W = 8) extends uvm_sequence_item;
  rand bit [W-1:0] data;
  constraint c_data_legal { data != 0; }
endclass

class my_item extends base_item #(16);
  rand int unsigned gap, hold;
  local int unsigned cnt;
  `gen_field(rand bit [7:0], extra)
  extern function void post_randomize();
  function void helper();
    int tmp;
  endfunction
  // rand bit ghost;
  /* rand bit ghost2; */
  `uvm_object_utils(my_item)
endclass

class not_an_item extends uvm_object;
  rand int x;
endclass
"""


class TestScanAgent(unittest.TestCase):
    def src(self, text):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        (pathlib.Path(d.name) / "a.sv").write_text(text)
        return d.name

    def scan(self, text):
        p = run("scan-agent", f"--agent-src={self.src(text)}", "--json")
        self.assertEqual(p.returncode, 0, p.stderr)
        return {c["class"]: c for c in json.loads(p.stdout)}

    def test_basic_item(self):
        c = self.scan(ITEM_SV)["bus_item"]
        self.assertEqual([(f["name"], f["rand"]) for f in c["fields"]],
                         [("chan", "y"), ("payload", "y"), ("delay", "y"), ("rdata", "n")])
        self.assertEqual(c["constraints"], ["c_chan_legal"])
        self.assertEqual(c["macro_lines"], 0)

    def test_parameters_inheritance_macros_and_noise(self):
        cs = self.scan(PARAM_SV)
        self.assertEqual(set(cs), {"base_item", "my_item"})
        self.assertEqual(cs["base_item"]["base"], "uvm_sequence_item")
        self.assertEqual([f["name"] for f in cs["my_item"]["fields"]], ["gap", "hold", "cnt"])
        self.assertEqual(cs["my_item"]["base"], "base_item")
        self.assertEqual(cs["my_item"]["macro_lines"], 1)
        self.assertEqual(cs["base_item"]["constraints"], ["c_data_legal"])

    def test_text_output(self):
        p = run("scan-agent", f"--agent-src={self.src(ITEM_SV)}")
        self.assertIn("bus_item extends uvm_sequence_item", p.stdout)
        self.assertIn("rand chan : bit [1:0]", p.stdout)

    def test_needs_a_source(self):
        p = run("scan-agent")
        self.assertEqual(p.returncode, 2)
        self.assertIn("--agent-src or --dir", p.stderr)

    def test_vip_style_item(self):
        c = self.scan("""\
class cmd_item extends uvm_pkg::uvm_sequence_item;
  rand enum bit [1:0] {RD, WR} kind;
  rand struct packed { bit a; bit b; } attr;
  rand bit [31:0] addr,
                  wdata;
  rand bit x; rand bit y;
  static int unsigned inst_cnt;
  const int MAX_LEN = 4;
  extern constraint c_ext;
  `ifdef FOO
  rand bit dbg;
  `endif
  function bit do_compare(uvm_object rhs, uvm_comparer comparer);
    `uvm_error("CMP", "x")
    return 1;
  endfunction
endclass
""")["cmd_item"]
        self.assertEqual([(f["name"], f["rand"]) for f in c["fields"]],
                         [("kind", "y"), ("attr", "y"), ("addr", "y"), ("wdata", "y"), ("x", "y"), ("y", "y"),
                          ("dbg", "y")])
        self.assertEqual(c["base"], "uvm_sequence_item")
        self.assertIn("c_ext", c["constraints"])
        self.assertEqual(c["macro_lines"], 0)


if __name__ == "__main__":
    unittest.main()
