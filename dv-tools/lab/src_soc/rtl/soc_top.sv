// soc_top: arbiter -> LUT transform -> 4 lanes (latency 1..4) -> reorder buffer
module soc_top (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        p0_valid,
  output logic        p0_ready,
  input  logic [15:0] p0_data,
  input  logic [3:0]  p0_tag,
  input  logic        p1_valid,
  output logic        p1_ready,
  input  logic [15:0] p1_data,
  input  logic [3:0]  p1_tag,
  output logic        out_valid,
  input  logic        out_ready,
  output logic [15:0] out_data
);
  logic        a_valid, x_valid;
  logic [15:0] a_data,  x_data;
  logic [3:0]  a_tag;
  logic [4:0]  a_seq,   x_seq, head_seq;
  logic [3:0]  l_valid;
  logic [15:0] l_data [4];
  logic [4:0]  l_seq  [4];

  soc_arb u_arb (
    .clk, .rst_n,
    .p0_valid, .p0_ready, .p0_data, .p0_tag,
    .p1_valid, .p1_ready, .p1_data, .p1_tag,
    .head_seq,
    .a_valid, .a_data, .a_tag, .a_seq);

  soc_xform u_xform (
    .clk, .rst_n,
    .a_valid, .a_data, .a_tag, .a_seq,
    .x_valid, .x_data, .x_seq);

  for (genvar k = 0; k < 4; k++) begin : g_lane
    soc_lane #(.LAT(k + 1)) u_lane (
      .clk, .rst_n,
      .in_valid (x_valid && x_seq[1:0] == k),
      .in_data  (x_data),
      .in_seq   (x_seq),
      .out_valid(l_valid[k]),
      .out_data (l_data[k]),
      .out_seq  (l_seq[k]));
  end

  soc_rob u_rob (
    .clk, .rst_n,
    .w_valid(l_valid), .w_data(l_data), .w_seq(l_seq),
    .head_seq,
    .out_valid, .out_ready, .out_data);
endmodule
