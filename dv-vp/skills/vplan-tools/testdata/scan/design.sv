// Two clock domains: a 2-flop synchronizer (inline and in a module), an
// unsynchronized bus read, a crossing through combinational logic, registers
// without a reset value, and a state machine.
module sync2 (input logic clk, input logic rst_n, input logic d, output logic q);
  logic q1;
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin
      q1 <= 1'b0;
      q  <= 1'b0;
    end else begin
      q1 <= d;
      q  <= q1;
    end
endmodule

module top (input logic clk_a, input logic clk_b, input logic rst_n, input logic en, input logic go);
  typedef enum logic [1:0] {S_IDLE, S_RUN, S_END} st_t;
  st_t        st_q;
  logic       a_q, a_w, r_nr, d_q;
  logic [3:0] a_cnt;
  logic       b_s1, b_s2, b_y, b_w;
  logic [4:0] b_sum;
  logic       go_meta;  // cdc: false_path, go is a quasi-static strap

  // clock domain A
  always_ff @(posedge clk_a or negedge rst_n)
    if (!rst_n) begin
      a_q   <= 1'b0;
      a_cnt <= '0;
    end else begin
      a_q   <= go;
      a_cnt <= a_cnt + 1'b1;
      r_nr  <= go;
    end

  always_ff @(posedge clk_a) d_q <= a_q;

  always_ff @(posedge clk_a or negedge rst_n)
    if (!rst_n) st_q <= S_IDLE;
    else case (st_q)
      S_IDLE: if (go) st_q <= S_RUN;
      S_RUN:  st_q <= S_END;
      S_END:  st_q <= S_IDLE;
      default: st_q <= S_IDLE;
    endcase

  assign a_w = a_q & en;

  // clock domain B
  always_ff @(posedge clk_b or negedge rst_n)
    if (!rst_n) begin
      b_s1  <= 1'b0;
      b_s2  <= 1'b0;
      b_y   <= 1'b0;
      b_sum <= '0;
    end else begin
      b_s1  <= a_q;
      b_s2  <= b_s1;
      b_y   <= a_w;
      b_sum <= a_cnt + 1'b1;
    end

  always_ff @(posedge clk_b) go_meta <= go;

  sync2 u_s (.clk(clk_b), .rst_n, .d(a_q), .q(b_w));
  fifo #(.DEPTH(8)) u_fifo (.clk(clk_a), .rst_n, .push(go), .cnt());
endmodule

module fifo #(parameter int DEPTH = 4, localparam int AW = $clog2(DEPTH)) (
  input  logic        clk,
  input  logic        rst_n,
  input  logic        push,
  output logic [AW:0] cnt
);
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) cnt <= '0;
    else if (push) cnt <= cnt + 1'b1;
endmodule
