`timescale 1ns/1ps
module sub (
  input  logic       clk,
  input  logic       load,
  input  logic [3:0] din,
  output logic [3:0] y
);
  logic [3:0] a_q;                     // never loaded -> X for the whole run
  always_ff @(posedge clk) if (load) a_q <= din;
  assign y = a_q + 4'd1;
endmodule

interface fx_if;
  logic [3:0] v;
endinterface

module fixture;
  typedef enum logic [1:0] {IDLE = 0, RUN = 2} st_e;

  logic       clk = 0;
  logic       clk2;
  logic       rst_n = 0;
  logic [7:0] cnt;
  logic       valid = 0, ready = 0;
  logic [7:0] xreg;
  st_e        st;
  logic       load = 0;
  logic [3:0] din = 4'h3;
  wire  [3:0] y_w;
  logic [3:0] out_x;
  logic [3:0] arr [2];
  logic       idx = 1;
  logic [3:0] arr_out;

  always #5 clk = ~clk;                // rising edges at 5, 15, 25 ...
  initial begin #3 clk2 = 1; forever #5 clk2 = ~clk2; end   // 3: x->1, 13: 0->1
  initial #12 rst_n = 1;

  always_ff @(posedge clk) if (!rst_n) cnt <= 0; else cnt <= cnt + 1;

  initial begin
    #20 valid = 1;                     // 20
    #32 ready = 1;                     // 52
    #48 valid = 0;                     // 100
    #10 begin valid = 1; ready = 0; end // 110
  end

  initial begin #40 xreg = 8'h5A; #30 xreg = 8'b0101_1x10; end
  initial begin st = IDLE; #50 st = RUN; end
  initial begin arr[0] = 4'h1; arr[1] = 4'h2; #30 arr[1] = 4'b0x10; end
  assign arr_out = arr[idx];           // array read with a variable index

  sub u_sub (.clk(clk), .load(load), .din(din), .y(y_w));
  assign out_x = y_w ^ 4'h3;

  // like a TB interface wired straight to a DUT output port: KDB has no
  // driver statement for fif.v itself
  fx_if fif ();
  sub u_sub2 (.clk(clk), .load(load), .din(din), .y(fif.v));

  initial begin
    $fsdbDumpfile("fixture.fsdb");
    $fsdbDumpvars(0, fixture, "+all");
  end
  // register chain for path/timeline: p0 -> p1 -> (en2) p2 -> p3
  logic [7:0] p0 = 8'h11, p1, p2, p3;
  logic       en2 = 0;
  initial #21 p0 = 8'h22;
  initial #52 en2 = 1;
  always_ff @(posedge clk) p1 <= p0;
  always_ff @(posedge clk) if (en2) p2 <= p1;
  assign p3 = p2 ^ 8'hff;

  // src leaf with selector, min-stage path, value-match default branch
  logic [7:0] lut;
  always_comb case (p1[1:0]) 2'd2: lut = 8'h5a; default: lut = 8'h00; endcase
  logic [7:0] p4;
  assign p4 = p0 ^ p2;
  logic [7:0] q0 = 8'h44, m;
  initial #31 q0 = 8'h55;
  assign m = en2 ? p1 : q0;

  // register with several assignments (ROOT CAUSE / path naming) and a wide
  // read (walk budget)
  logic [7:0] ms;
  always_ff @(posedge clk)
    if (!rst_n)
      ms <= 8'h00;
    else if (en2)
      ms <= p1 + 8'h01;
    else
      ms <= p0;
  logic [7:0] wide;
  assign wide = p0 ^ p1 ^ p2 ^ q0 ^ cnt;

  initial #160 $finish;
endmodule
