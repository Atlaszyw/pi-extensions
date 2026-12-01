// ctxsw_hub 公共定义。RTL 和验证环境都只依赖这个包与 ctxsw_hub_if。
package ctxsw_hub_pkg;
  parameter int NPERI    = 4;
  parameter int NSLOT    = 8;
  parameter int NLANE    = 2;
  parameter int MAXW     = 6;
  parameter int SPILLW   = 4;
  parameter int CQ_DEPTH = 4;
  parameter int MAXPRE   = 2;
  parameter int TID_W    = 4;
  parameter int DW       = 32;
  parameter int CAW      = 8;
  parameter int SLOT_W   = $clog2(NSLOT);
  parameter int LANE_W   = $clog2(NLANE);
  parameter int NW_W     = $clog2(NPERI*MAXW + SPILLW + 1);
  parameter int NPRE_W   = $clog2(MAXPRE + 1);

  typedef enum logic [3:0] {
    ST_OK      = 4'd0,
    ST_ABORT   = 4'd1,
    ST_REJECT  = 4'd2,
    ST_BADCMD  = 4'd3,
    ST_EXTERR  = 4'd4,
    ST_OVF     = 4'd5,
    ST_TIMEOUT = 4'd6,
    ST_ECCERR  = 4'd7,
    ST_EXECERR = 4'd8,
    ST_WBERR   = 4'd9,
    ST_KILLED  = 4'd10
  } status_e;

  // SLOT_STATE CSR 的编码
  typedef enum logic [2:0] {
    SS_FREE     = 3'd0,
    SS_EXTRACT  = 3'd1,
    SS_READY    = 3'd2,
    SS_DISPATCH = 3'd3,
    SS_RUN      = 3'd4,
    SS_PREEMPT  = 3'd5,
    SS_DONE     = 3'd6,
    SS_WRITEBACK = 3'd7
  } slot_state_e;

  // CSR 字地址
  localparam logic [CAW-1:0] A_ID       = 8'h00;
  localparam logic [CAW-1:0] A_CAP      = 8'h01;
  localparam logic [CAW-1:0] A_CTRL     = 8'h02;
  localparam logic [CAW-1:0] A_TID_EN   = 8'h03;
  localparam logic [CAW-1:0] A_TMO      = 8'h04;
  localparam logic [CAW-1:0] A_STATUS   = 8'h05;
  localparam logic [CAW-1:0] A_ERR_STAT = 8'h06;
  localparam logic [CAW-1:0] A_IRQ_STAT = 8'h07;
  localparam logic [CAW-1:0] A_IRQ_MASK = 8'h08;
  localparam logic [CAW-1:0] A_COAL_TH  = 8'h09;
  localparam logic [CAW-1:0] A_CPL_CNT  = 8'h0A;
  localparam logic [CAW-1:0] A_PRE_CNT  = 8'h0B;
  localparam logic [CAW-1:0] A_TRC_DROP = 8'h0C;
  localparam logic [CAW-1:0] A_INJ_ECC  = 8'h0D;
  localparam logic [CAW-1:0] A_ELOG_CNT = 8'h0E;
  localparam logic [CAW-1:0] A_ELOG_POP = 8'h0F;
  localparam logic [CAW-1:0] A_CMD      = 8'h10;
  localparam logic [CAW-1:0] A_AGE_TH   = 8'h11;
  localparam logic [CAW-1:0] A_RATE_BURST  = 8'h12;
  localparam logic [CAW-1:0] A_RATE_PERIOD = 8'h13;
  localparam logic [CAW-1:0] A_RUN_TMO  = 8'h14;
  localparam logic [CAW-1:0] A_RSV      = 8'h15;
  localparam logic [CAW-1:0] A_DEP0     = 8'h16;
  localparam logic [CAW-1:0] A_PD_IDLE  = 8'h1A;
  localparam logic [CAW-1:0] A_LANE_EN  = 8'h1B;
  localparam logic [CAW-1:0] A_PWR_STAT = 8'h1C;
  localparam logic [CAW-1:0] A_CANCEL   = 8'h1D;
  localparam logic [CAW-1:0] A_DBG_SEL  = 8'h1E;
  localparam logic [CAW-1:0] A_DBG_DATA = 8'h1F;
  localparam logic [CAW-1:0] A_SLOT0    = 8'h20;
  localparam logic [CAW-1:0] A_STARVE_TH   = 8'h28;
  localparam logic [CAW-1:0] A_STARVE_CNT  = 8'h29;
  localparam logic [CAW-1:0] A_LANE_BUSY0  = 8'h30;
  localparam logic [CAW-1:0] A_PERI_WORDS0 = 8'h34;
  localparam logic [CAW-1:0] A_RETRY_CNT   = 8'h38;
  localparam logic [CAW-1:0] A_TMO_CNT     = 8'h39;
  localparam logic [CAW-1:0] A_KILL_CNT    = 8'h3A;
  localparam logic [CAW-1:0] A_RES_WORDS   = 8'h3B;
  localparam logic [CAW-1:0] A_WB_WORDS    = 8'h3C;
  localparam logic [CAW-1:0] A_ECC_CE_CNT  = 8'h3D;
  localparam logic [CAW-1:0] A_PD_CNT      = 8'h3E;
  localparam logic [CAW-1:0] A_TID_CPL0    = 8'h40;

  localparam logic [7:0] ID_VAL = 8'hC7;

  // CTRL 位
  localparam int C_RETRY_EN   = 0;
  localparam int C_PREEMPT_EN = 1;
  localparam int C_QUIESCE    = 2;
  localparam int C_TRC_EN     = 3;
  localparam int C_CRC_EN     = 4;
  localparam int C_RESTART_EN = 5;

  // ERR_STAT 位
  localparam int E_SW_DROP    = 0;
  localparam int E_EXEC_UNEXP = 1;
  localparam int E_SPILL_OVF  = 2;
  localparam int E_CSR_BAD    = 3;
  localparam int E_RES_BAD    = 4;
  localparam int E_ELOG_OVF   = 5;

  // IRQ_STAT 位
  localparam int I_COAL     = 0;
  localparam int I_ERRJOB   = 1;
  localparam int I_QUIESCED = 2;
  localparam int I_STARVE   = 3;

  // 派发 header：{tid, prio, resume, crc, nwords}，低位对齐
  function automatic logic [DW-1:0] mk_hdr(logic [TID_W-1:0] tid, logic [1:0] prio,
                                           logic resume, logic crc, logic [NW_W-1:0] nwords);
    return DW'({tid, prio, resume, crc, nwords});
  endfunction
endpackage
