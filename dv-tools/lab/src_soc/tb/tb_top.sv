`timescale 1ns/1ps
module tb_top;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import soc_pkg::*;

  logic clk = 0;
  always #5 clk = ~clk;

  soc_if vif (clk);

  initial begin
    vif.rst_n = 0;
    repeat (3) @(posedge clk);
    vif.rst_n <= 1;
  end

  bind soc_lane soc_lane_chk #(.LAT(LAT)) u_lat_chk (.*);

  always @(posedge clk) vif.out_ready <= ($urandom_range(0, 3) != 0);

  soc_top dut (
    .clk(clk), .rst_n(vif.rst_n),
    .p0_valid(vif.p0_valid), .p0_ready(vif.p0_ready), .p0_data(vif.p0_data), .p0_tag(vif.p0_tag),
    .p1_valid(vif.p1_valid), .p1_ready(vif.p1_ready), .p1_data(vif.p1_data), .p1_tag(vif.p1_tag),
    .out_valid(vif.out_valid), .out_ready(vif.out_ready), .out_data(vif.out_data));

  a_out_hold: assert property (@(posedge clk) disable iff (!vif.rst_n)
      vif.out_valid && !vif.out_ready |=> vif.out_valid && $stable(vif.out_data))
    else `uvm_error("SVA", "OUT_VALID_DROP: out_valid fell or out_data changed while out_ready was low")

  initial begin
    $fsdbDumpfile("novas.fsdb");
    $fsdbDumpvars(0, tb_top, "+all");
  end

  initial begin
    uvm_config_db#(virtual soc_if)::set(null, "*", "vif", vif);
    run_test();
  end
endmodule
