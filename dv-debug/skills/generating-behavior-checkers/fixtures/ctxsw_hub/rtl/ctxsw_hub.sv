// ctxsw_hub：上下文切换控制中枢（单 module 实现，按区段划分功能，规格 v2）
module ctxsw_hub
  import ctxsw_hub_pkg::*;
(
  input  logic                clk,
  input  logic                rst_n,

  input  logic                hcmd_valid,
  output logic                hcmd_ready,
  input  logic [TID_W-1:0]    hcmd_tid,
  input  logic [1:0]          hcmd_prio,
  input  logic [NPERI-1:0]    hcmd_pmask,
  input  logic [NLANE-1:0]    hcmd_lmask,
  input  logic                hcmd_bar,

  input  logic                abort_valid,
  input  logic [TID_W-1:0]    abort_tid,
  input  logic                ctrl_pause,

  input  logic                csr_valid,
  output logic                csr_ready,
  input  logic                csr_write,
  input  logic [CAW-1:0]      csr_addr,
  input  logic [DW-1:0]       csr_wdata,
  output logic                csr_rvalid,
  output logic [DW-1:0]       csr_rdata,
  output logic                irq,

  output logic [NPERI-1:0]    ext_req,
  output logic [TID_W-1:0]    ext_tid   [NPERI],
  input  logic [NPERI-1:0]    ext_ack,
  output logic [NPERI-1:0]    ext_cancel,
  input  logic [NPERI-1:0]    rsp_valid,
  output logic [NPERI-1:0]    rsp_ready,
  input  logic [DW-1:0]       rsp_data  [NPERI],
  input  logic [NPERI-1:0]    rsp_last,
  input  logic [NPERI-1:0]    rsp_err,

  output logic [NLANE-1:0]    disp_valid,
  input  logic [NLANE-1:0]    disp_ready,
  output logic [NLANE-1:0]    disp_hdr,
  output logic [DW-1:0]       disp_data [NLANE],
  output logic [NLANE-1:0]    disp_last,
  output logic [NLANE-1:0]    disp_crc,

  input  logic [NLANE-1:0]    exec_done,
  input  logic [NLANE-1:0]    exec_err,

  input  logic [NLANE-1:0]    res_valid,
  output logic [NLANE-1:0]    res_ready,
  input  logic [1:0]          res_peri  [NLANE],
  input  logic [DW-1:0]       res_data  [NLANE],
  input  logic [NLANE-1:0]    res_last,

  output logic [NPERI-1:0]    pwr_req,
  input  logic [NPERI-1:0]    pwr_ack,

  output logic [NPERI-1:0]    wb_valid,
  input  logic [NPERI-1:0]    wb_ready,
  output logic [TID_W-1:0]    wb_tid    [NPERI],
  output logic [DW-1:0]       wb_data   [NPERI],
  output logic [NPERI-1:0]    wb_last,
  input  logic [NPERI-1:0]    wb_err,

  output logic [NLANE-1:0]    kill_req,
  input  logic [NLANE-1:0]    kill_ack,

  output logic [NLANE-1:0]    pre_req,
  input  logic [NLANE-1:0]    pre_ack,
  input  logic [NLANE-1:0]    pre_nack,
  input  logic [NLANE-1:0]    spill_valid,
  output logic [NLANE-1:0]    spill_ready,
  input  logic [DW-1:0]       spill_data [NLANE],
  input  logic [NLANE-1:0]    spill_last,

  output logic                cpl_valid,
  input  logic                cpl_ready,
  output logic [TID_W-1:0]    cpl_tid,
  output status_e             cpl_status,
  output logic [NW_W-1:0]     cpl_nwords,
  output logic [NPRE_W-1:0]   cpl_npre,

  output logic                trc_valid,
  input  logic                trc_ready,
  output logic [TID_W-1:0]    trc_tid,
  output logic [LANE_W-1:0]   trc_lane,
  output logic                trc_resume,

  output logic                prb_cq_enq,
  output logic                prb_cq_src,
  output logic                prb_adm_valid,
  output logic [SLOT_W-1:0]   prb_adm_slot,
  output logic                prb_adm_q,
  output logic [NPERI-1:0]    prb_ext_pick,
  output logic [SLOT_W-1:0]   prb_ext_slot [NPERI],
  output logic [NPERI-1:0]    prb_wb_pick,
  output logic [SLOT_W-1:0]   prb_wb_slot  [NPERI],
  output logic                prb_sch_pick,
  output logic [SLOT_W-1:0]   prb_sch_slot,
  output logic [LANE_W-1:0]   prb_sch_lane,
  output logic                prb_pre_pick,
  output logic [LANE_W-1:0]   prb_pre_lane,
  output logic                prb_cpl_pick,
  output logic [SLOT_W-1:0]   prb_cpl_slot
);

  // ===========================================================================
  // 内部常量、类型与函数
  // ===========================================================================
  // seq 用 32 位直接比较大小，未完成 job 的存活期远小于 2^32 次接纳，不处理回绕
  localparam int SEQ_W  = 32;
  localparam int CNT_W  = $clog2(MAXW + 1);
  localparam int SP_W   = $clog2(SPILLW + 1);
  localparam int PE_W   = $clog2(NPERI);
  localparam int IDLE_W = 13;
  localparam int CQC_W  = $clog2(CQ_DEPTH + 1);
  localparam int CQP_W  = $clog2(CQ_DEPTH);
  localparam int AGE_W  = 14;
  localparam int ELD    = 4;
  localparam int NTID   = 1 << TID_W;

  // 16 位性能/事件计数器的编号
  localparam int IC_CPL   = 0;
  localparam int IC_PRE   = 1;
  localparam int IC_LB    = 2;
  localparam int IC_PW    = IC_LB + NLANE;
  localparam int IC_RETRY = IC_PW + NPERI;
  localparam int IC_TMO   = IC_RETRY + 1;
  localparam int IC_KILL  = IC_TMO + 1;
  localparam int IC_RESW  = IC_KILL + 1;
  localparam int IC_WBW   = IC_RESW + 1;
  localparam int IC_CE    = IC_WBW + 1;
  localparam int IC_STARVE = IC_CE + 1;
  localparam int IC_PD    = IC_STARVE + 1;
  localparam int NPC      = IC_PD + 1;

  // 周边电源状态
  localparam logic [1:0] PW_ON    = 2'd0;
  localparam logic [1:0] PW_SLEEP = 2'd1;
  localparam logic [1:0] PW_OFF   = 2'd2;
  localparam logic [1:0] PW_WAKE  = 2'd3;

  typedef struct packed {
    logic              bar;
    logic [TID_W-1:0]  tid;
    logic [1:0]        prio;
    logic [NPERI-1:0]  pmask;
    logic [NLANE-1:0]  lmask;
  } cmd_t;

  typedef enum logic [1:0] {
    Q_RUN   = 2'd0,
    Q_DRAIN = 2'd1,
    Q_HALT  = 2'd2
  } qstate_e;

  typedef enum logic [1:0] {
    AK_NORMAL = 2'd0,
    AK_BAD    = 2'd1,
    AK_REJ    = 2'd2
  } adm_kind_e;

  function automatic logic [3:0] smax(input logic [3:0] a, input logic [3:0] b);
    return (a >= b) ? a : b;
  endfunction

  // CRC-16/CCITT：多项式 0x1021，每个字从 bit 31 到 bit 0 依次移入
  function automatic logic [15:0] crc16_word(input logic [15:0] c0, input logic [31:0] w);
    logic [15:0] c;
    logic        fb;
    c = c0;
    for (int i = 31; i >= 0; i--) begin
      fb = c[15] ^ w[i];
      c  = {c[14:0], 1'b0};
      if (fb) begin
        c = c ^ 16'h1021;
      end
    end
    return c;
  endfunction

  // SECDED(39,32)：数据位依次放在码字中非 2 的幂的位置，校验位 i 覆盖位置序号第 i 位为 1 的数据位，
  // 第 7 位是整个码字的总奇偶
  function automatic int ecc_pos(input int j);
    int pos;
    int n;
    pos = 0;
    n   = -1;
    for (int k = 1; k <= 38; k++) begin
      if (((k & (k - 1)) != 0) && (n < j)) begin
        n++;
        pos = k;
      end
    end
    return pos;
  endfunction

  function automatic logic [31:0] ecc_mask(input int i);
    logic [31:0] m;
    m = '0;
    for (int j = 0; j < 32; j++) begin
      m[j] = (((ecc_pos(j) >> i) & 1) != 0);
    end
    return m;
  endfunction

  localparam logic [31:0] EM0 = ecc_mask(0);
  localparam logic [31:0] EM1 = ecc_mask(1);
  localparam logic [31:0] EM2 = ecc_mask(2);
  localparam logic [31:0] EM3 = ecc_mask(3);
  localparam logic [31:0] EM4 = ecc_mask(4);
  localparam logic [31:0] EM5 = ecc_mask(5);

  function automatic logic [6:0] ecc_enc(input logic [31:0] d);
    logic [6:0] c;
    c[0] = ^(d & EM0);
    c[1] = ^(d & EM1);
    c[2] = ^(d & EM2);
    c[3] = ^(d & EM3);
    c[4] = ^(d & EM4);
    c[5] = ^(d & EM5);
    c[6] = (^d) ^ (^c[5:0]);
    return c;
  endfunction

  // 返回 {总奇偶差, 校验子[5:0]}
  function automatic logic [6:0] ecc_chk(input logic [31:0] d, input logic [6:0] c);
    logic [6:0] e;
    e = ecc_enc(d);
    return {(^d) ^ (^c), c[5:0] ^ e[5:0]};
  endfunction

  function automatic logic [31:0] ecc_fix(input logic [31:0] d, input logic [5:0] syn);
    logic [31:0] r;
    r = d;
    for (int j = 0; j < 32; j++) begin
      if (6'(ecc_pos(j)) == syn) begin
        r[j] = ~d[j];
      end
    end
    return r;
  endfunction

  // ===========================================================================
  // 状态寄存器声明
  // ===========================================================================
  // CSR
  logic [5:0]            ctrl_q;
  logic [15:0]           tid_en_q;
  logic [11:0]           tmo_q;
  logic [5:0]            err_q;
  logic [3:0]            irqs_q;
  logic [3:0]            irqm_q;
  logic [7:0]            coal_th_q;
  logic [8:0]            coal_cnt_q;
  logic [15:0]           pc_q       [NPC];
  logic [7:0]            trc_drop_q;
  logic [7:0]            tid_cpl_q  [NTID];
  logic                  inj_q;
  logic                  inj_dbl_q;
  logic                  sw_pend_q;
  cmd_t                  sw_cmd_q;
  logic [11:0]           age_th_q;
  logic [3:0]            rate_burst_q;
  logic [11:0]           rate_period_q;
  logic [11:0]           run_tmo_q;
  logic [3:0]            rsv_q;
  logic [11:0]           pd_idle_q;
  logic [NLANE-1:0]      lane_en_q;
  logic [11:0]           starve_th_q;
  logic [NPERI-1:0]      dep_q      [NPERI];
  logic [SLOT_W-1:0]     dbg_slot_q;
  logic [PE_W-1:0]       dbg_p_q;
  logic [2:0]            dbg_w_q;
  logic                  rvalid_q;
  logic [DW-1:0]         rdata_q;

  // 双命令队列：下标 0 为 LQ，1 为 HQ
  cmd_t                  cq_mem     [2][CQ_DEPTH];
  logic [CQP_W-1:0]      cq_wr_q    [2];
  logic [CQP_W-1:0]      cq_rd_q    [2];
  logic [CQC_W-1:0]      cq_cnt_q   [2];
  logic                  last_src_q;
  logic [2:0]            hq_streak_q;

  // 接纳
  logic [SEQ_W-1:0]      seq_cnt_q;

  // slot 表
  logic [2:0]            st_q       [NSLOT];
  logic [TID_W-1:0]      s_tid      [NSLOT];
  logic [1:0]            s_prio     [NSLOT];
  logic [NPERI-1:0]      s_pmask    [NSLOT];
  logic [NLANE-1:0]      s_lmask    [NSLOT];
  logic                  s_bar      [NSLOT];
  logic [SEQ_W-1:0]      s_seq      [NSLOT];
  logic [3:0]            s_status   [NSLOT];
  logic [NPRE_W-1:0]     s_npre     [NSLOT];
  logic                  s_resume   [NSLOT];
  logic                  s_abort    [NSLOT];
  logic                  s_killed   [NSLOT];
  logic                  s_starved  [NSLOT];
  logic                  s_restarted [NSLOT];
  logic [NPERI-1:0]      s_pend     [NSLOT];
  logic [NPERI-1:0]      s_retried  [NSLOT];
  logic [NPERI-1:0]      s_dirty    [NSLOT];
  logic [NW_W-1:0]       s_nwl      [NSLOT];
  logic [AGE_W-1:0]      s_age      [NSLOT];
  logic [AGE_W-1:0]      s_rage     [NSLOT];
  logic                  pf_v_q;
  logic [SLOT_W-1:0]     pf_slot_q;
  logic [NSLOT-1:0]      rs_pend_q;   // 重启延迟一拍，每 slot 一位：两条 lane 可能同拍重启

  // 周边电源状态机
  logic [1:0]            pw_st_q    [NPERI];
  logic [IDLE_W-1:0]     pw_idle_q  [NPERI];

  // 静默
  qstate_e               qs_q;

  // 提取引擎
  logic                  e_busy_q   [NPERI];
  logic                  e_ph_q     [NPERI];
  logic                  e_cancel_q [NPERI];
  logic [SLOT_W-1:0]     e_slot_q   [NPERI];
  logic [IDLE_W-1:0]     e_idle_q   [NPERI];
  logic [CNT_W-1:0]      e_wcnt_q   [NPERI];
  logic                  e_perr_q   [NPERI];
  logic                  e_povf_q   [NPERI];

  // 写回引擎
  logic                  wb_busy_q  [NPERI];
  logic [SLOT_W-1:0]     wb_slot_q  [NPERI];
  logic [CNT_W-1:0]      wb_idx_q   [NPERI];

  // 存储：上下文（数据 + SECDED 校验位）、现场、结果缓冲
  logic [DW-1:0]         ctx_mem    [NSLOT][NPERI][MAXW];
  logic [6:0]            ctx_ecc    [NSLOT][NPERI][MAXW];
  logic [CNT_W-1:0]      ctx_cnt    [NSLOT][NPERI];
  logic [DW-1:0]         sp_mem     [NSLOT][SPILLW];
  logic [SP_W-1:0]       sp_cnt     [NSLOT];
  logic [DW-1:0]         res_mem    [NSLOT][NPERI][MAXW];
  logic [CNT_W-1:0]      res_cnt    [NSLOT][NPERI];

  // lane
  logic                  l_busy_q   [NLANE];
  logic [SLOT_W-1:0]     l_job_q    [NLANE];

  // 派发流
  logic                  d_act_q    [NLANE];
  logic                  d_hdr_q    [NLANE];
  logic                  d_tail_q   [NLANE];
  logic                  d_crcen_q  [NLANE];
  logic [15:0]           d_crcv_q   [NLANE];
  logic [SLOT_W-1:0]     d_slot_q   [NLANE];
  logic [NW_W-1:0]       d_idx_q    [NLANE];

  // 抢占
  logic                  pr_req_q;
  logic [LANE_W-1:0]     pr_lane_q;
  logic [SLOT_W-1:0]     pr_slot_q;
  logic                  pr_spw_q;
  logic [SP_W-1:0]       pr_sidx_q;

  // 完成
  logic                  c_busy_q;
  logic [SLOT_W-1:0]     c_slot_q;

  // 限速
  logic [11:0]           rate_pcnt_q;
  logic [3:0]            tokens_q;

  // 错误日志
  logic [7:0]            el_mem     [ELD];
  logic [1:0]            el_wr_q;
  logic [1:0]            el_rd_q;
  logic [2:0]            el_cnt_q;

  // 跟踪 FIFO
  logic [LANE_W+TID_W:0] t_mem [2];
  logic                  t_wr_q;
  logic                  t_rd_q;
  logic [1:0]            t_cnt_q;

  // ===========================================================================
  // 组合信号声明
  // ===========================================================================
  logic                  csr_wr;
  logic                  csr_rd;
  logic                  csr_addr_def;
  logic                  csr_slot_hit;
  logic [DW-1:0]         csr_rd_val;
  logic [NPC-1:0]        pc_clr;
  logic [3:0]            pc_inc     [NPC];
  logic                  wr_trc_drop;
  logic                  csr_cnt_hit;
  int                    csr_cnt_idx;
  logic [3:0]            any_occ_n;
  logic [5:0]            err_set;
  logic [3:0]            irq_set;
  logic [8:0]            coal_cnt_n;
  logic [8:0]            coal_th_eff;
  logic                  coal_hit;

  logic                  ev_exec_unexp;
  logic                  ev_spill_ovf;
  logic                  ev_cpl_err;
  logic                  ev_quiesced;
  logic                  ev_trc_drop;
  logic                  inj_consume;
  logic                  sw_taken;

  logic [1:0]            cq_full;
  logic [1:0]            cq_ne;
  logic [1:0]            cq_enq_q;
  logic [1:0]            cq_deq_q;
  logic                  cq_enq;
  logic                  cq_src_sw;
  logic                  hw_el;
  logic                  sw_el;
  logic                  hw_q;
  logic                  sw_q;
  logic                  enq_q;
  cmd_t                  cq_in;
  cmd_t                  adm_cmd;

  logic                  adm_valid;
  logic                  adm_q;
  logic [SLOT_W-1:0]     adm_slot;
  adm_kind_e             adm_kind;
  logic                  free_any;
  logic [SLOT_W-1:0]     free_slot;
  logic [3:0]            nfree;

  logic                  occ        [NSLOT];
  logic                  head       [NSLOT];
  logic                  bar_blk    [NSLOT];
  logic                  older_any  [NSLOT];
  logic [NSLOT-1:0]      starve_ev_v;
  logic                  cancel_hit [NSLOT];
  logic                  starve_ev  [NSLOT];
  logic [NLANE-1:0]      l_avail;
  logic                  restart_ok [NLANE];
  logic                  pw_demand  [NPERI];
  logic                  pw_on      [NPERI];
  logic                  wb_cand_v  [NPERI];
  logic [1:0]            pw_st_n    [NPERI];
  logic                  pw_sleep_ev [NPERI];
  logic                  ab_ext_hit [NSLOT];
  logic                  ab_rdy_hit [NSLOT];
  logic                  abort_eff  [NSLOT];
  logic [3:0]            stat_in    [NSLOT];
  logic                  any_active;
  logic                  any_done_head;
  logic [1:0]            eprio      [NSLOT];
  logic                  eng_on     [NSLOT];
  logic                  wb_on      [NSLOT];
  logic                  dirty_any  [NSLOT];
  logic                  eng_busy_on [NSLOT][NPERI];
  logic                  dep_ok     [NSLOT][NPERI];

  logic                  sch_en;
  logic                  sch_found;
  logic                  sch_pick;
  logic [SLOT_W-1:0]     sch_slot;
  logic [LANE_W-1:0]     sch_lane;
  logic [NLANE-1:0]      l_free;
  logic                  rate_on;
  logic                  rate_refill;

  logic                  pre_pick;
  logic [LANE_W-1:0]     pre_lane;
  logic [SLOT_W-1:0]     pre_vslot;
  logic                  pr_inprog;
  logic                  pr_ack;
  logic                  pr_nack_eff;
  logic                  pre_go;
  logic                  sp_fire;
  logic                  sp_last;

  logic [NLANE-1:0]      ex_run;
  logic [NLANE-1:0]      ex_fire;
  logic [NLANE-1:0]      ex_to_wb;
  logic [NLANE-1:0]      kill_fire;
  logic [NLANE-1:0]      res_fire;
  logic [NLANE-1:0]      res_st;
  logic [NLANE-1:0]      res_bad;

  logic                  e_ign        [NPERI];
  logic                  e_hs         [NPERI];
  logic                  e_rfire      [NPERI];
  logic                  e_prog       [NPERI];
  logic                  e_lastf      [NPERI];
  logic                  e_wst        [NPERI];
  logic                  e_wovf       [NPERI];
  logic                  e_errf       [NPERI];
  logic                  e_ovff       [NPERI];
  logic                  e_retry      [NPERI];
  logic                  e_end        [NPERI];
  logic [3:0]            e_stat       [NPERI];
  logic                  e_to         [NPERI];
  logic                  e_cand_v     [NPERI];
  logic [NSLOT-1:0]      e_cand       [NPERI];
  logic                  e_pick_v     [NPERI];
  logic [SLOT_W-1:0]     e_pick_slot  [NPERI];
  logic                  e_inj        [NPERI];
  logic [NPERI-1:0]      ext_pick;

  logic                  wb_pick_v    [NPERI];
  logic [SLOT_W-1:0]     wb_pick_slot [NPERI];
  logic                  wb_fire      [NPERI];
  logic                  wb_lastf     [NPERI];

  logic                  d_hdr_fire   [NLANE];
  logic                  d_last_fire  [NLANE];
  logic                  d_data_fire  [NLANE];
  logic                  d_ce_fire    [NLANE];
  logic                  d_ue_fire    [NLANE];
  logic [NW_W-1:0]       d_nw         [NLANE];
  logic                  d_in_sp      [NLANE];
  logic                  d_dlast      [NLANE];
  logic [DW-1:0]         d_dfix       [NLANE];
  logic                  d_ce         [NLANE];
  logic                  d_ue         [NLANE];

  logic                  c_pick_v;
  logic [SLOT_W-1:0]     c_pick_slot;
  logic                  cpl_fire;

  logic                  el_pop;
  logic                  el_push;
  logic                  el_drop;

  logic                  trc_push;
  logic                  trc_pop;
  logic                  trc_enq;
  logic                  trc_drop_ev;

  qstate_e               qs_n;
  logic                  lane_any_busy;

  logic [DW-1:0]         dbg_word;
  logic                  dbg_exist;

  // ===========================================================================
  // 区段 1：CSR 译码与读
  // ===========================================================================
  assign csr_ready = 1'b1;
  assign csr_wr    = csr_valid &  csr_write;
  assign csr_rd    = csr_valid & ~csr_write;

  // SLOT_STATE 窗口 0x20 + s
  assign csr_slot_hit = (csr_addr[CAW-1:SLOT_W] == A_SLOT0[CAW-1:SLOT_W]);

  // 16 位计数器的地址译码（LANE_BUSY、PERI_WORDS、事件计数、CPL/PRE）
  always_comb begin
    csr_cnt_hit = 1'b1;
    csr_cnt_idx = 0;
    if (csr_addr == A_CPL_CNT) begin
      csr_cnt_idx = IC_CPL;
    end else if (csr_addr == A_PRE_CNT) begin
      csr_cnt_idx = IC_PRE;
    end else if ((csr_addr >= A_LANE_BUSY0) && (csr_addr < A_LANE_BUSY0 + CAW'(NLANE))) begin
      csr_cnt_idx = IC_LB + int'(csr_addr - A_LANE_BUSY0);
    end else if ((csr_addr >= A_PERI_WORDS0) && (csr_addr < A_PERI_WORDS0 + CAW'(NPERI))) begin
      csr_cnt_idx = IC_PW + int'(csr_addr - A_PERI_WORDS0);
    end else if (csr_addr == A_RETRY_CNT) begin
      csr_cnt_idx = IC_RETRY;
    end else if (csr_addr == A_TMO_CNT) begin
      csr_cnt_idx = IC_TMO;
    end else if (csr_addr == A_KILL_CNT) begin
      csr_cnt_idx = IC_KILL;
    end else if (csr_addr == A_RES_WORDS) begin
      csr_cnt_idx = IC_RESW;
    end else if (csr_addr == A_WB_WORDS) begin
      csr_cnt_idx = IC_WBW;
    end else if (csr_addr == A_ECC_CE_CNT) begin
      csr_cnt_idx = IC_CE;
    end else if (csr_addr == A_STARVE_CNT) begin
      csr_cnt_idx = IC_STARVE;
    end else if (csr_addr == A_PD_CNT) begin
      csr_cnt_idx = IC_PD;
    end else begin
      csr_cnt_hit = 1'b0;
    end
  end

  always_comb begin
    pc_clr = '0;
    if (csr_wr && csr_cnt_hit) begin
      pc_clr[csr_cnt_idx] = 1'b1;
    end
  end

  assign wr_trc_drop = csr_wr && (csr_addr == A_TRC_DROP);

  always_comb begin
    csr_addr_def = csr_cnt_hit || csr_slot_hit;
    case (csr_addr)
      A_ID, A_CAP, A_CTRL, A_TID_EN, A_TMO, A_STATUS, A_ERR_STAT, A_IRQ_STAT,
      A_IRQ_MASK, A_COAL_TH, A_TRC_DROP, A_INJ_ECC, A_ELOG_CNT, A_ELOG_POP,
      A_CMD, A_AGE_TH, A_RATE_BURST, A_RATE_PERIOD, A_RUN_TMO, A_RSV,
      A_DBG_SEL, A_DBG_DATA, A_PD_IDLE, A_LANE_EN, A_PWR_STAT, A_CANCEL, A_STARVE_TH:
        csr_addr_def = 1'b1;
      default: ;
    endcase
    if ((csr_addr >= A_DEP0) && (csr_addr < A_DEP0 + CAW'(NPERI))) begin
      csr_addr_def = 1'b1;
    end
    if ((csr_addr >= A_TID_CPL0) && (csr_addr < A_TID_CPL0 + CAW'(NTID))) begin
      csr_addr_def = 1'b1;
    end
  end

  // STATUS[0] 用的占用计数
  always_comb begin
    any_occ_n = '0;
    for (int s = 0; s < NSLOT; s++) begin
      if (st_q[s] != SS_FREE) begin
        any_occ_n = any_occ_n + 4'd1;
      end
    end
  end

  // 调试窗口：直接读存储值，不纠错
  always_comb begin
    dbg_exist = (st_q[dbg_slot_q] != SS_FREE) && (dbg_w_q < 3'(ctx_cnt[dbg_slot_q][dbg_p_q])) &&
                (dbg_w_q < 3'(MAXW));
    dbg_word  = dbg_exist ? ctx_mem[dbg_slot_q][dbg_p_q][dbg_w_q] : '0;
  end

  // 读数据：读取第 t 拍开始时的寄存器值
  always_comb begin
    csr_rd_val = '0;
    case (csr_addr)
      A_ID:         csr_rd_val = DW'(ID_VAL);
      A_CAP:        csr_rd_val = DW'({4'(NLANE), 4'(NSLOT), 4'(NPERI)});
      A_CTRL:       csr_rd_val = DW'(ctrl_q);
      A_TID_EN:     csr_rd_val = DW'(tid_en_q);
      A_TMO:        csr_rd_val = DW'(tmo_q);
      A_STATUS: begin
        csr_rd_val[0] = (any_occ_n == 0) && (cq_cnt_q[0] == 0) && (cq_cnt_q[1] == 0) && !sw_pend_q;
        csr_rd_val[1] = (qs_q == Q_HALT);
        csr_rd_val[2] = (qs_q == Q_DRAIN);
        for (int s = 0; s < NSLOT; s++) begin
          csr_rd_val[8+s] = (st_q[s] != SS_FREE);
        end
      end
      A_ERR_STAT:   csr_rd_val = DW'(err_q);
      A_IRQ_STAT:   csr_rd_val = DW'(irqs_q);
      A_IRQ_MASK:   csr_rd_val = DW'(irqm_q);
      A_COAL_TH:    csr_rd_val = DW'(coal_th_q);
      A_TRC_DROP:   csr_rd_val = DW'(trc_drop_q);
      A_ELOG_CNT:   csr_rd_val = DW'(el_cnt_q);
      A_ELOG_POP:   csr_rd_val = (el_cnt_q != 0) ? DW'(el_mem[el_rd_q]) : '0;
      A_AGE_TH:     csr_rd_val = DW'(age_th_q);
      A_RATE_BURST: csr_rd_val = DW'(rate_burst_q);
      A_RATE_PERIOD: csr_rd_val = DW'(rate_period_q);
      A_RUN_TMO:    csr_rd_val = DW'(run_tmo_q);
      A_RSV:        csr_rd_val = DW'(rsv_q);
      A_PD_IDLE:    csr_rd_val = DW'(pd_idle_q);
      A_LANE_EN:    csr_rd_val = DW'(lane_en_q);
      A_STARVE_TH:  csr_rd_val = DW'(starve_th_q);
      A_PWR_STAT: begin
        for (int p = 0; p < NPERI; p++) begin
          csr_rd_val[p] = pw_on[p];
        end
      end
      A_DBG_SEL:    csr_rd_val = DW'({dbg_w_q, 2'b00, dbg_p_q, 1'b0, dbg_slot_q});
      A_DBG_DATA:   csr_rd_val = dbg_word;
      default: begin
        if (csr_cnt_hit) begin
          csr_rd_val = DW'(pc_q[csr_cnt_idx]);
        end
        if (csr_slot_hit) begin
          // 空闲 slot 整个寄存器读 0
          if (st_q[csr_addr[SLOT_W-1:0]] != SS_FREE) begin
            csr_rd_val = DW'({s_tid[csr_addr[SLOT_W-1:0]], 1'b0, st_q[csr_addr[SLOT_W-1:0]]});
          end
        end
        for (int p = 0; p < NPERI; p++) begin
          if (csr_addr == A_DEP0 + CAW'(p)) begin
            csr_rd_val = DW'(dep_q[p]);
          end
        end
        for (int t = 0; t < NTID; t++) begin
          if (csr_addr == A_TID_CPL0 + CAW'(t)) begin
            csr_rd_val = DW'(tid_cpl_q[t]);
          end
        end
      end
    endcase
  end

  assign csr_rvalid = rvalid_q;
  assign csr_rdata  = rdata_q;
  assign irq        = |(irqs_q & irqm_q);

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      rvalid_q <= 1'b0;
      rdata_q  <= '0;
    end else begin
      rvalid_q <= csr_rd;
      rdata_q  <= csr_rd ? csr_rd_val : '0;
    end
  end

  // ===========================================================================
  // 区段 2：CSR 写（配置寄存器、W1C、注入、软件命令）
  // ===========================================================================
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      ctrl_q        <= '0;
      tid_en_q      <= 16'hFFFF;
      tmo_q         <= '0;
      irqm_q        <= '0;
      coal_th_q     <= 8'd1;
      age_th_q      <= '0;
      rate_burst_q  <= '0;
      rate_period_q <= '0;
      run_tmo_q     <= '0;
      rsv_q         <= '0;
      pd_idle_q     <= '0;
      lane_en_q     <= '1;
      starve_th_q   <= '0;
      dbg_slot_q    <= '0;
      dbg_p_q       <= '0;
      dbg_w_q       <= '0;
      for (int p = 0; p < NPERI; p++) begin
        dep_q[p] <= '0;
      end
    end else if (csr_wr) begin
      case (csr_addr)
        A_CTRL:        ctrl_q        <= csr_wdata[5:0];
        A_TID_EN:      tid_en_q      <= csr_wdata[15:0];
        A_TMO:         tmo_q         <= csr_wdata[11:0];
        A_IRQ_MASK:    irqm_q        <= csr_wdata[3:0];
        A_COAL_TH:     coal_th_q     <= csr_wdata[7:0];
        A_AGE_TH:      age_th_q      <= csr_wdata[11:0];
        A_RATE_BURST:  rate_burst_q  <= csr_wdata[3:0];
        A_RATE_PERIOD: rate_period_q <= csr_wdata[11:0];
        A_RUN_TMO:     run_tmo_q     <= csr_wdata[11:0];
        A_RSV:         rsv_q         <= csr_wdata[3:0];
        A_PD_IDLE:     pd_idle_q     <= csr_wdata[11:0];
        A_LANE_EN:     lane_en_q     <= csr_wdata[NLANE-1:0];
        A_STARVE_TH:   starve_th_q   <= csr_wdata[11:0];
        A_DBG_SEL: begin
          dbg_slot_q <= csr_wdata[SLOT_W-1:0];
          dbg_p_q    <= csr_wdata[4+PE_W-1:4];
          dbg_w_q    <= csr_wdata[10:8];
        end
        default: begin
          for (int p = 0; p < NPERI; p++) begin
            if (csr_addr == A_DEP0 + CAW'(p)) begin
              dep_q[p] <= csr_wdata[NPERI-1:0];
            end
          end
        end
      endcase
    end
  end

  // ERR_STAT：W1C，硬件置位优先于软件清除
  always_comb begin
    err_set = '0;
    err_set[E_SW_DROP]    = csr_wr && (csr_addr == A_CMD) && sw_pend_q;
    err_set[E_EXEC_UNEXP] = ev_exec_unexp;
    err_set[E_SPILL_OVF]  = ev_spill_ovf;
    err_set[E_CSR_BAD]    = csr_valid && !csr_addr_def;
    err_set[E_RES_BAD]    = |res_bad;
    err_set[E_ELOG_OVF]   = el_drop;
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      err_q <= '0;
    end else begin
      if (csr_wr && (csr_addr == A_ERR_STAT)) begin
        err_q <= (err_q & ~csr_wdata[5:0]) | err_set;
      end else begin
        err_q <= err_q | err_set;
      end
    end
  end

  // IRQ_STAT：W1C
  always_comb begin
    coal_cnt_n  = coal_cnt_q + 9'd1;
    coal_th_eff = (coal_th_q == 8'd0) ? 9'd1 : {1'b0, coal_th_q};
    coal_hit    = cpl_fire && (coal_cnt_n >= coal_th_eff);
    irq_set     = '0;
    irq_set[I_COAL]     = coal_hit;
    irq_set[I_ERRJOB]   = cpl_fire && ev_cpl_err;
    irq_set[I_QUIESCED] = ev_quiesced;
    irq_set[I_STARVE]   = |starve_ev_v;
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      irqs_q     <= '0;
      coal_cnt_q <= '0;
    end else begin
      if (csr_wr && (csr_addr == A_IRQ_STAT)) begin
        irqs_q <= (irqs_q & ~csr_wdata[3:0]) | irq_set;
      end else begin
        irqs_q <= irqs_q | irq_set;
      end
      if (cpl_fire) begin
        coal_cnt_q <= coal_hit ? 9'd0 : coal_cnt_n;
      end
    end
  end

  // ECC 注入：写 INJ_ECC 武装，wdata[0] 选单/双比特；同拍写入优先（重新武装）
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      inj_q     <= 1'b0;
      inj_dbl_q <= 1'b0;
    end else if (csr_wr && (csr_addr == A_INJ_ECC)) begin
      inj_q     <= 1'b1;
      inj_dbl_q <= csr_wdata[0];
    end else if (inj_consume) begin
      inj_q <= 1'b0;
    end
  end

  // 软件命令寄存
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      sw_pend_q <= 1'b0;
      sw_cmd_q  <= '0;
    end else begin
      if (sw_taken) begin
        sw_pend_q <= 1'b0;
      end
      if (csr_wr && (csr_addr == A_CMD) && !sw_pend_q) begin
        sw_pend_q       <= 1'b1;
        sw_cmd_q.tid    <= csr_wdata[3:0];
        sw_cmd_q.prio   <= csr_wdata[5:4];
        sw_cmd_q.pmask  <= csr_wdata[9:6];
        sw_cmd_q.lmask  <= csr_wdata[11:10];
        sw_cmd_q.bar    <= csr_wdata[12];
      end
    end
  end

  // ===========================================================================
  // 区段 3：计数器（16 位事件计数、TRC_DROP、TID_CPL）
  // ===========================================================================
  // 单拍增量可以大于 1；写清零与递增同拍时结果等于增量
  always_comb begin
    for (int i = 0; i < NPC; i++) begin
      pc_inc[i] = 4'd0;
    end
    pc_inc[IC_CPL] = 4'(cpl_fire);
    pc_inc[IC_PRE] = 4'(sp_last);
    for (int l = 0; l < NLANE; l++) begin
      pc_inc[IC_LB + l] = 4'(!l_free[l]);
      pc_inc[IC_KILL]   = pc_inc[IC_KILL] + 4'(kill_req[l]);
      pc_inc[IC_RESW]   = pc_inc[IC_RESW] + 4'(res_st[l]);
      pc_inc[IC_CE]     = pc_inc[IC_CE]   + 4'(d_ce_fire[l]);
    end
    for (int s = 0; s < NSLOT; s++) begin
      pc_inc[IC_STARVE] = pc_inc[IC_STARVE] + 4'(starve_ev[s]);
    end
    for (int p = 0; p < NPERI; p++) begin
      pc_inc[IC_PD] = pc_inc[IC_PD] + 4'(pw_sleep_ev[p]);
      pc_inc[IC_PW + p] = 4'(e_wst[p]);
      pc_inc[IC_RETRY]  = pc_inc[IC_RETRY] + 4'(e_retry[p]);
      pc_inc[IC_TMO]    = pc_inc[IC_TMO]   + 4'(e_cancel_q[p]);
      pc_inc[IC_WBW]    = pc_inc[IC_WBW]   + 4'(wb_fire[p]);
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int i = 0; i < NPC; i++) begin
        pc_q[i] <= '0;
      end
    end else begin
      for (int i = 0; i < NPC; i++) begin
        if (pc_inc[i] != 4'd0) begin
          pc_q[i] <= (pc_clr[i] ? 16'd0 : pc_q[i]) + 16'(pc_inc[i]);
        end else if (pc_clr[i]) begin
          pc_q[i] <= '0;
        end
      end
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      trc_drop_q <= '0;
    end else if (ev_trc_drop) begin
      if (wr_trc_drop) begin
        trc_drop_q <= 8'd1;
      end else if (trc_drop_q != 8'hFF) begin
        trc_drop_q <= trc_drop_q + 8'd1;
      end
    end else if (wr_trc_drop) begin
      trc_drop_q <= '0;
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int t = 0; t < NTID; t++) begin
        tid_cpl_q[t] <= '0;
      end
    end else begin
      for (int t = 0; t < NTID; t++) begin
        if (cpl_fire && (s_tid[c_slot_q] == TID_W'(t))) begin
          tid_cpl_q[t] <= (csr_wr && (csr_addr == A_TID_CPL0 + CAW'(t))) ? 8'd1 : tid_cpl_q[t] + 8'd1;
        end else if (csr_wr && (csr_addr == A_TID_CPL0 + CAW'(t))) begin
          tid_cpl_q[t] <= '0;
        end
      end
    end
  end

  // ===========================================================================
  // 区段 4：双命令队列
  // ===========================================================================
  always_comb begin
    for (int q = 0; q < 2; q++) begin
      cq_full[q] = (cq_cnt_q[q] == CQC_W'(CQ_DEPTH));
      cq_ne[q]   = (cq_cnt_q[q] != '0);
    end
  end

  // prio>=2 进 HQ；两个来源都有资格时选上次入队者的另一方；last_src_q: 0 硬件，1 软件
  always_comb begin
    hw_q = hcmd_prio[1];
    sw_q = sw_cmd_q.prio[1];
    hw_el = hcmd_valid && !cq_full[hw_q];
    sw_el = sw_pend_q  && !cq_full[sw_q];
    cq_src_sw  = sw_el && (!hw_el || (last_src_q == 1'b0));
    cq_enq     = hw_el || sw_el;
    // 就绪与 hcmd_valid 无关：只看硬件命令的目标队列和软件是否有资格
    hcmd_ready = !cq_full[hw_q] && (!sw_el || (last_src_q == 1'b1));
    sw_taken   = cq_enq && cq_src_sw;
    enq_q      = cq_src_sw ? sw_q : hw_q;
    cq_in      = cq_src_sw ? sw_cmd_q : '{bar: hcmd_bar, tid: hcmd_tid, prio: hcmd_prio,
                                           pmask: hcmd_pmask, lmask: hcmd_lmask};
    for (int q = 0; q < 2; q++) begin
      cq_enq_q[q] = cq_enq && (enq_q == 1'(q));
      cq_deq_q[q] = adm_valid && (adm_q == 1'(q));
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int q = 0; q < 2; q++) begin
        for (int i = 0; i < CQ_DEPTH; i++) begin
          cq_mem[q][i] <= '0;
        end
        cq_wr_q[q]  <= '0;
        cq_rd_q[q]  <= '0;
        cq_cnt_q[q] <= '0;
      end
      last_src_q <= 1'b1;
    end else begin
      for (int q = 0; q < 2; q++) begin
        if (cq_enq_q[q]) begin
          cq_mem[q][cq_wr_q[q]] <= cq_in;
          cq_wr_q[q] <= (cq_wr_q[q] == CQP_W'(CQ_DEPTH - 1)) ? '0 : cq_wr_q[q] + 1'b1;
        end
        if (cq_deq_q[q]) begin
          cq_rd_q[q] <= (cq_rd_q[q] == CQP_W'(CQ_DEPTH - 1)) ? '0 : cq_rd_q[q] + 1'b1;
        end
        case ({cq_enq_q[q], cq_deq_q[q]})
          2'b10:   cq_cnt_q[q] <= cq_cnt_q[q] + 1'b1;
          2'b01:   cq_cnt_q[q] <= cq_cnt_q[q] - 1'b1;
          default: cq_cnt_q[q] <= cq_cnt_q[q];
        endcase
      end
      if (cq_enq) begin
        last_src_q <= cq_src_sw;
      end
    end
  end

  assign prb_cq_enq = cq_enq;
  assign prb_cq_src = cq_enq && cq_src_sw;

  // ===========================================================================
  // 区段 5：接纳（HQ/LQ 选择、保留 slot、连续 HQ 计数）
  // ===========================================================================
  always_comb begin
    free_any  = 1'b0;
    free_slot = '0;
    nfree     = '0;
    for (int s = NSLOT - 1; s >= 0; s--) begin
      if (st_q[s] == SS_FREE) begin
        free_any  = 1'b1;
        free_slot = SLOT_W'(s);
        nfree     = nfree + 4'd1;
      end
    end
  end

  always_comb begin
    logic hq_ok;
    logic lq_ok;
    logic pref_hq;
    hq_ok   = cq_ne[1] && (nfree > 4'd0);
    lq_ok   = cq_ne[0] && (nfree > rsv_q);
    if (cq_ne[1] && cq_ne[0]) begin
      pref_hq = (hq_streak_q != 3'd4);
    end else begin
      pref_hq = cq_ne[1];
    end
    adm_q     = pref_hq;
    adm_valid = 1'b0;
    if (pref_hq) begin
      if (hq_ok) begin
        adm_valid = 1'b1;
        adm_q     = 1'b1;
      end else if (lq_ok) begin
        adm_valid = 1'b1;
        adm_q     = 1'b0;
      end
    end else begin
      if (lq_ok) begin
        adm_valid = 1'b1;
        adm_q     = 1'b0;
      end else if (hq_ok) begin
        adm_valid = 1'b1;
        adm_q     = 1'b1;
      end
    end
    adm_valid = adm_valid && (qs_q == Q_RUN);
    adm_slot  = free_slot;
    adm_cmd   = cq_mem[adm_q][cq_rd_q[adm_q]];
  end

  always_comb begin
    if ((adm_cmd.pmask == '0) || (adm_cmd.lmask == '0)) begin
      adm_kind = AK_BAD;
    end else if (!tid_en_q[adm_cmd.tid]) begin
      adm_kind = AK_REJ;
    end else begin
      adm_kind = AK_NORMAL;
    end
  end

  assign prb_adm_valid = adm_valid;
  assign prb_adm_slot  = adm_valid ? adm_slot : '0;
  assign prb_adm_q     = adm_valid && adm_q;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      seq_cnt_q   <= '0;
      hq_streak_q <= '0;
    end else if (adm_valid) begin
      seq_cnt_q <= seq_cnt_q + 1'b1;
      if (adm_q) begin
        // 饱和在 7，避免回绕后又等于 4
        if (cq_ne[0] && (hq_streak_q != 3'd7)) begin
          hq_streak_q <= hq_streak_q + 1'b1;
        end
      end else begin
        hq_streak_q <= '0;
      end
    end
  end

  // ===========================================================================
  // 区段 6：slot 表基础信息（队头、barrier、abort、老化）
  // ===========================================================================
  always_comb begin
    any_active    = 1'b0;
    any_done_head = 1'b0;
    for (int s = 0; s < NSLOT; s++) begin
      occ[s]       = (st_q[s] != SS_FREE);
      head[s]      = occ[s];
      bar_blk[s]   = 1'b0;
      older_any[s] = 1'b0;
      for (int t = 0; t < NSLOT; t++) begin
        if ((t != s) && (st_q[t] != SS_FREE) && (s_seq[t] < s_seq[s])) begin
          older_any[s] = 1'b1;
          if (s_tid[t] == s_tid[s]) begin
            head[s] = 1'b0;
          end
          if (s_bar[t]) begin
            bar_blk[s] = 1'b1;
          end
        end
      end
    end
    for (int s = 0; s < NSLOT; s++) begin
      case (st_q[s])
        SS_EXTRACT, SS_DISPATCH, SS_RUN, SS_PREEMPT, SS_WRITEBACK: any_active = 1'b1;
        default: ;
      endcase
      if ((st_q[s] == SS_DONE) && head[s]) begin
        any_done_head = 1'b1;
      end
    end
  end

  // abort：作用于第 t 拍开始时 tid 相同的 EXTRACT/READY job；
  // 同拍被调度选中的 READY job 不受影响，同拍接纳的 job 此时仍是空闲所以也不受影响
  always_comb begin
    for (int s = 0; s < NSLOT; s++) begin
      // CANCEL 写按 slot 号产生与 abort 相同的效果，slot 空闲时状态判断自然不命中
      cancel_hit[s] = csr_wr && (csr_addr == A_CANCEL) && (csr_wdata[SLOT_W-1:0] == SLOT_W'(s));
      ab_ext_hit[s] = (st_q[s] == SS_EXTRACT) &&
                      ((abort_valid && (s_tid[s] == abort_tid)) || cancel_hit[s]);
      ab_rdy_hit[s] = (st_q[s] == SS_READY) &&
                      ((abort_valid && (s_tid[s] == abort_tid)) || cancel_hit[s]) &&
                      !(sch_pick && (sch_slot == SLOT_W'(s)));
      abort_eff[s]  = s_abort[s] || ab_ext_hit[s];
    end
  end

  // 老化：eprio = min(3, prio + floor(age/AGE_TH))，age 为进入 READY 后经过的拍数
  always_comb begin
    logic [AGE_W-1:0] th1;
    logic [AGE_W-1:0] th2;
    logic [AGE_W-1:0] th3;
    logic [2:0]       inc;
    logic [3:0]       sum;
    th1 = AGE_W'(age_th_q);
    th2 = AGE_W'(age_th_q) << 1;
    th3 = th1 + th2;
    for (int s = 0; s < NSLOT; s++) begin
      inc = 3'd0;
      if (age_th_q != 12'd0) begin
        inc = 3'(s_age[s] >= th1) + 3'(s_age[s] >= th2) + 3'(s_age[s] >= th3);
      end
      sum = {2'b00, s_prio[s]} + {1'b0, inc};
      eprio[s] = (sum > 4'd3) ? 2'd3 : sum[1:0];
    end
  end

  // 饥饿监测：READY 持续拍数达到 STARVE_TH 且本次 READY 期间尚未标记
  always_comb begin
    for (int s = 0; s < NSLOT; s++) begin
      starve_ev[s]   = (st_q[s] == SS_READY) && (starve_th_q != 12'd0) && !s_starved[s] &&
                       (s_age[s] >= AGE_W'(starve_th_q));
      starve_ev_v[s] = starve_ev[s];
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int s = 0; s < NSLOT; s++) begin
        s_age[s]  <= '0;
        s_rage[s] <= '0;
        s_starved[s] <= 1'b0;
      end
    end else begin
      for (int s = 0; s < NSLOT; s++) begin
        if (st_q[s] == SS_READY) begin
          if (s_age[s] != {AGE_W{1'b1}}) begin
            s_age[s] <= s_age[s] + 1'b1;
          end
        end else begin
          s_age[s] <= '0;
        end
        if (st_q[s] == SS_READY) begin
          if (starve_ev[s]) begin
            s_starved[s] <= 1'b1;
          end
        end else begin
          s_starved[s] <= 1'b0;
        end
        if (st_q[s] == SS_RUN) begin
          if (s_rage[s] != {AGE_W{1'b1}}) begin
            s_rage[s] <= s_rage[s] + 1'b1;
          end
        end else begin
          s_rage[s] <= '0;
        end
      end
    end
  end

  // ===========================================================================
  // 区段 7：slot 状态转移与 status 并入
  // ===========================================================================
  logic [3:0]        sb_base   [NSLOT];
  logic [2:0]        st_n      [NSLOT];
  logic [3:0]        status_n  [NSLOT];
  logic [NPERI-1:0]  pend_n    [NSLOT];
  logic [NPERI-1:0]  retried_n [NSLOT];
  logic [NW_W-1:0]   nwl_n     [NSLOT];
  logic [NPRE_W-1:0] npre_n    [NSLOT];
  logic              resume_n  [NSLOT];
  logic              abort_n   [NSLOT];

  always_comb begin
    for (int s = 0; s < NSLOT; s++) begin
      st_n[s]      = st_q[s];
      sb_base[s]   = s_status[s];
      pend_n[s]    = s_pend[s];
      retried_n[s] = s_retried[s];
      nwl_n[s]     = s_nwl[s];
      npre_n[s]    = s_npre[s];
      resume_n[s]  = s_resume[s];
      abort_n[s]   = s_abort[s];
      stat_in[s]   = '0;
      eng_on[s]    = 1'b0;
      wb_on[s]     = 1'b0;
      dirty_any[s] = (s_dirty[s] != '0);
      for (int p = 0; p < NPERI; p++) begin
        eng_busy_on[s][p] = e_busy_q[p] && (e_slot_q[p] == SLOT_W'(s));
      end
    end

    // 引擎占用标记和事件带来的状态并入
    for (int p = 0; p < NPERI; p++) begin
      if (e_busy_q[p]) begin
        eng_on[e_slot_q[p]] = 1'b1;
      end
      if (wb_busy_q[p]) begin
        wb_on[wb_slot_q[p]] = 1'b1;
      end
      if (e_end[p]) begin
        stat_in[e_slot_q[p]] = smax(stat_in[e_slot_q[p]], e_stat[p]);
      end
      if (wb_lastf[p] && wb_err[p]) begin
        stat_in[wb_slot_q[p]] = smax(stat_in[wb_slot_q[p]], 4'(ST_WBERR));
      end
    end

    // lane 事件带来的状态并入
    for (int l = 0; l < NLANE; l++) begin
      if (d_ue_fire[l]) begin
        stat_in[l_job_q[l]] = smax(stat_in[l_job_q[l]], 4'(ST_ECCERR));
      end
      if (ex_fire[l] && exec_err[l]) begin
        stat_in[l_job_q[l]] = smax(stat_in[l_job_q[l]], 4'(ST_EXECERR));
      end
      if (kill_fire[l] && !restart_ok[l]) begin
        stat_in[l_job_q[l]] = smax(stat_in[l_job_q[l]], 4'(ST_KILLED));
      end
    end

    for (int s = 0; s < NSLOT; s++) begin
      case (st_q[s])
        SS_FREE: begin
          if (adm_valid && (adm_slot == SLOT_W'(s))) begin
            st_n[s]      = (adm_kind == AK_NORMAL) ? 3'(SS_EXTRACT) : 3'(SS_DONE);
            pend_n[s]    = (adm_kind == AK_NORMAL) ? adm_cmd.pmask : '0;
            retried_n[s] = '0;
            nwl_n[s]     = '0;
            npre_n[s]    = '0;
            resume_n[s]  = 1'b0;
            abort_n[s]   = 1'b0;
            case (adm_kind)
              AK_BAD:  sb_base[s] = 4'(ST_BADCMD);
              AK_REJ:  sb_base[s] = 4'(ST_REJECT);
              default: sb_base[s] = 4'(ST_OK);
            endcase
          end
        end

        SS_EXTRACT: begin
          // 仲裁选中的周边不再待提取；重试的周边重新待提取；abort 取消尚未开始的提取
          for (int p = 0; p < NPERI; p++) begin
            if (ext_pick[p] && (e_pick_slot[p] == SLOT_W'(s))) begin
              pend_n[s][p] = 1'b0;
            end
            if (e_retry[p] && (e_slot_q[p] == SLOT_W'(s)) && e_busy_q[p]) begin
              pend_n[s][p]    = 1'b1;
              retried_n[s][p] = 1'b1;
            end
          end
          if (ab_ext_hit[s]) begin
            pend_n[s]  = '0;
            abort_n[s] = 1'b1;
          end
          // 待提取和提取中都清空的下一拍决定去向
          if ((s_pend[s] == '0) && !eng_on[s]) begin
            if (abort_eff[s]) begin
              stat_in[s] = smax(stat_in[s], 4'(ST_ABORT));
            end
            if (abort_eff[s] || (s_status[s] != 4'(ST_OK))) begin
              st_n[s] = 3'(SS_DONE);
            end else begin
              st_n[s] = 3'(SS_READY);
            end
          end
        end

        SS_READY: begin
          if (sch_pick && (sch_slot == SLOT_W'(s))) begin
            st_n[s] = 3'(SS_DISPATCH);
          end else if (ab_rdy_hit[s]) begin
            st_n[s]    = 3'(SS_DONE);
            stat_in[s] = smax(stat_in[s], 4'(ST_ABORT));
          end
        end

        SS_DISPATCH: begin
          for (int l = 0; l < NLANE; l++) begin
            if (l_job_q[l] == SLOT_W'(s)) begin
              if (d_hdr_fire[l]) begin
                nwl_n[s] = d_nw[l];
              end
              if (d_last_fire[l]) begin
                st_n[s] = 3'(SS_RUN);
              end
            end
          end
        end

        SS_RUN: begin
          // 重启：kill_ack 后 t+1 拍仍是 RUN，t+2 拍回 READY，resume 清零
          if (rs_pend_q[s]) begin
            st_n[s] = 3'(SS_READY);
          end
          if (pre_go && (pr_slot_q == SLOT_W'(s))) begin
            st_n[s] = 3'(SS_PREEMPT);
          end
          for (int l = 0; l < NLANE; l++) begin
            if (l_job_q[l] == SLOT_W'(s)) begin
              if (ex_fire[l]) begin
                st_n[s] = ex_to_wb[l] ? 3'(SS_WRITEBACK) : 3'(SS_DONE);
              end else if (kill_fire[l] && !restart_ok[l]) begin
                st_n[s] = 3'(SS_DONE);
              end else if (kill_fire[l]) begin
                resume_n[s] = 1'b0;
              end
            end
          end
        end

        SS_PREEMPT: begin
          if (sp_last && (pr_slot_q == SLOT_W'(s))) begin
            npre_n[s]   = s_npre[s] + 1'b1;
            resume_n[s] = 1'b1;
          end
          if (pf_v_q && (pf_slot_q == SLOT_W'(s))) begin
            st_n[s] = 3'(SS_READY);
          end
        end

        // 全部脏段写完的下一拍决定去向，写回不受 abort 影响
        SS_WRITEBACK: begin
          if ((s_dirty[s] == '0) && !wb_on[s]) begin
            st_n[s] = 3'(SS_DONE);
          end
        end

        SS_DONE: begin
          if (cpl_fire && (c_slot_q == SLOT_W'(s))) begin
            st_n[s] = 3'(SS_FREE);
          end
        end

        default: ;
      endcase
    end

    for (int s = 0; s < NSLOT; s++) begin
      status_n[s] = smax(sb_base[s], stat_in[s]);
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int s = 0; s < NSLOT; s++) begin
        st_q[s]       <= 3'(SS_FREE);
        s_tid[s]      <= '0;
        s_prio[s]     <= '0;
        s_pmask[s]    <= '0;
        s_lmask[s]    <= '0;
        s_bar[s]      <= 1'b0;
        s_seq[s]      <= '0;
        s_status[s]   <= '0;
        s_npre[s]     <= '0;
        s_resume[s]   <= 1'b0;
        s_abort[s]    <= 1'b0;
        s_killed[s]   <= 1'b0;
        s_restarted[s] <= 1'b0;
        s_pend[s]     <= '0;
        s_retried[s]  <= '0;
        s_nwl[s]      <= '0;
      end
      pf_v_q    <= 1'b0;
      pf_slot_q <= '0;
      rs_pend_q <= '0;
    end else begin
      for (int s = 0; s < NSLOT; s++) begin
        st_q[s]      <= st_n[s];
        s_status[s]  <= status_n[s];
        s_npre[s]    <= npre_n[s];
        s_resume[s]  <= resume_n[s];
        s_abort[s]   <= abort_n[s];
        s_pend[s]    <= pend_n[s];
        s_retried[s] <= retried_n[s];
        s_nwl[s]     <= nwl_n[s];
      end
      if (adm_valid) begin
        s_tid[adm_slot]    <= adm_cmd.tid;
        s_prio[adm_slot]   <= adm_cmd.prio;
        s_pmask[adm_slot]  <= adm_cmd.pmask;
        s_lmask[adm_slot]  <= adm_cmd.lmask;
        s_bar[adm_slot]    <= adm_cmd.bar;
        s_seq[adm_slot]    <= seq_cnt_q;
        s_killed[adm_slot] <= 1'b0;
        s_restarted[adm_slot] <= 1'b0;
      end
      for (int l = 0; l < NLANE; l++) begin
        if (kill_req[l]) begin
          s_killed[l_job_q[l]] <= 1'b1;
        end
      end
      // 抢占结束后 job 在 t+1 仍是 PREEMPT，t+2 才回 READY
      pf_v_q    <= sp_last;
      pf_slot_q <= pr_slot_q;
      rs_pend_q <= '0;
      for (int l = 0; l < NLANE; l++) begin
        if (kill_fire[l] && restart_ok[l]) begin
          rs_pend_q[l_job_q[l]] <= 1'b1;
          s_restarted[l_job_q[l]] <= 1'b1;
          s_killed[l_job_q[l]]    <= 1'b0;
        end
      end
    end
  end

  // ===========================================================================
  // 区段 8：提取引擎（每周边一个）
  // ===========================================================================
  // 候选条件：EXTRACT 且 p 待提取、tid 队头、没有更老的 barrier、
  // barrier job 自己前面没有更老的未完成 job、DEP[p] 覆盖的本 job 周边都已提取完成
  always_comb begin
    for (int s = 0; s < NSLOT; s++) begin
      for (int p = 0; p < NPERI; p++) begin
        dep_ok[s][p] = 1'b1;
        for (int q = 0; q < NPERI; q++) begin
          if (dep_q[p][q] && s_pmask[s][q] && (s_pend[s][q] || eng_busy_on[s][q])) begin
            dep_ok[s][p] = 1'b0;
          end
        end
      end
    end
    for (int p = 0; p < NPERI; p++) begin
      for (int s = 0; s < NSLOT; s++) begin
        e_cand[p][s] = (st_q[s] == SS_EXTRACT) && s_pend[s][p] && head[s] && !bar_blk[s] &&
                       !(s_bar[s] && older_any[s]) && dep_ok[s][p];
      end
    end
  end

  // 仲裁：候选中 seq 最小者
  always_comb begin
    logic found;
    logic [SLOT_W-1:0] best;
    for (int p = 0; p < NPERI; p++) begin
      found = 1'b0;
      best  = '0;
      for (int s = 0; s < NSLOT; s++) begin
        if (e_cand[p][s]) begin
          if (!found || (s_seq[s] < s_seq[best])) begin
            found = 1'b1;
            best  = SLOT_W'(s);
          end
        end
      end
      e_cand_v[p]    = found;
      e_pick_v[p]    = found && !e_busy_q[p] && pw_on[p];
      e_pick_slot[p] = best;
      ext_pick[p]    = found && !e_busy_q[p] && pw_on[p];
    end
  end

  // 引擎的组合部分
  always_comb begin
    logic inj_seen;
    inj_seen = 1'b0;
    for (int p = 0; p < NPERI; p++) begin
      e_ign[p]      = e_busy_q[p] && abort_eff[e_slot_q[p]];
      ext_req[p]    = e_busy_q[p] && !e_ph_q[p] && !e_cancel_q[p];
      rsp_ready[p]  = e_busy_q[p] &&  e_ph_q[p] && !e_cancel_q[p];
      ext_cancel[p] = e_cancel_q[p];
      ext_tid[p]    = ext_req[p] ? s_tid[e_slot_q[p]] : '0;
      e_hs[p]       = ext_req[p] && ext_ack[p];
      e_rfire[p]    = rsp_ready[p] && rsp_valid[p];
      e_prog[p]     = e_pick_v[p] || e_hs[p] || e_rfire[p];
      e_lastf[p]    = e_rfire[p] && rsp_last[p];

      // 字存储：abort 忽略的字不存；超出 MAXW 的字丢弃并记溢出
      e_wst[p]  = e_rfire[p] && !e_ign[p] && (e_wcnt_q[p] < CNT_W'(MAXW));
      e_wovf[p] = e_rfire[p] && !e_ign[p] && (e_wcnt_q[p] >= CNT_W'(MAXW));

      // 注入：同拍多个周边存字时序号小的获得
      e_inj[p] = inj_q && e_wst[p] && !inj_seen;
      if (e_wst[p]) begin
        inj_seen = 1'b1;
      end

      // last 拍判定本包
      e_errf[p]  = e_perr_q[p] || (e_rfire[p] && !e_ign[p] && rsp_err[p]);
      e_ovff[p]  = e_povf_q[p] || e_wovf[p];
      e_retry[p] = e_lastf[p] && !e_ign[p] && e_errf[p] && ctrl_q[C_RETRY_EN] &&
                   !s_retried[e_slot_q[p]][p];

      // 超时：到点且本拍无进展则下一拍 cancel；等待拍数 >= TMO 即触发
      e_to[p] = e_busy_q[p] && !e_cancel_q[p] && !e_prog[p] && (tmo_q != 12'd0) &&
                (({1'b0, e_idle_q[p]} + {{IDLE_W{1'b0}}, 1'b1}) >= {2'b00, tmo_q});

      e_end[p]  = e_lastf[p] || e_cancel_q[p];
      e_stat[p] = 4'(ST_OK);
      if (!e_ign[p]) begin
        if (e_cancel_q[p]) begin
          e_stat[p] = 4'(ST_TIMEOUT);
        end else if (e_lastf[p] && !e_retry[p]) begin
          if (e_errf[p]) begin
            e_stat[p] = 4'(ST_EXTERR);
          end
          if (e_ovff[p]) begin
            e_stat[p] = 4'(ST_OVF);
          end
        end
      end
    end
    inj_consume = inj_seen;
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int p = 0; p < NPERI; p++) begin
        e_busy_q[p]   <= 1'b0;
        e_ph_q[p]     <= 1'b0;
        e_cancel_q[p] <= 1'b0;
        e_slot_q[p]   <= '0;
        e_idle_q[p]   <= '0;
        e_wcnt_q[p]   <= '0;
        e_perr_q[p]   <= 1'b0;
        e_povf_q[p]   <= 1'b0;
      end
    end else begin
      for (int p = 0; p < NPERI; p++) begin
        e_cancel_q[p] <= 1'b0;
        if (e_pick_v[p]) begin
          e_busy_q[p] <= 1'b1;
          e_ph_q[p]   <= 1'b0;
          e_slot_q[p] <= e_pick_slot[p];
          e_idle_q[p] <= '0;
          e_wcnt_q[p] <= '0;
          e_perr_q[p] <= 1'b0;
          e_povf_q[p] <= 1'b0;
        end else if (e_busy_q[p]) begin
          if (e_prog[p]) begin
            e_idle_q[p] <= '0;
          end else if (e_idle_q[p] != {IDLE_W{1'b1}}) begin
            e_idle_q[p] <= e_idle_q[p] + 1'b1;
          end
          if (e_hs[p]) begin
            e_ph_q[p] <= 1'b1;
          end
          if (e_wst[p]) begin
            e_wcnt_q[p] <= e_wcnt_q[p] + 1'b1;
          end
          if (e_rfire[p] && !e_ign[p] && rsp_err[p]) begin
            e_perr_q[p] <= 1'b1;
          end
          if (e_wovf[p]) begin
            e_povf_q[p] <= 1'b1;
          end
          if (e_to[p]) begin
            e_cancel_q[p] <= 1'b1;
          end
          if (e_end[p]) begin
            e_busy_q[p] <= 1'b0;
          end
        end
      end
    end
  end

  assign prb_ext_pick = ext_pick;
  always_comb begin
    for (int p = 0; p < NPERI; p++) begin
      prb_ext_slot[p] = e_pick_v[p] ? e_pick_slot[p] : '0;
    end
  end

  // ===========================================================================
  // 区段 9：存储（上下文 SECDED、现场）
  // ===========================================================================
  // 上下文字：数据按注入翻转，校验位始终由原始数据生成
  always_ff @(posedge clk) begin
    logic [DW-1:0] flip;
    flip = inj_dbl_q ? ((32'h1 << 3) | (32'h1 << 17)) : (32'h1 << 3);
    for (int p = 0; p < NPERI; p++) begin
      if (e_wst[p]) begin
        ctx_mem[e_slot_q[p]][p][e_wcnt_q[p]] <= e_inj[p] ? (rsp_data[p] ^ flip) : rsp_data[p];
        ctx_ecc[e_slot_q[p]][p][e_wcnt_q[p]] <= ecc_enc(rsp_data[p]);
      end
    end
    if (sp_fire && (pr_sidx_q < SP_W'(SPILLW))) begin
      sp_mem[pr_slot_q][pr_sidx_q[SP_W-1:0]] <= spill_data[pr_lane_q];
    end
  end

  // 段字数随存字即时更新；重试和超时丢弃整包字
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int s = 0; s < NSLOT; s++) begin
        for (int p = 0; p < NPERI; p++) begin
          ctx_cnt[s][p] <= '0;
        end
        sp_cnt[s] <= '0;
      end
    end else begin
      if (adm_valid) begin
        for (int p = 0; p < NPERI; p++) begin
          ctx_cnt[adm_slot][p] <= '0;
        end
        sp_cnt[adm_slot] <= '0;
      end
      for (int p = 0; p < NPERI; p++) begin
        if (e_wst[p]) begin
          ctx_cnt[e_slot_q[p]][p] <= e_wcnt_q[p] + 1'b1;
        end
        if (e_retry[p] || e_cancel_q[p]) begin
          ctx_cnt[e_slot_q[p]][p] <= '0;
        end
      end
      for (int l = 0; l < NLANE; l++) begin
        // 重启清除现场
        if (kill_fire[l] && restart_ok[l]) begin
          sp_cnt[l_job_q[l]] <= '0;
        end
      end
      if (sp_last) begin
        // 新现场整体替换旧现场
        sp_cnt[pr_slot_q] <= (pr_sidx_q < SP_W'(SPILLW)) ? pr_sidx_q + SP_W'(1) : SP_W'(SPILLW);
      end
    end
  end

  // ===========================================================================
  // 区段 10：lane 占用、执行反馈与运行看门狗
  // ===========================================================================
  always_comb begin
    for (int l = 0; l < NLANE; l++) begin
      ex_run[l]    = l_busy_q[l] && (st_q[l_job_q[l]] == SS_RUN);
      ex_fire[l]   = exec_done[l] && ex_run[l];
      // exec_err 或没有脏段直接 DONE，否则进入写回
      ex_to_wb[l]  = ex_fire[l] && !exec_err[l] && dirty_any[l_job_q[l]];
      l_free[l]    = !l_busy_q[l] && !pre_req[l];
      res_ready[l] = ex_run[l];
      // 看门狗：RUN 满 RUN_TMO 拍仍未结束，且没有抢占请求和本拍 exec_done
      kill_req[l]  = ex_run[l] && !s_killed[l_job_q[l]] && (run_tmo_q != 12'd0) &&
                     (s_rage[l_job_q[l]] >= AGE_W'(run_tmo_q)) && !pre_req[l] && !exec_done[l];
      restart_ok[l] = ctrl_q[C_RESTART_EN] && !s_restarted[l_job_q[l]];
      kill_fire[l] = kill_ack[l] && ex_run[l] && s_killed[l_job_q[l]] && !exec_done[l];
    end
    ev_exec_unexp = |(exec_done & ~ex_run);
    l_avail       = l_free & lane_en_q;
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int l = 0; l < NLANE; l++) begin
        l_busy_q[l] <= 1'b0;
        l_job_q[l]  <= '0;
      end
    end else begin
      for (int l = 0; l < NLANE; l++) begin
        // 现场收齐的拍 t，lane 从 t+1 起空闲
        if (ex_fire[l] || kill_fire[l] || (sp_last && (pr_lane_q == LANE_W'(l)))) begin
          l_busy_q[l] <= 1'b0;
        end
      end
      if (sch_pick) begin
        l_busy_q[sch_lane] <= 1'b1;
        l_job_q[sch_lane]  <= sch_slot;
      end
    end
  end

  // ===========================================================================
  // 区段 11：结果回传缓冲
  // ===========================================================================
  always_comb begin
    for (int l = 0; l < NLANE; l++) begin
      res_fire[l] = res_valid[l] && res_ready[l];
      res_st[l]   = res_fire[l] && s_pmask[l_job_q[l]][res_peri[l]] &&
                    (res_cnt[l_job_q[l]][res_peri[l]] < CNT_W'(MAXW));
      res_bad[l]  = res_fire[l] && !res_st[l];
    end
  end

  always_ff @(posedge clk) begin
    for (int l = 0; l < NLANE; l++) begin
      if (res_st[l]) begin
        res_mem[l_job_q[l]][res_peri[l]][res_cnt[l_job_q[l]][res_peri[l]]] <= res_data[l];
      end
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int s = 0; s < NSLOT; s++) begin
        s_dirty[s] <= '0;
        for (int p = 0; p < NPERI; p++) begin
          res_cnt[s][p] <= '0;
        end
      end
    end else begin
      for (int l = 0; l < NLANE; l++) begin
        if (res_st[l]) begin
          res_cnt[l_job_q[l]][res_peri[l]] <= res_cnt[l_job_q[l]][res_peri[l]] + 1'b1;
          s_dirty[l_job_q[l]][res_peri[l]] <= 1'b1;
        end
      end
      // 写回引擎选中后该段不再脏
      for (int p = 0; p < NPERI; p++) begin
        if (wb_pick_v[p]) begin
          s_dirty[wb_pick_slot[p]][p] <= 1'b0;
        end
      end
      // 抢占握手（nack=0）、kill_req 拍和新接纳清除全部结果与脏标记
      if (adm_valid) begin
        s_dirty[adm_slot] <= '0;
        for (int p = 0; p < NPERI; p++) begin
          res_cnt[adm_slot][p] <= '0;
        end
      end
      if (pre_go) begin
        s_dirty[pr_slot_q] <= '0;
        for (int p = 0; p < NPERI; p++) begin
          res_cnt[pr_slot_q][p] <= '0;
        end
      end
      for (int l = 0; l < NLANE; l++) begin
        if (kill_req[l]) begin
          s_dirty[l_job_q[l]] <= '0;
          for (int p = 0; p < NPERI; p++) begin
            res_cnt[l_job_q[l]][p] <= '0;
          end
        end
      end
    end
  end

  // ===========================================================================
  // 区段 12：写回引擎（每周边一个）
  // ===========================================================================
  always_comb begin
    logic found;
    logic [SLOT_W-1:0] best;
    for (int p = 0; p < NPERI; p++) begin
      found = 1'b0;
      best  = '0;
      for (int s = 0; s < NSLOT; s++) begin
        if ((st_q[s] == SS_WRITEBACK) && s_dirty[s][p]) begin
          if (!found || (s_seq[s] < s_seq[best])) begin
            found = 1'b1;
            best  = SLOT_W'(s);
          end
        end
      end
      wb_cand_v[p]    = found;
      wb_pick_v[p]    = found && !wb_busy_q[p] && pw_on[p];
      wb_pick_slot[p] = best;
    end
  end

  always_comb begin
    for (int p = 0; p < NPERI; p++) begin
      wb_valid[p] = wb_busy_q[p];
      wb_tid[p]   = wb_busy_q[p] ? s_tid[wb_slot_q[p]] : '0;
      wb_data[p]  = wb_busy_q[p] ? res_mem[wb_slot_q[p]][p][wb_idx_q[p]] : '0;
      wb_last[p]  = wb_busy_q[p] && (wb_idx_q[p] == res_cnt[wb_slot_q[p]][p] - 1'b1);
      wb_fire[p]  = wb_busy_q[p] && wb_ready[p];
      wb_lastf[p] = wb_fire[p] && wb_last[p];
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int p = 0; p < NPERI; p++) begin
        wb_busy_q[p] <= 1'b0;
        wb_slot_q[p] <= '0;
        wb_idx_q[p]  <= '0;
      end
    end else begin
      for (int p = 0; p < NPERI; p++) begin
        if (wb_pick_v[p]) begin
          wb_busy_q[p] <= 1'b1;
          wb_slot_q[p] <= wb_pick_slot[p];
          wb_idx_q[p]  <= '0;
        end else if (wb_fire[p]) begin
          if (wb_last[p]) begin
            wb_busy_q[p] <= 1'b0;
          end else begin
            wb_idx_q[p] <= wb_idx_q[p] + 1'b1;
          end
        end
      end
    end
  end

  always_comb begin
    for (int p = 0; p < NPERI; p++) begin
      prb_wb_slot[p] = wb_pick_v[p] ? wb_pick_slot[p] : '0;
      prb_wb_pick[p] = wb_pick_v[p];
    end
  end

  // ===========================================================================
  // 区段 13：周边电源状态机（ON、SLEEP、OFF、WAKE）
  // ===========================================================================
  // 需求：提取或写回引擎非空闲，或存在提取/写回候选
  always_comb begin
    for (int p = 0; p < NPERI; p++) begin
      pw_on[p]     = (pw_st_q[p] == PW_ON);
      pw_demand[p] = e_busy_q[p] || wb_busy_q[p] || e_cand_v[p] || wb_cand_v[p];
      pwr_req[p]   = (pw_st_q[p] == PW_ON) || (pw_st_q[p] == PW_WAKE);
    end
  end

  always_comb begin
    for (int p = 0; p < NPERI; p++) begin
      pw_st_n[p]     = pw_st_q[p];
      pw_sleep_ev[p] = 1'b0;
      case (pw_st_q[p])
        PW_ON: begin
          // 空闲计数在本拍达到 PD_IDLE，下一拍起 pwr_req=0
          if (!pw_demand[p] && (pd_idle_q != 12'd0) &&
              (({1'b0, pw_idle_q[p]} + {{IDLE_W{1'b0}}, 1'b1}) >= {2'b00, pd_idle_q})) begin
            pw_st_n[p] = PW_SLEEP;
          end
        end
        PW_SLEEP: begin
          if (!pwr_ack[p]) begin
            pw_st_n[p]     = PW_OFF;
            pw_sleep_ev[p] = 1'b1;
          end
        end
        PW_OFF: begin
          if (pw_demand[p]) begin
            pw_st_n[p] = PW_WAKE;
          end
        end
        PW_WAKE: begin
          if (pwr_ack[p]) begin
            pw_st_n[p] = PW_ON;
          end
        end
        default: pw_st_n[p] = PW_ON;
      endcase
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int p = 0; p < NPERI; p++) begin
        pw_st_q[p]   <= PW_ON;
        pw_idle_q[p] <= '0;
      end
    end else begin
      for (int p = 0; p < NPERI; p++) begin
        pw_st_q[p] <= pw_st_n[p];
        if (pw_st_q[p] == PW_ON) begin
          if (pw_demand[p]) begin
            pw_idle_q[p] <= '0;
          end else if (pw_idle_q[p] != {IDLE_W{1'b1}}) begin
            pw_idle_q[p] <= pw_idle_q[p] + 1'b1;
          end
        end else if ((pw_st_q[p] == PW_WAKE) && pwr_ack[p]) begin
          pw_idle_q[p] <= '0;
        end
      end
    end
  end

  // ===========================================================================
  // 区段 13b：限速（令牌桶）
  // ===========================================================================
  assign rate_on     = (rate_burst_q != 4'd0);
  assign rate_refill = (rate_period_q != 12'd0) && (rate_pcnt_q == rate_period_q - 12'd1);

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      rate_pcnt_q <= '0;
      tokens_q    <= '0;
    end else begin
      // 周期计数器自复位起运行；写 RATE_PERIOD 清零，写 RATE_BURST 令 tokens 等于新值
      if (csr_wr && (csr_addr == A_RATE_PERIOD)) begin
        rate_pcnt_q <= '0;
      end else if (rate_period_q != 12'd0) begin
        rate_pcnt_q <= rate_refill ? 12'd0 : rate_pcnt_q + 12'd1;
      end

      if (csr_wr && (csr_addr == A_RATE_BURST)) begin
        tokens_q <= csr_wdata[3:0];
      end else begin
        case ({rate_refill, sch_pick && rate_on})
          2'b10: begin
            if (tokens_q < rate_burst_q) begin
              tokens_q <= tokens_q + 4'd1;
            end
          end
          2'b01:   tokens_q <= tokens_q - 4'd1;
          default: tokens_q <= tokens_q;
        endcase
      end
    end
  end

  // ===========================================================================
  // 区段 14：调度
  // ===========================================================================
  assign sch_en = (qs_q == Q_RUN) && !ctrl_pause;

  always_comb begin
    logic [SLOT_W-1:0] best;
    logic [NLANE-1:0]  avail;
    sch_found = 1'b0;
    best      = '0;
    for (int s = 0; s < NSLOT; s++) begin
      if ((st_q[s] == SS_READY) && head[s] && ((s_lmask[s] & l_avail) != '0)) begin
        if (!sch_found || (eprio[s] > eprio[best]) ||
            ((eprio[s] == eprio[best]) && (s_seq[s] < s_seq[best]))) begin
          sch_found = 1'b1;
          best      = SLOT_W'(s);
        end
      end
    end
    // 限速开启时没有 token 则不算调度选择
    sch_pick = sch_en && sch_found && (!rate_on || (tokens_q != 4'd0));
    sch_slot = best;
    avail    = s_lmask[best] & l_avail;
    sch_lane = '0;
    for (int l = NLANE - 1; l >= 0; l--) begin
      if (avail[l]) begin
        sch_lane = LANE_W'(l);
      end
    end
  end

  assign prb_sch_pick = sch_pick;
  assign prb_sch_slot = sch_pick ? sch_slot : '0;
  assign prb_sch_lane = sch_pick ? sch_lane : '0;

  // ===========================================================================
  // 区段 15：派发 lane（header、数据、ECC 译码、CRC 尾拍）
  // ===========================================================================
  always_comb begin
    logic [NW_W-1:0]   base;
    logic [NW_W-1:0]   tot;
    logic [NW_W-1:0]   rel;
    logic              found;
    logic [PE_W-1:0]   rp;
    logic [CNT_W-1:0]  rw;
    logic [DW-1:0]     wd;
    logic [6:0]        wc;
    logic [6:0]        chk;
    logic [SLOT_W-1:0] ds;
    logic              fire;
    for (int l = 0; l < NLANE; l++) begin
      ds  = d_slot_q[l];
      tot = NW_W'(sp_cnt[ds]);
      for (int p = 0; p < NPERI; p++) begin
        tot = tot + NW_W'(ctx_cnt[ds][p]);
      end
      // 数据字序号映射到 (周边, 段内序号)，超出各段则落在现场
      base  = '0;
      found = 1'b0;
      rp    = '0;
      rw    = '0;
      for (int p = 0; p < NPERI; p++) begin
        if (!found && (d_idx_q[l] < base + NW_W'(ctx_cnt[ds][p]))) begin
          found = 1'b1;
          rp    = PE_W'(p);
          rw    = CNT_W'(d_idx_q[l] - base);
        end
        base = base + NW_W'(ctx_cnt[ds][p]);
      end
      rel = d_idx_q[l] - base;
      wd  = '0;
      wc  = '0;
      if (found) begin
        wd = ctx_mem[ds][rp][rw];
        wc = ctx_ecc[ds][rp][rw];
      end else begin
        wd = sp_mem[ds][rel[SP_W-1:0]];
      end

      // SECDED 译码：总奇偶为 1 是单比特错（纠正），为 0 且校验子非 0 是双比特错（数据不变）
      chk         = ecc_chk(wd, wc);
      d_in_sp[l]  = !found;
      d_ce[l]     = found && chk[6];
      d_ue[l]     = found && !chk[6] && (chk[5:0] != 6'd0);
      d_dfix[l]   = d_ce[l] ? ecc_fix(wd, chk[5:0]) : wd;
      d_dlast[l]  = (d_idx_q[l] == tot - NW_W'(1));
      d_nw[l]     = tot;

      fire = d_act_q[l] && disp_ready[l];
      disp_valid[l] = d_act_q[l];
      disp_hdr[l]   = d_act_q[l] && d_hdr_q[l];
      disp_crc[l]   = d_act_q[l] && d_tail_q[l];
      disp_last[l]  = d_act_q[l] && !d_hdr_q[l] &&
                      (d_tail_q[l] || (!d_crcen_q[l] && d_dlast[l]));
      if (!d_act_q[l]) begin
        disp_data[l] = '0;
      end else if (d_hdr_q[l]) begin
        disp_data[l] = mk_hdr(s_tid[ds], s_prio[ds], s_resume[ds], d_crcen_q[l], tot);
      end else if (d_tail_q[l]) begin
        disp_data[l] = DW'(d_crcv_q[l]);
      end else begin
        disp_data[l] = d_dfix[l];
      end

      d_hdr_fire[l]  = fire && d_hdr_q[l];
      d_data_fire[l] = fire && !d_hdr_q[l] && !d_tail_q[l];
      d_last_fire[l] = fire && !d_hdr_q[l] && (d_tail_q[l] || (!d_crcen_q[l] && d_dlast[l]));
      d_ce_fire[l]   = d_data_fire[l] && d_ce[l];
      d_ue_fire[l]   = d_data_fire[l] && d_ue[l];
    end
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int l = 0; l < NLANE; l++) begin
        d_act_q[l]   <= 1'b0;
        d_hdr_q[l]   <= 1'b0;
        d_tail_q[l]  <= 1'b0;
        d_crcen_q[l] <= 1'b0;
        d_crcv_q[l]  <= 16'hFFFF;
        d_slot_q[l]  <= '0;
        d_idx_q[l]   <= '0;
      end
    end else begin
      for (int l = 0; l < NLANE; l++) begin
        if (sch_pick && (sch_lane == LANE_W'(l))) begin
          d_act_q[l]   <= 1'b1;
          d_hdr_q[l]   <= 1'b1;
          d_tail_q[l]  <= 1'b0;
          d_crcen_q[l] <= ctrl_q[C_CRC_EN];
          d_crcv_q[l]  <= 16'hFFFF;
          d_slot_q[l]  <= sch_slot;
          d_idx_q[l]   <= '0;
        end else if (d_act_q[l] && disp_ready[l]) begin
          if (d_hdr_q[l]) begin
            d_hdr_q[l] <= 1'b0;
            d_idx_q[l] <= '0;
          end else if (d_tail_q[l]) begin
            d_act_q[l] <= 1'b0;
          end else begin
            d_crcv_q[l] <= crc16_word(d_crcv_q[l], d_dfix[l]);
            if (d_dlast[l]) begin
              if (d_crcen_q[l]) begin
                d_tail_q[l] <= 1'b1;
              end else begin
                d_act_q[l] <= 1'b0;
              end
            end else begin
              d_idx_q[l] <= d_idx_q[l] + 1'b1;
            end
          end
        end
      end
    end
  end

  // ===========================================================================
  // 区段 16：抢占
  // ===========================================================================
  assign pr_inprog = pr_req_q || pr_spw_q;

  always_comb begin
    logic                jfound;
    logic [SLOT_W-1:0]   jbest;
    logic                vfound;
    logic [LANE_W-1:0]   vbest;
    logic [SLOT_W-1:0]   vs;
    logic [SLOT_W-1:0]   cur;
    jfound = 1'b0;
    jbest  = '0;
    // J：READY 且队头，lmask 中没有空闲 lane 的 job 中 eprio 最高、seq 最小者
    for (int s = 0; s < NSLOT; s++) begin
      if ((st_q[s] == SS_READY) && head[s] && ((s_lmask[s] & l_avail) == '0)) begin
        if (!jfound || (eprio[s] > eprio[jbest]) ||
            ((eprio[s] == eprio[jbest]) && (s_seq[s] < s_seq[jbest]))) begin
          jfound = 1'b1;
          jbest  = SLOT_W'(s);
        end
      end
    end
    // V：J 的 lmask 内处于 RUN、原始 prio 低于 J 的 eprio、未达抢占上限、
    // 未被发 kill 且本拍没有 exec_done 的 lane；prio 最低优先，相同取 seq 最大
    vfound = 1'b0;
    vbest  = '0;
    vs     = '0;
    for (int l = 0; l < NLANE; l++) begin
      cur = l_job_q[l];
      if (s_lmask[jbest][l] && lane_en_q[l] && l_busy_q[l] && (st_q[cur] == SS_RUN) &&
          ({1'b0, s_prio[cur]} < {1'b0, eprio[jbest]}) && (s_npre[cur] < NPRE_W'(MAXPRE)) &&
          !exec_done[l] && !s_killed[cur] && !kill_req[l]) begin
        if (!vfound || (s_prio[cur] < s_prio[vs]) ||
            ((s_prio[cur] == s_prio[vs]) && (s_seq[cur] > s_seq[vs]))) begin
          vfound = 1'b1;
          vbest  = LANE_W'(l);
          vs     = cur;
        end
      end
    end
    pre_pick  = ctrl_q[C_PREEMPT_EN] && (qs_q == Q_RUN) && !ctrl_pause && !pr_inprog &&
                !sch_pick && jfound && vfound;
    pre_lane  = vbest;
    pre_vslot = vs;
  end

  assign prb_pre_pick = pre_pick;
  assign prb_pre_lane = pre_pick ? pre_lane : '0;

  always_comb begin
    for (int l = 0; l < NLANE; l++) begin
      pre_req[l] = pr_req_q && (pr_lane_q == LANE_W'(l));
    end
    pr_ack       = pr_req_q && pre_ack[pr_lane_q];
    // 协议上 exec_done 先于 nack，这里同拍有 exec_done 也按作废处理，避免空等现场
    pr_nack_eff  = pre_nack[pr_lane_q] || ex_fire[pr_lane_q];
    pre_go       = pr_ack && !pr_nack_eff;
    sp_fire      = pr_spw_q && spill_valid[pr_lane_q];
    sp_last      = sp_fire && spill_last[pr_lane_q];
    ev_spill_ovf = sp_fire && (pr_sidx_q >= SP_W'(SPILLW));
  end

  assign spill_ready = '1;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      pr_req_q  <= 1'b0;
      pr_lane_q <= '0;
      pr_slot_q <= '0;
      pr_spw_q  <= 1'b0;
      pr_sidx_q <= '0;
    end else begin
      if (pre_pick) begin
        pr_req_q  <= 1'b1;
        pr_lane_q <= pre_lane;
        pr_slot_q <= pre_vslot;
      end
      if (pr_ack) begin
        pr_req_q <= 1'b0;
        if (!pr_nack_eff) begin
          pr_spw_q  <= 1'b1;
          pr_sidx_q <= '0;
        end
      end
      if (sp_fire) begin
        if (pr_sidx_q < SP_W'(SPILLW)) begin
          pr_sidx_q <= pr_sidx_q + 1'b1;
        end
        if (spill_last[pr_lane_q]) begin
          pr_spw_q <= 1'b0;
        end
      end
    end
  end

  // ===========================================================================
  // 区段 17：完成与错误日志
  // ===========================================================================
  always_comb begin
    logic found;
    logic [SLOT_W-1:0] best;
    found = 1'b0;
    best  = '0;
    for (int s = 0; s < NSLOT; s++) begin
      if ((st_q[s] == SS_DONE) && head[s]) begin
        if (!found || (s_seq[s] < s_seq[best])) begin
          found = 1'b1;
          best  = SLOT_W'(s);
        end
      end
    end
    c_pick_v    = found && !c_busy_q;
    c_pick_slot = best;
  end

  assign prb_cpl_pick = c_pick_v;
  assign prb_cpl_slot = c_pick_v ? c_pick_slot : '0;

  assign cpl_valid  = c_busy_q;
  assign cpl_fire   = c_busy_q && cpl_ready;
  assign cpl_tid    = c_busy_q ? s_tid[c_slot_q] : '0;
  assign cpl_status = c_busy_q ? status_e'(s_status[c_slot_q]) : ST_OK;
  assign cpl_nwords = c_busy_q ? s_nwl[c_slot_q] : '0;
  assign cpl_npre   = c_busy_q ? s_npre[c_slot_q] : '0;

  assign ev_cpl_err = (s_status[c_slot_q] != 4'(ST_OK));

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      c_busy_q <= 1'b0;
      c_slot_q <= '0;
    end else begin
      if (c_pick_v) begin
        c_busy_q <= 1'b1;
        c_slot_q <= c_pick_slot;
      end else if (cpl_fire) begin
        c_busy_q <= 1'b0;
      end
    end
  end

  // 错误日志：status >= EXTERR 的 job 完成握手时入队；满且本拍没有出队则丢弃
  assign el_pop  = csr_rd && (csr_addr == A_ELOG_POP) && (el_cnt_q != 3'd0);
  assign el_push = cpl_fire && (s_status[c_slot_q] >= 4'(ST_EXTERR));
  assign el_drop = el_push && (el_cnt_q == 3'(ELD)) && !el_pop;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      for (int i = 0; i < ELD; i++) begin
        el_mem[i] <= '0;
      end
      el_wr_q  <= '0;
      el_rd_q  <= '0;
      el_cnt_q <= '0;
    end else begin
      if (el_push && !el_drop) begin
        el_mem[el_wr_q] <= {s_status[c_slot_q], s_tid[c_slot_q]};
        el_wr_q         <= el_wr_q + 1'b1;
      end
      if (el_pop) begin
        el_rd_q <= el_rd_q + 1'b1;
      end
      case ({el_push && !el_drop, el_pop})
        2'b10:   el_cnt_q <= el_cnt_q + 1'b1;
        2'b01:   el_cnt_q <= el_cnt_q - 1'b1;
        default: el_cnt_q <= el_cnt_q;
      endcase
    end
  end

  // ===========================================================================
  // 区段 18：静默
  // ===========================================================================
  always_comb begin
    lane_any_busy = 1'b0;
    for (int l = 0; l < NLANE; l++) begin
      if (l_busy_q[l]) begin
        lane_any_busy = 1'b1;
      end
    end
  end

  // QUIESCE=0 优先于 DRAIN->HALT；any_active 已包含 WRITEBACK
  always_comb begin
    qs_n        = qs_q;
    ev_quiesced = 1'b0;
    case (qs_q)
      Q_RUN: begin
        if (ctrl_q[C_QUIESCE]) begin
          qs_n = Q_DRAIN;
        end
      end
      Q_DRAIN: begin
        if (!ctrl_q[C_QUIESCE]) begin
          qs_n = Q_RUN;
        end else if (!any_active && !any_done_head && !c_busy_q && !pr_inprog && !lane_any_busy) begin
          qs_n        = Q_HALT;
          ev_quiesced = 1'b1;
        end
      end
      Q_HALT: begin
        if (!ctrl_q[C_QUIESCE]) begin
          qs_n = Q_RUN;
        end
      end
      default: qs_n = Q_RUN;
    endcase
  end

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      qs_q <= Q_RUN;
    end else begin
      qs_q <= qs_n;
    end
  end

  // ===========================================================================
  // 区段 19：跟踪
  // ===========================================================================
  assign trc_push    = sch_pick && ctrl_q[C_TRC_EN];
  assign trc_valid   = (t_cnt_q != 2'd0);
  assign trc_pop     = trc_valid && trc_ready;
  assign trc_drop_ev = trc_push && (t_cnt_q == 2'd2) && !trc_pop;
  assign trc_enq     = trc_push && !trc_drop_ev;
  assign ev_trc_drop = trc_drop_ev;

  assign trc_tid    = trc_valid ? t_mem[t_rd_q][TID_W-1:0] : '0;
  assign trc_lane   = trc_valid ? t_mem[t_rd_q][TID_W+LANE_W-1:TID_W] : '0;
  assign trc_resume = trc_valid ? t_mem[t_rd_q][TID_W+LANE_W] : 1'b0;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      t_mem[0] <= '0;
      t_mem[1] <= '0;
      t_wr_q   <= 1'b0;
      t_rd_q   <= 1'b0;
      t_cnt_q  <= 2'd0;
    end else begin
      if (trc_enq) begin
        t_mem[t_wr_q] <= {s_resume[sch_slot], sch_lane, s_tid[sch_slot]};
        t_wr_q        <= ~t_wr_q;
      end
      if (trc_pop) begin
        t_rd_q <= ~t_rd_q;
      end
      case ({trc_enq, trc_pop})
        2'b10:   t_cnt_q <= t_cnt_q + 2'd1;
        2'b01:   t_cnt_q <= t_cnt_q - 2'd1;
        default: t_cnt_q <= t_cnt_q;
      endcase
    end
  end

endmodule
