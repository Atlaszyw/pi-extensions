import uvm_pkg::*;
`include "uvm_macros.svh"
class my_item extends uvm_sequence_item;
  `uvm_object_utils(my_item)
  bit [7:0] addr; int data;
  function new(string name="my_item"); super.new(name); endfunction
endclass
class my_sb extends uvm_component;
  `uvm_component_utils(my_sb)
  int match_cnt; my_item exp_q[$]; my_item last;
  function new(string n, uvm_component p); super.new(n,p); endfunction
  task run_phase(uvm_phase phase);
    phase.raise_objection(this);
    for (int k = 0; k < 4; k++) begin
      my_item it = my_item::type_id::create("it");
      it.addr = k*16; it.data = k+100;
      #10;
      exp_q.push_back(it); last = it;
      match_cnt++;
    end
    phase.drop_objection(this);
  endtask
endclass
class my_env extends uvm_env;
  `uvm_component_utils(my_env)
  my_sb sb;
  function new(string n, uvm_component p); super.new(n,p); endfunction
  function void build_phase(uvm_phase phase); sb = my_sb::type_id::create("sb", this); endfunction
endclass
class my_test extends uvm_test;
  `uvm_component_utils(my_test)
  my_env env;
  function new(string n, uvm_component p); super.new(n,p); endfunction
  function void build_phase(uvm_phase phase); env = my_env::type_id::create("env", this); endfunction
endclass
module tb_top;
  logic clk = 0; always #5 clk = ~clk;
  initial begin
    $fsdbDumpfile("uvm.fsdb");
    $fsdbDumpvars(0, tb_top, "+all");
    $fsdbDumpClassObjectByFile("uvm.config", "+object_level=2");
  end
  initial run_test("my_test");
endmodule
