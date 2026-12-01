`timescale 1ns/1ns
class pkt;
  rand bit [7:0] addr;
  int cnt;
  string name;
  real ratio = 0.25;
  function new(string n); name = n; endfunction
endclass
module top;
  pkt p; int n;
  initial begin
    $fsdbDumpfile("many.fsdb");
    $fsdbDumpvars(0, top, "+all");
    $fsdbDumpClassObjectByFile("plain.config");
    for (n = 0; n < 3000; n++) begin p = new($sformatf("p%0d", n)); p.addr = n; #1; end
    $finish;
  end
endmodule
