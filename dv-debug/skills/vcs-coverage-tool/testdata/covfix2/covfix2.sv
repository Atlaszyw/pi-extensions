// covq fixture. Marker comments name the planted holes, see plan Task 1.
module covfix_leaf (input logic clk, input logic en, output logic q);
  initial q = 0;
  always @(posedge clk) if (en) q <= ~q;
  covergroup lcg @(posedge clk);                // a covergroup in a module with two instances
    cp_q: coverpoint q;
  endgroup
  lcg lcg_i = new();
endmodule

module covfix_dut (input logic clk, input logic rst_n, input logic [3:0] a,
                   input logic b, input logic c, input logic [2:0] mode,
                   output logic [1:0] y, output logic [1:0] q);
  typedef enum logic [1:0] {S_IDLE, S_RUN, S_DONE, S_ERR} st_e;
  st_e st;
  logic [1:0] cnt;
  logic dead;
  logic tied_lo;                                // covfix2: tied renamed
  assign tied_lo = 1'b0;

  logic extra;
  always_comb begin                             // covfix2: new block, shifts block/branch numbers
    extra = 1'b0;
    if (c) extra = 1'b1;
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) st <= S_IDLE;
    else case (st)
      S_IDLE: if (a != 0) st <= S_RUN;
      S_RUN:  if (a == 4'hf) st <= S_DONE;      // covfix2: S_RUN->S_ERR removed
              else st <= S_DONE;
      S_DONE: st <= S_IDLE;
      S_ERR:  st <= S_IDLE;
    endcase

  always_comb begin
    y = 2'd0;
    if (b && c) y = 2'd1;                       // ONLY_B:cond,branch,line
    if (mode == 3'd7) y = 2'd2;                 // HOLE:branch,line
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) cnt <= 0;
    else cnt <= (cnt == 2'd2) ? 2'd0 : cnt + 2'd1;
  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) dead <= 0;
    else if (cnt == 2'd2) dead <= 1;            // covfix2: now reachable

  for (genvar i = 0; i < 2; i++) begin : g
    covfix_leaf u_leaf (.clk(clk), .en(i == 1 ? b : 1'b0), .q(q[i]));
  end

  a_vac:   assert property (@(posedge clk) disable iff (!rst_n) a == 4'he |-> ##1 st == S_IDLE); // HOLE:assert
  c_never: cover property (@(posedge clk) st == S_ERR);                                         // HOLE:assert
  c_b:     cover property (@(posedge clk) b && c);                                              // ONLY_B:assert

  covergroup dcg @(posedge clk);                // a covergroup in a non-top module
    cp_st: coverpoint st;
  endgroup
  dcg dcg_i = new();
endmodule

module covfix;
  logic clk = 0;
  always #5 clk = ~clk;
  logic rst_n = 0;
  logic [3:0] a = 0;
  logic b = 0, c = 0;
  logic [2:0] mode = 0;
  logic [1:0] y, q;
  int m = 0;
  covfix_dut u_dut (.*);

  covergroup cg @(posedge clk);
    cp_a: coverpoint a { bins lo = {[1:3]}; bins hi = {[12:15]}; ignore_bins ign = {9}; } // HOLE:group (hi)
    cp_b: coverpoint b { bins zero = {0}; bins one = {1}; }                              // ONLY_B:group (one)
    x_ab: cross cp_a, cp_b;
    cp_m: coverpoint mode { bins z = {0}; illegal_bins bad = {7}; bins others = default; }
  endgroup
  cg cg_i = new();
  covergroup icg (ref logic v) @(posedge clk);  // per-instance coverage
    option.per_instance = 1;
    cp_v: coverpoint v;
  endgroup
  icg icg_b = new(b), icg_c = new(c);
  covfix_pkg::pcg pcg_i = new();
  always @(posedge clk) pcg_i.sample(b);

  initial begin
    void'($value$plusargs("MODE=%d", m));
    #12 rst_n = 1;
    repeat (12) begin @(negedge clk); a = a % 3 + 1; end
    if (m == 1) begin
      @(negedge clk); b = 1; c = 1;
      @(negedge clk); b = 1; c = 0;
      @(negedge clk); b = 0; c = 1;
      @(negedge clk); b = 0; c = 0;
    end
    if (m == 2) begin                           // t_c: mode leaves 0 once
      @(negedge clk); mode = 3'd1;
      @(negedge clk); mode = 3'd0;
    end
    repeat (3) @(negedge clk);
    $finish;
  end
endmodule
