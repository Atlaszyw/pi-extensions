interface lab_if (input logic clk);
  logic        rst_n;
  logic        in_valid, in_ready;
  logic [15:0] in_data;
  logic [3:0]  in_tag;
  logic        out_valid, out_ready;
  logic [15:0] out_data;
  logic [1:0]  perf_wait;
endinterface
