`timescale 1ns/1ps
// Large FSDBs for fsdbobj's windowed reads (gen_big.sh): +CYCLES clock cycles,
// one ctr object counting rising edges, +OBJS pkt objects made at time 0.
class ctr; int cnt; endclass
class pkt; bit [7:0] addr; endclass
module tb_top;
  logic clk = 0; always #5 clk = ~clk;
  ctr c; pkt x, p[$]; int cycles = 1000, objs = 1; string fsdb = "big.fsdb";
  initial begin
    void'($value$plusargs("CYCLES=%d", cycles));
    void'($value$plusargs("OBJS=%d", objs));
    void'($value$plusargs("FSDB=%s", fsdb));
    $fsdbDumpfile(fsdb);
    $fsdbDumpvars(0, tb_top, "+all");
    $fsdbDumpClassObjectByFile("big.config");
    c = new;
    for (int i = 0; i < objs; i++) begin x = new; x.addr = i; p.push_back(x); end
    repeat (cycles) @(posedge clk);
    $finish;
  end
  always @(posedge clk) c.cnt++;
endmodule
