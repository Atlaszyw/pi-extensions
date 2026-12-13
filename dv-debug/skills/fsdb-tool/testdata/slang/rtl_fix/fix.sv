// Review fixes for rtlq: typedef'd arrays, reset styles, gated clocks, a crossing through an
// always_comb condition, generate-block signals, and a testbench force on a DUT register.
package fpkg;
  typedef struct packed {logic v; logic [9:0] a;} req_t;
  typedef logic [7:0] byte_t;
  typedef byte_t [3:0] word_t;
  typedef logic [7:0] mem_t [4];
  typedef enum logic [1:0] {E0, E1, E2} e_t;
endpackage

module cnt (input logic clk, input logic d, output logic cnt_q);
  always_ff @(posedge clk) cnt_q <= d;
endmodule

module icg (input logic clk, input logic en, output logic gclk);
  logic en_l;
  always_latch if (!clk) en_l = en;
  assign gclk = clk & en_l;
endmodule

module fix import fpkg::*; (input logic clk_a, input logic clk_b, input logic rst_n, input logic clr,
                            input logic en, input logic d);
  req_t [3:0] reqs;
  word_t      w_q;
  mem_t       mem_q;
  e_t   [1:0] ee;
  logic       a1, a2, a3, a4, y, a_q, g1_q, g2_q, b_q;
  logic [3:0] arr [4];
  logic       gclk_a, gclk_b;

  always_ff @(posedge clk_a or negedge rst_n) if (!rst_n) a1 <= '0; else a1 <= d;
  always_ff @(posedge clk_a or negedge rst_n)
    if (!rst_n || clr) a2 <= '0;
    else a2 <= d;
  always_ff @(posedge clk_a or negedge rst_n)
    if (!rst_n) for (int i = 0; i < 4; i++) arr[i] <= '0; else arr[0] <= {3'b0, d};
  always_ff @(posedge clk_a or negedge rst_n)
    if (rst_n) a3 <= d;
    else a3 <= 1'b0;
  always_ff @(posedge clk_a or negedge rst_n)
    if (!rst_n) a4 <= 1'b0;
    else begin
      a4  <= d;
      a_q <= d;
    end

  assign gclk_a = clk_a & en;
  icg u_icg (.clk(clk_a), .en(en), .gclk(gclk_b));
  always_ff @(posedge gclk_a) g1_q <= a_q;
  always_ff @(posedge gclk_b) g2_q <= a_q;

  always_comb begin
    y = 1'b0;
    if (a_q) y = 1'b1;
  end
  always_ff @(posedge clk_b) b_q <= y;

  for (genvar i = 0; i < 2; i++) begin : g_lane
    logic r;
    always_ff @(posedge clk_a) r <= d;
  end

  always_ff @(posedge clk_a) begin
    w_q      <= '0;
    mem_q[0] <= '0;
    reqs     <= '0;
    ee       <= '0;
  end
endmodule

module tbf;
  logic clk, d, q;
  initial begin
    force u_c.cnt_q = 1'b0;
    #10 release u_c.cnt_q;
  end
  cnt u_c (.clk(clk), .d(d), .cnt_q(q));
endmodule
