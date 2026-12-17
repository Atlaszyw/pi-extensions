// soc_lane: fixed-latency processing lane (LAT register stages).
module soc_lane #(
  parameter int LAT = 1
) (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        in_valid,
  input  logic [15:0] in_data,
  input  logic [4:0]  in_seq,
  output logic        out_valid,
  output logic [15:0] out_data,
  output logic [4:0]  out_seq
);
  logic        v_q [LAT];
  logic [15:0] d_q [LAT];
  logic [4:0]  s_q [LAT];

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int i = 0; i < LAT; i++) begin
        v_q[i] <= 1'b0;
        d_q[i] <= 16'h0;
        s_q[i] <= 5'd0;
      end
    end else begin
      v_q[0] <= in_valid;
      d_q[0] <= in_data;
      s_q[0] <= in_seq;
      for (int i = 1; i < LAT; i++) begin
        v_q[i] <= v_q[i-1];
        d_q[i] <= d_q[i-1];
        s_q[i] <= s_q[i-1];
      end
    end
  end

`ifdef BUG_HARD_LAT
  logic        alt_en, alt_en_q, alt_v;
  logic [15:0] alt_d;
  logic [4:0]  alt_s;
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      alt_en <= 1'b0; alt_en_q <= 1'b0; alt_v <= 1'b0; alt_d <= 16'h0; alt_s <= 5'd0;
    end else begin
      if (LAT == 3)
        alt_en <= v_q[1] && d_q[1][0];   // ANSWER:BUG_HARD_LAT DIV:tb_top.dut.g_lane[2].u_lane.alt_en
      alt_en_q <= alt_en;
      alt_v <= v_q[LAT-1];
      alt_d <= d_q[LAT-1];
      alt_s <= s_q[LAT-1];
    end
  end
  assign out_valid = alt_en_q ? alt_v : (alt_en ? 1'b0 : v_q[LAT-1]);
  assign out_data  = alt_en_q ? alt_d : d_q[LAT-1];
  assign out_seq   = alt_en_q ? alt_s : s_q[LAT-1];
`else
  assign out_valid = v_q[LAT-1];
  assign out_data  = d_q[LAT-1];
  assign out_seq   = s_q[LAT-1];
`endif
endmodule
