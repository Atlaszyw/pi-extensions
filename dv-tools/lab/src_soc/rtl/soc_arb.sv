// soc_arb: 2-port round-robin arbiter. Each accepted request gets the next
// 5-bit sequence number; at most 16 sequence numbers may be in flight
// (issued but not yet released by the reorder buffer).
module soc_arb (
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
  input  logic [4:0]  head_seq,     // oldest sequence number not yet released
  output logic        a_valid,
  output logic [15:0] a_data,
  output logic [3:0]  a_tag,
  output logic [4:0]  a_seq
);
  logic [4:0] next_seq;
  logic [4:0] inflight;
  logic       credit_ok;
  logic       last_p1;              // 1: port 1 won the last arbitration
  logic       gnt0, gnt1;

  assign inflight  = next_seq - head_seq;
  assign credit_ok = (inflight < 5'd16);

  assign gnt0 = p0_valid && (!p1_valid ||  last_p1);
  assign gnt1 = p1_valid && (!p0_valid || !last_p1);

  assign p0_ready = credit_ok && gnt0;
  assign p1_ready = credit_ok && gnt1;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      next_seq <= 5'd0;
      last_p1  <= 1'b1;
      a_valid  <= 1'b0;
      a_data   <= 16'h0;
      a_tag    <= 4'h0;
      a_seq    <= 5'd0;
    end else begin
      a_valid <= 1'b0;
      if (p0_valid && p0_ready) begin
        a_valid  <= 1'b1;
        a_data   <= p0_data;
        a_tag    <= p0_tag;
        a_seq    <= next_seq;
        next_seq <= next_seq + 5'd1;
        last_p1  <= 1'b0;
      end else if (p1_valid && p1_ready) begin
        a_valid  <= 1'b1;
        a_data   <= p1_data;
        a_tag    <= p1_tag;
        a_seq    <= next_seq;
        next_seq <= next_seq + 5'd1;
        last_p1  <= 1'b1;
      end
    end
  end
endmodule
