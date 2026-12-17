// soc_rob: 32-entry reorder buffer indexed by sequence number. Lanes write
// out of order; entries are released strictly in sequence order.
module soc_rob (
  input  logic        clk,
  input  logic        rst_n,
  input  logic [3:0]  w_valid,
  input  logic [15:0] w_data [4],
  input  logic [4:0]  w_seq  [4],
  output logic [4:0]  head_seq,
  output logic        out_valid,
  input  logic        out_ready,
  output logic [15:0] out_data
);
  logic        rob_vld  [32];
  logic [15:0] rob_data [32];
`ifdef BUG_HARD_WRAP
  logic [3:0]  rd_slot;
  assign rd_slot = head_seq[3:0];   // ANSWER:BUG_HARD_WRAP DIV:tb_top.dut.u_rob.rd_slot
`else
  logic [4:0]  rd_slot;
  assign rd_slot = head_seq;
`endif

  assign out_valid = rob_vld[rd_slot];
  assign out_data  = rob_data[rd_slot];

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      head_seq <= 5'd0;
      for (int i = 0; i < 32; i++) begin
        rob_vld[i]  <= 1'b0;
        rob_data[i] <= 16'h0;
      end
    end else begin
      for (int l = 0; l < 4; l++) begin
        if (w_valid[l]) begin
          rob_vld[w_seq[l]]  <= 1'b1;
          rob_data[w_seq[l]] <= w_data[l];
        end
      end
      if (out_valid && out_ready) begin
        rob_vld[rd_slot] <= 1'b0;
        head_seq         <= head_seq + 5'd1;
      end
    end
  end
endmodule
