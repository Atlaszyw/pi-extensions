// slang_db test design: every statement kind the tracing index handles.
// Lines the tests look up end with a "// L:<name>" marker.
`timescale 1ns/1ps
package pkg;
  typedef struct packed { logic [3:0] hi; logic [3:0] lo; } pair_t;
endpackage

interface vif_if;
  logic [3:0] v;
endinterface

module sub (
  input  logic       clk,
  input  logic       ld,
  input  logic [3:0] d,
  output logic [3:0] q
);
  logic [3:0] r;
  always_ff @(posedge clk) if (ld) r <= d;             // L:sub_r
  assign q = r + 4'd1;                                 // L:sub_q
endmodule

module mon (input logic clk, input logic [3:0] s);
  logic seen;
  always_ff @(posedge clk) seen <= |s;                 // L:mon_seen
endmodule

interface bus_if (input logic clk);
  logic valid;
  modport mst (output valid);
  modport slv (input valid, clk);
endinterface

module prod (bus_if.mst b, input logic go);
  assign b.valid = go;                                 // L:mp_drv
endmodule

module cons (bus_if.slv b, output logic seen);
  always_ff @(posedge b.clk) seen <= b.valid;          // L:mp_rd
endmodule

module top;
  import pkg::*;
  localparam int P = 2;
  logic clk, rst_n, ld, en, a;
  logic [3:0] din, w0;
  logic [7:0] cnt, x;
  logic [1:0] sel;
  logic [3:0] mem [4];
  logic [1:0] wp, rp;
  logic [3:0] mo, lut, bits, hi_out, y2;
  logic [7:0] dead;
  int n, wcnt;
  pair_t pr;

  vif_if ifc ();
  sub u_a (.clk(clk), .ld(ld), .d(din), .q(w0));       // L:u_a
  sub u_b (.clk(clk), .ld(en), .d(x[3:0]), .q(ifc.v)); // L:u_b
  logic [3:0] arr_q [1:0];
  sub u_arr [2:1] (.clk(clk), .ld(ld), .d(din), .q());  // L:u_arr

  initial begin
    #5 a = 1;                                          // L:init_a
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n)                                        // L:cnt_if
      cnt <= 8'd0;                                     // L:cnt_rst
    else if (en)                                       // L:cnt_en
      cnt <= cnt + x;                                  // L:cnt_inc

  always_ff @(posedge clk) begin
    if (ld) mem[wp] <= din;                            // L:mem_wr
    if (P == 3) dead <= x;                             // L:dead
    if (P == 3)                                        // L:dead_if
      dead <= ~x;
  end
  assign mo = mem[rp];                                 // L:mem_rd

  always_comb
    case (sel)                                         // L:lut_case
      2'd1: lut = 4'h5;                                // L:lut_1
      default: lut = din;                              // L:lut_def
    endcase

  always_comb begin
    n = 0;                                             // L:n0
    for (int i = 0; i < 4; i++)
      if (bits[i]) n++;                                // L:n_inc
  end

  always @(posedge clk) begin
    while (wcnt < 2) wcnt = wcnt + 1;                  // L:while
  end

  assign hi_out = pr.hi;                               // L:hi
  assign y2 = x[5:2];                                  // L:sel_rd
  logic [3:0] m;
  assign m = en ? din : w0;                            // L:mux
  wire [3:0] wn = din ^ 4'h1;                          // L:wn
  logic [3:0] v0 = 4'h2;
  initial v0 = 4'h3;                                   // L:v0_init
  logic en_init = 1'b1;                                // L:en_init
  logic tz;
  assign tz = 1'b0;                                    // L:tz

  logic go, seen2;
  bus_if bif (.clk(clk));
  prod bp (.b(bif), .go(go));
  cons bc (.b(bif), .seen(seen2));

  logic [3:0] tmp, shadow_out;
  assign tmp = din;                                    // L:tmp_mod
  always_comb begin : blk
    logic [3:0] tmp;
    tmp = ~din;                                        // L:tmp_loc
    shadow_out = tmp;                                  // L:shadow
  end

  sub u2 [1:0][1:0] (.clk(clk), .ld(ld), .d(din), .q());
  sub u_tie (.clk(clk), .ld(1'b1), .d(din), .q());     // L:u_tie
  for (genvar k = 0; k < 2; k++) begin : gc
    sub u (.clk(clk), .ld(k == 1 ? ld : 1'b0), .d(din), .q());  // L:gc
  end

  localparam int W = 4;
  logic [3:0] y3;
  logic y4, y5;
  assign y3 = x[W-1:0];                                // L:psel
  assign y4 = bits[W-2];                               // L:pidx

  initial force u_a.d = 4'h0;                          // L:force

  typedef enum logic [1:0] {IDLE, BUSY, DONE} st_e;
  st_e st;
  logic req;
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) st <= IDLE;                            // L:fsm_rst
    else case (st)
      IDLE: if (req) st <= BUSY;                       // L:fsm_idle
      BUSY: st <= DONE;                                // L:fsm_busy
      DONE: st <= IDLE;                                // L:fsm_done
    endcase
  a_req: assert property (@(posedge clk) disable iff (!rst_n) req |-> ##[1:2] st == BUSY);  // L:a_req
  a_act: assert property (@(posedge clk) req |-> en) else chk(x);  // L:a_act
  covergroup cg @(posedge clk);
    cp_mode: coverpoint sel iff (en) { bins lo = {0, 1}; bins hi = {[2:3]}; }  // L:cp_mode
  endgroup
  cg cg_i = new;

  /*注释*/ assign y5 = din[0];                          // L:utf8
  initial $display("完成 %b", y5);                     // L:utf8_str

  task automatic chk(input logic [7:0] v);
  endtask
  always @(posedge clk) chk(x);                        // L:chk

  for (genvar g = 1; g < 3; g++) begin : g_off
    logic w;
    assign w = bits[g];                                // L:g_off
  end
  if (P == 2) begin
    logic t;
    assign t = a;                                      // L:genblk
  end
endmodule

bind sub mon u_mon (.clk(clk), .s(q));                 // L:bind
