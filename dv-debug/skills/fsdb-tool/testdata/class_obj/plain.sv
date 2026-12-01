`timescale 1ns/1ns
package pa; class item; int v; endclass endpackage
package pb; class item; int v; endclass endpackage
class pkt;
  rand bit [7:0] addr;
  int cnt;
  string name;
  real ratio = 0.25;
  function new(string n); name = n; endfunction
endclass
module top;
  logic clk = 0; always #5 clk = ~clk;
  pkt p; pa::item ia; pb::item ib; int i;
  initial begin
    $fsdbDumpfile("plain.fsdb");
    $fsdbDumpvars(0, top, "+all");
    $fsdbDumpClassObjectByFile("plain.config");
    p = new("p0"); ia = new; ib = new; ia.v = 1; ib.v = 2;
    for (i = 0; i < 5; i++) begin @(posedge clk); p.addr = i*3; p.cnt = i; end
    p = new("p1"); p.addr = 8'hAA;
    @(posedge clk); $finish;
  end
endmodule
