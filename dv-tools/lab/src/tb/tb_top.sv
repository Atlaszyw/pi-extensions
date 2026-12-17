`timescale 1ns/1ps
module tb_top;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import lab_pkg::*;

  logic clk = 0;
  always #5 clk = ~clk;

  lab_if vif (clk);

  initial begin
    vif.rst_n = 0;
    repeat (3) @(posedge clk);
    vif.rst_n <= 1;
  end

  always @(posedge clk) vif.out_ready <= $urandom_range(0, 1);

  lab_pipe dut (
    .clk(clk), .rst_n(vif.rst_n),
    .in_valid(vif.in_valid), .in_ready(vif.in_ready),
    .in_data(vif.in_data), .in_tag(vif.in_tag),
    .out_valid(vif.out_valid), .out_ready(vif.out_ready),
    .out_data(vif.out_data), .perf_wait(vif.perf_wait));

  // output must hold valid and payload until accepted
  a_out_hold: assert property (@(posedge clk) disable iff (!vif.rst_n)
      vif.out_valid && !vif.out_ready |=> vif.out_valid && $stable(vif.out_data))
    else `uvm_error("SVA", "OUT_VALID_DROP: out_valid fell or out_data changed while out_ready was low")

  initial begin
    $fsdbDumpfile("novas.fsdb");
    $fsdbDumpvars(0, tb_top, "+all");
  end

  initial begin
    uvm_config_db#(virtual lab_if)::set(null, "*", "vif", vif);
    run_test();
  end
endmodule
