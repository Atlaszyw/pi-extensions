// soc_lane_chk: bound into every soc_lane; output must follow input by exactly LAT cycles.
module soc_lane_chk #(int LAT = 1) (
  input logic       clk, rst_n, in_valid, out_valid,
  input logic [4:0] in_seq, out_seq
);
  import uvm_pkg::*;
  `include "uvm_macros.svh"

  a_lat: assert property (@(posedge clk) disable iff (!rst_n)
      in_valid |-> ##LAT (out_valid && out_seq == $past(in_seq, LAT)))
    else `uvm_error("LAT", $sformatf("lane latency != %0d for seq %0d", LAT, $past(in_seq, LAT)))
endmodule
