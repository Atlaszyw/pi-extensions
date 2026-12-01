// req_orch: request orchestration controller (fixture for planning-stimulus-architecture).
// Host rings a doorbell; the controller fetches a descriptor over Avalon-MM, dispatches it to one of
// two peer engines, waits for done, reports status (+irq on error) and raises all_idle when quiescent.
module req_orch #(parameter int TIMEOUT = 64) (
  input  logic        clk, rst_n,
  // host doorbell (valid/ready)
  input  logic        db_valid,  output logic db_ready,  input logic [3:0] db_qid,
  // Avalon-MM master: descriptor fetch
  output logic [31:0] avm_address, output logic avm_read,
  input  logic [31:0] avm_readdata, input logic avm_readdatavalid, input logic avm_waitrequest,
  // peer engines: request handshake, done pulse, idle level
  output logic [1:0]  eng_req_valid, input logic [1:0] eng_req_ready, output logic [1:0] eng_req_op,
  input  logic [1:0]  eng_done, input logic [1:0] eng_idle,
  // status out (valid/ready) + irq
  output logic        sts_valid, input logic sts_ready, output logic [7:0] sts_code, output logic irq,
  // quiescence report
  output logic        all_idle
);
  typedef enum logic [2:0] {ST_IDLE, ST_FETCH, ST_WAIT_RD, ST_DISPATCH, ST_WAIT_DONE, ST_REPORT} state_e;
  state_e state_q, state_d;
  logic [7:0]  db_pend_q;          // doorbells accepted but not yet served
  logic [31:0] desc_q;
  logic        eng_sel_q;
  logic [6:0]  tmo_q;
  logic [7:0]  code_q;

  assign db_ready = (db_pend_q != 8'hFF);
  wire   db_fire  = db_valid && db_ready;
  wire   served   = (state_q == ST_REPORT) && sts_valid && sts_ready;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) db_pend_q <= '0;
    else        db_pend_q <= db_pend_q + db_fire - served;

  always_comb begin
    state_d = state_q;
    unique case (state_q)
      ST_IDLE:      if (db_pend_q != 0)                          state_d = ST_FETCH;
      ST_FETCH:     if (!avm_waitrequest)                        state_d = ST_WAIT_RD;
      ST_WAIT_RD:   if (avm_readdatavalid)                       state_d = (avm_readdata[31:30] == 2'b11) ? ST_REPORT : ST_DISPATCH;
      ST_DISPATCH:  if (eng_idle[eng_sel_q] && eng_req_ready[eng_sel_q]) state_d = ST_WAIT_DONE;
      ST_WAIT_DONE: if (eng_done[eng_sel_q] || tmo_q == TIMEOUT[6:0]) state_d = ST_REPORT;
      ST_REPORT:    if (sts_ready)                               state_d = ST_IDLE;
      default:                                                   state_d = ST_IDLE;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) state_q <= ST_IDLE; else state_q <= state_d;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) begin desc_q <= '0; eng_sel_q <= 1'b0; end
    else if (state_q == ST_WAIT_RD && avm_readdatavalid) begin desc_q <= avm_readdata; eng_sel_q <= avm_readdata[29]; end

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) tmo_q <= '0;
    else        tmo_q <= (state_q == ST_WAIT_DONE) ? tmo_q + 1'b1 : '0;

  always_ff @(posedge clk or negedge rst_n)
    if (!rst_n) code_q <= '0;
    else if (state_q == ST_WAIT_RD && avm_readdatavalid && avm_readdata[31:30] == 2'b11) code_q <= 8'hE1; // bad op
    else if (state_q == ST_WAIT_DONE && tmo_q == TIMEOUT[6:0])                           code_q <= 8'hE2; // timeout
    else if (state_q == ST_WAIT_DONE && eng_done[eng_sel_q])                            code_q <= 8'h00; // ok

  assign avm_address   = {24'h0, db_qid, 4'h0};
  assign avm_read      = (state_q == ST_FETCH);
  assign eng_req_valid = (state_q == ST_DISPATCH && eng_idle[eng_sel_q]) ? (2'b01 << eng_sel_q) : 2'b00;
  assign eng_req_op    = desc_q[1:0];
  assign sts_valid     = (state_q == ST_REPORT);
  assign sts_code      = code_q;
  assign irq           = sts_valid && (code_q != 8'h00);
  assign all_idle      = (state_q == ST_IDLE) && (db_pend_q == 0) && (&eng_idle);
endmodule
