module mini_hub (
  input  logic       clk,
  input  logic       rst_n,
  input  logic       en,
  input  logic [1:0] req,
  input  logic       prio0,
  input  logic       prio1,
  output logic [1:0] gnt,
  input  logic       push,
  output logic       lane_busy,
  output logic       disp,
  output logic       done
);
  logic [2:0] q_cnt;

  always_comb begin
    gnt = 2'b00;
    if (req[0] && req[1]) gnt = (prio1 && !prio0) ? 2'b10 : 2'b01;
    else if (req[0])      gnt = 2'b01;
    else if (req[1])      gnt = 2'b10;
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      q_cnt <= '0; lane_busy <= 1'b0; disp <= 1'b0; done <= 1'b0;
    end else begin
      disp <= 1'b0;
      done <= lane_busy;
      if (push) q_cnt <= q_cnt + 3'd1;
      if (en && q_cnt != 0 && !lane_busy) begin
        disp <= 1'b1; lane_busy <= 1'b1; q_cnt <= q_cnt - 3'd1 + (push ? 3'd1 : 3'd0);
      end else if (lane_busy) lane_busy <= 1'b0;
    end
  end
endmodule
