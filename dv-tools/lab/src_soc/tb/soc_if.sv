interface soc_if (input logic clk);
  logic        rst_n;
  logic        p0_valid, p0_ready, p1_valid, p1_ready;
  logic [15:0] p0_data, p1_data;
  logic [3:0]  p0_tag, p1_tag;
  logic        out_valid, out_ready;
  logic [15:0] out_data;
endinterface
