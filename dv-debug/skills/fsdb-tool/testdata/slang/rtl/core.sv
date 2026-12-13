`include "defs.svh"
module sub (input logic clk, input logic [3:0] a, output logic [3:0] q);
  always_ff @(posedge clk) q <= a;
endmodule

module core import cpkg::*; #(parameter W = 4, localparam LW = $clog2(W)) (
  input  logic         clk,
  input  logic         rst_n,
  input  logic         vld,
  input  logic [W-1:0] din,
  output logic         rdy,
  output logic [LW:0]  cnt
);
  st_t          st_q;
  pr2_t         pr;
  logic [W-1:0] m [0:7];
  logic         busy_q;
  logic [3:0]   q0, q1;

  assign rdy = ~busy_q & vld;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      busy_q <= `CORE_RST_VAL;
      st_q   <= IDLE;
      cnt    <= '0;
    end else begin
      busy_q <= vld;
      cnt    <= cnt + 1'b1;
      case (st_q)
        IDLE: if (vld) st_q <= RUN;
        RUN:  st_q <= DONE;
        DONE: st_q <= IDLE;
        default: st_q <= IDLE;
      endcase
    end
  end

  always_ff @(posedge clk) begin
    m[din[2:0]] <= din;
    pr <= {vld, din[6:0]};
  end

  for (genvar g = 0; g < 2; g++) begin : gl
    sub u (.clk(clk), .a(din[3:0]), .q());
  end
  sub u_arr[1:0] (.clk(clk), .a(4'h0), .q({q1, q0}));
endmodule

module top;
  logic clk, rst_n, vld, rdy;
  logic [7:0] din;
  logic [3:0] cnt;
  core #(.W(8)) u_core (.clk, .rst_n, .vld, .din, .rdy, .cnt);
endmodule
