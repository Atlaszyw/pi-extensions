// ctxsw_hub reference model 核心（规格 v3）。
// 约束：不依赖 UVM，不耗时，不访问 interface。输入事件，输出期望与规则违例。
// 模型的状态是 SPEC.md 的 job 生命周期、队列和账本，不是 RTL 的状态机。
//
// 一拍的处理（拍号 t）：
//   EV_TICK      应用到期的状态迁移，得到“第 t 拍开始时的状态”；算出本拍全部期望输出和
//                必须发生的决策（x），与本拍电平比较。
//   §13 各事件   按枚举顺序 step。
//   EV_TICK_END  落地必须排在 CSR 写之后的硬件更新，推进静默、超时、限速。
package ctxsw_hub_rm_pkg;
  import ctxsw_hub_pkg::*;

  // 枚举顺序就是 SPEC §13（含 §15“同拍顺序”）的生效顺序，aligner 按它排序。
  typedef enum int {
    EV_RESET = 0,
    EV_TICK,
    EV_CSR_RD,                                                    // §13-1
    EV_SCH_PICK, EV_EXT_PICK, EV_WB_PICK, EV_PRE_PICK, EV_CPL_PICK, EV_KILL, // §13-2
    EV_ABORT,                                                     // §13-3
    EV_CSR_WR,                                                    // §13-4
    EV_ADM, EV_ENQ,                                               // §13-5：出队先于入队
    EV_RSP, EV_CANCEL, EV_EXT_ACK, EV_DISP_BEAT, EV_EXEC_DONE,    // §13-6
    EV_PRE_ACK, EV_SPILL, EV_CPL_HS, EV_RES, EV_WB_HS, EV_KILL_ACK,
    EV_TRC_HS, EV_CSR_RSP,                                        // 只用于比较和 FIFO 出队
    EV_TICK_END
  } ev_e;

  // 一拍内全部引脚的电平快照。按值传递，模型不持有 monitor 的对象。
  typedef struct {
    logic rst_n;
    logic hcmd_valid, hcmd_ready; logic [TID_W-1:0] hcmd_tid; logic [1:0] hcmd_prio;
    logic [NPERI-1:0] hcmd_pmask; logic [NLANE-1:0] hcmd_lmask; logic hcmd_bar;
    logic abort_valid; logic [TID_W-1:0] abort_tid; logic ctrl_pause;
    logic csr_valid, csr_ready, csr_write; logic [CAW-1:0] csr_addr; logic [DW-1:0] csr_wdata;
    logic csr_rvalid; logic [DW-1:0] csr_rdata; logic irq;
    logic [NPERI-1:0] ext_req, ext_ack, ext_cancel, rsp_valid, rsp_ready, rsp_last, rsp_err;
    logic [TID_W-1:0] ext_tid[NPERI]; logic [DW-1:0] rsp_data[NPERI];
    logic [NLANE-1:0] disp_valid, disp_ready, disp_hdr, disp_last, disp_crc;
    logic [DW-1:0] disp_data[NLANE];
    logic [NLANE-1:0] exec_done, exec_err;
    logic [NLANE-1:0] res_valid, res_ready, res_last;
    logic [1:0] res_peri[NLANE]; logic [DW-1:0] res_data[NLANE];
    logic [NPERI-1:0] wb_valid, wb_ready, wb_last, wb_err, pwr_req, pwr_ack;
    logic [TID_W-1:0] wb_tid[NPERI]; logic [DW-1:0] wb_data[NPERI];
    logic [NLANE-1:0] kill_req, kill_ack;
    logic [NLANE-1:0] pre_req, pre_ack, pre_nack, spill_valid, spill_ready, spill_last;
    logic [DW-1:0] spill_data[NLANE];
    logic cpl_valid, cpl_ready; logic [TID_W-1:0] cpl_tid; logic [3:0] cpl_status;
    logic [NW_W-1:0] cpl_nwords; logic [NPRE_W-1:0] cpl_npre;
    logic trc_valid, trc_ready; logic [TID_W-1:0] trc_tid; logic [LANE_W-1:0] trc_lane;
    logic trc_resume;
    logic prb_cq_enq, prb_cq_src, prb_adm_valid, prb_adm_q; logic [SLOT_W-1:0] prb_adm_slot;
    logic [NPERI-1:0] prb_ext_pick, prb_wb_pick;
    logic [SLOT_W-1:0] prb_ext_slot[NPERI], prb_wb_slot[NPERI];
    logic prb_sch_pick; logic [SLOT_W-1:0] prb_sch_slot; logic [LANE_W-1:0] prb_sch_lane;
    logic prb_pre_pick; logic [LANE_W-1:0] prb_pre_lane;
    logic prb_cpl_pick; logic [SLOT_W-1:0] prb_cpl_slot;
  } lv_t;

  class rm_evt;
    ev_e              kind;
    longint           cycle;
    lv_t              lv;        // EV_TICK / EV_RESET
    int               idx;       // 周边或 lane 序号
    int               slot;
    int               lane;
    bit               flag;      // src / q / nack / err / last 等单比特，含义随 kind
    bit               flag2;
    logic [TID_W-1:0] tid;
    logic [1:0]       prio;
    logic [NPERI-1:0] pmask;
    logic [NLANE-1:0] lmask;
    bit               bar;
    logic [CAW-1:0]   addr;
    logic [DW-1:0]    data;
    bit               hdr, last, crc;
    logic [3:0]       status;
    logic [NW_W-1:0]  nwords;
    logic [NPRE_W-1:0] npre;
    logic [LANE_W-1:0] trc_lane;
    logic             trc_resume;

    function new(ev_e k, longint c);
      kind  = k;
      cycle = c;
    endfunction
  endclass

  // 把一拍的电平拆成事件。TICK 最先、TICK_END 最后；其余故意不按 §13 顺序写出，定序是 aligner 的职责。
  function automatic void rm_build_events(lv_t lv, longint c, ref rm_evt q[$]);
    rm_evt e;
    e = new(EV_TICK, c); e.lv = lv; q.push_back(e);

    if (lv.trc_valid === 1'b1 && lv.trc_ready === 1'b1) begin
      e = new(EV_TRC_HS, c);
      e.tid = lv.trc_tid; e.trc_lane = lv.trc_lane; e.trc_resume = lv.trc_resume;
      q.push_back(e);
    end
    for (int l = 0; l < NLANE; l++) begin
      if (lv.kill_ack[l] === 1'b1) begin e = new(EV_KILL_ACK, c); e.idx = l; q.push_back(e); end
      if (lv.res_valid[l] === 1'b1 && lv.res_ready[l] === 1'b1) begin
        e = new(EV_RES, c); e.idx = l; e.lane = lv.res_peri[l]; e.data = lv.res_data[l];
        e.last = lv.res_last[l]; q.push_back(e);
      end
    end
    for (int p = 0; p < NPERI; p++)
      if (lv.wb_valid[p] === 1'b1 && lv.wb_ready[p] === 1'b1) begin
        e = new(EV_WB_HS, c); e.idx = p; e.tid = lv.wb_tid[p]; e.data = lv.wb_data[p];
        e.last = lv.wb_last[p]; e.flag = lv.wb_err[p]; q.push_back(e);
      end
    if (lv.cpl_valid === 1'b1 && lv.cpl_ready === 1'b1) begin
      e = new(EV_CPL_HS, c);
      e.tid = lv.cpl_tid; e.status = lv.cpl_status; e.nwords = lv.cpl_nwords; e.npre = lv.cpl_npre;
      q.push_back(e);
    end
    for (int l = 0; l < NLANE; l++) begin
      if (lv.spill_valid[l] === 1'b1 && lv.spill_ready[l] === 1'b1) begin
        e = new(EV_SPILL, c); e.idx = l; e.data = lv.spill_data[l]; e.last = lv.spill_last[l];
        q.push_back(e);
      end
      if (lv.pre_req[l] === 1'b1 && lv.pre_ack[l] === 1'b1) begin
        e = new(EV_PRE_ACK, c); e.idx = l; e.flag = lv.pre_nack[l]; q.push_back(e);
      end
      if (lv.exec_done[l] === 1'b1) begin
        e = new(EV_EXEC_DONE, c); e.idx = l; e.flag = lv.exec_err[l]; q.push_back(e);
      end
      if (lv.disp_valid[l] === 1'b1 && lv.disp_ready[l] === 1'b1) begin
        e = new(EV_DISP_BEAT, c); e.idx = l; e.data = lv.disp_data[l]; e.hdr = lv.disp_hdr[l];
        e.last = lv.disp_last[l]; e.crc = lv.disp_crc[l]; q.push_back(e);
      end
    end
    for (int p = 0; p < NPERI; p++) begin
      if (lv.ext_req[p] === 1'b1 && lv.ext_ack[p] === 1'b1) begin
        e = new(EV_EXT_ACK, c); e.idx = p; q.push_back(e);
      end
      if (lv.ext_cancel[p] === 1'b1) begin e = new(EV_CANCEL, c); e.idx = p; q.push_back(e); end
      if (lv.rsp_valid[p] === 1'b1 && lv.rsp_ready[p] === 1'b1) begin
        e = new(EV_RSP, c); e.idx = p; e.data = lv.rsp_data[p]; e.last = lv.rsp_last[p];
        e.flag = lv.rsp_err[p]; q.push_back(e);
      end
    end
    if (lv.prb_cq_enq === 1'b1) begin
      e = new(EV_ENQ, c); e.flag = lv.prb_cq_src; e.tid = lv.hcmd_tid; e.prio = lv.hcmd_prio;
      e.pmask = lv.hcmd_pmask; e.lmask = lv.hcmd_lmask; e.bar = lv.hcmd_bar; q.push_back(e);
    end
    if (lv.prb_adm_valid === 1'b1) begin
      e = new(EV_ADM, c); e.slot = lv.prb_adm_slot; e.flag = lv.prb_adm_q; q.push_back(e);
    end
    if (lv.csr_valid === 1'b1 && lv.csr_write === 1'b1) begin
      e = new(EV_CSR_WR, c); e.addr = lv.csr_addr; e.data = lv.csr_wdata; q.push_back(e);
    end
    if (lv.abort_valid === 1'b1) begin e = new(EV_ABORT, c); e.tid = lv.abort_tid; q.push_back(e); end
    for (int l = 0; l < NLANE; l++)
      if (lv.kill_req[l] === 1'b1) begin e = new(EV_KILL, c); e.idx = l; q.push_back(e); end
    if (lv.prb_cpl_pick === 1'b1) begin e = new(EV_CPL_PICK, c); e.slot = lv.prb_cpl_slot; q.push_back(e); end
    if (lv.prb_pre_pick === 1'b1) begin e = new(EV_PRE_PICK, c); e.idx = lv.prb_pre_lane; q.push_back(e); end
    for (int p = 0; p < NPERI; p++) begin
      if (lv.prb_wb_pick[p] === 1'b1) begin
        e = new(EV_WB_PICK, c); e.idx = p; e.slot = lv.prb_wb_slot[p]; q.push_back(e);
      end
      if (lv.prb_ext_pick[p] === 1'b1) begin
        e = new(EV_EXT_PICK, c); e.idx = p; e.slot = lv.prb_ext_slot[p]; q.push_back(e);
      end
    end
    if (lv.prb_sch_pick === 1'b1) begin
      e = new(EV_SCH_PICK, c); e.slot = lv.prb_sch_slot; e.lane = lv.prb_sch_lane; q.push_back(e);
    end
    if (lv.csr_valid === 1'b1 && lv.csr_write === 1'b0) begin
      e = new(EV_CSR_RD, c); e.addr = lv.csr_addr; q.push_back(e);
    end
    if (lv.csr_rvalid === 1'b1) begin e = new(EV_CSR_RSP, c); e.data = lv.csr_rdata; q.push_back(e); end
    e = new(EV_TICK_END, c); q.push_back(e);
  endfunction

  // CRC-16/CCITT：多项式 0x1021，初值 0xFFFF，不反射，无异或输出，每字 bit31→bit0 移入（§15）
  function automatic logic [15:0] crc16_word(logic [15:0] c, logic [DW-1:0] d);
    for (int i = DW-1; i >= 0; i--) begin
      bit fb = c[15] ^ d[i];
      c = {c[14:0], 1'b0};
      if (fb) c ^= 16'h1021;
    end
    return c;
  endfunction

  typedef struct { logic [DW-1:0] data; bit hdr; bit crc; bit last; int ecc; } beat_t;
  typedef struct { logic [DW-1:0] orig; logic [DW-1:0] stored; int ecc; } word_t;  // ecc:0 无 1 单 2 双
  typedef struct {
    logic [TID_W-1:0] tid; logic [1:0] prio; logic [NPERI-1:0] pmask;
    logic [NLANE-1:0] lmask; bit bar;
  } cmd_t;
  typedef struct { logic [DW-1:0] data; logic [TID_W-1:0] tid; bit last; } wb_beat_t;

  typedef enum int {
    OUT_EXP_DISP, OUT_EXP_CPL, OUT_EXP_TRC, OUT_EXP_CSR, OUT_EXP_WB, OUT_VIOL
  } out_e;

  typedef enum int {
    CLS_GUARD,   // 跟随 DUT 决策时的合法性校验，+RM_NO_GUARD 抑制
    CLS_LIVE,    // 必须发生、活性、收尾
    CLS_PRED,    // 预测比较（拍级电平）
    CLS_ENV      // 环境违反 §14/§22 契约：是激励的缺陷，不是 DUT 的
  } viol_cls_e;

  class rm_out;
    out_e             kind;
    int               idx;
    beat_t            beats[$];     // OUT_EXP_DISP，第 0 个是 header
    wb_beat_t         wb_beats[$];  // OUT_EXP_WB
    logic [TID_W-1:0] tid;
    status_e          status, alt_status;
    bit               has_alt;
    int               nwords, npre;
    int               trc_lane;
    bit               trc_resume;
    logic [DW-1:0]    data, mask;   // OUT_EXP_CSR
    logic [CAW-1:0]   addr;
    string            rule, msg;
    viol_cls_e        cls;
    longint           cycle;

    function new(out_e k);
      kind = k;
    endfunction
  endclass

  class rm_job;
    int               slot;
    longint           seq;
    slot_state_e      st;
    bit               nxt_valid;     // 延迟迁移：从 nxt_at 拍起进入 nxt_st
    slot_state_e      nxt_st;
    longint           nxt_at;
    logic [TID_W-1:0] tid;
    logic [1:0]       prio;
    logic [NPERI-1:0] pmask;
    logic [NLANE-1:0] lmask;
    bit               bar;
    bit [NPERI-1:0]   pend, act, retried;
    status_e          status = ST_OK;
    bit               has_alt;       // abort 与 cancel 同拍：status 另一个合法值（Q5）
    status_e          alt_status;
    bit               aborted;
    longint           abort_cycle;
    word_t            seg[NPERI][$];
    logic [DW-1:0]    spill[$];
    logic [DW-1:0]    res[NPERI][$];
    bit [NPERI-1:0]   dirty, wb_pend, wb_act;
    int               npre;
    bit               resume, killed, restarted, starved;
    bit               restart_tail;  // 重启后的 t+1 拍：状态未定（Q21）
    int               last_nwords;
    beat_t            beats[$];
    int               bidx, gap;
    longint           rdy_at, run_at;
    longint           sch_cycle = -1, ext_cycle = -1;
  endclass

  typedef enum int {E_IDLE, E_REQ, E_RSP} eng_e;
  typedef enum int {Q_RUN, Q_DRAIN, Q_HALT} qst_e;
  typedef enum int {P_ON, P_SLEEP, P_OFF, P_WAKE} pwr_e;

  // 第 t 拍的全部期望输出和必须发生的决策。全部 2 态，零值表示“无”。
  typedef struct {
    bit               hcmd_ready, csr_rvalid, irq;
    bit [NPERI-1:0]   ext_req, rsp_ready, ext_cancel, ext_cancel_may;
    bit [TID_W-1:0]   ext_tid[NPERI];
    bit [NLANE-1:0]   disp_valid, disp_hdr, disp_last, disp_crc;
    bit [DW-1:0]      disp_data[NLANE];
    bit [NLANE-1:0]   pre_req, res_ready, kill, kill_may;
    bit [NPERI-1:0]   wb_valid, wb_last, pwr_req;
    bit [TID_W-1:0]   wb_tid[NPERI];
    bit [DW-1:0]      wb_data[NPERI];
    bit               cpl_valid;
    bit               trc_valid;
    bit               enq, enq_src;
    bit               adm, adm_q, adm_q_may;
    int               adm_slot;
    bit [NPERI-1:0]   ext_pick, wb_pick;
    int               ext_slot[NPERI], wb_slot[NPERI];
    bit               sch;
    int               sch_slot, sch_lane;
    bit               pre, pre_may;
    int               pre_lane;
    bit               cpl;
    int               cpl_slot;
  } exp_t;

  class ctxsw_hub_rm_core;
    int unsigned LIVE_WIN = 64;      // 规格只说“无强制空拍”的流，空拍上界

    // ---------------------------------------------------------- 模型状态
    longint   t;
    rm_job    slot[NSLOT];
    longint   seq;
    cmd_t     hq[$], lq[$];
    bit       sw_pend;
    cmd_t     sw_cmd;
    bit       last_src;              // 上次入队者：1 软件，复位值
    int       hq_streak;
    // 提取引擎
    eng_e     e_st[NPERI];
    rm_job    e_job[NPERI];
    longint   e_q[NPERI];
    bit       e_prog[NPERI], e_err[NPERI], e_ovf[NPERI], e_due[NPERI], e_may[NPERI];
    // lane / 抢占
    rm_job    lane_job[NLANE];
    bit       pre_req_pend[NLANE];
    bit       lane_busy_s[NLANE];
    bit       pre_active, pre_spilling;
    int       pre_lane;
    longint   pre_ack_cycle;
    logic [DW-1:0] spill_buf[$];
    rm_job    kill_job[NLANE];       // 已发 kill、等 kill_ack
    bit       res_open[NLANE];       // 结果包进行中
    bit       res_open_bad[NLANE];   // 进行中的包属于不在 pmask 的周边
    bit       res_bad_unc;           // 不在 pmask 的包被截断，RES_BAD 是否已置位未定（Q16）
    // 写回引擎
    rm_job    w_job[NPERI];
    int       w_idx[NPERI], w_gap[NPERI];
    // 电源（§24）
    pwr_e     pw_st[NPERI];
    int       pw_cnt[NPERI];
    bit       pw_may[NPERI], p_demand[NPERI];
    // 完成
    rm_job    cpl_job;
    int       coal_cnt;
    // 静默
    qst_e     qst;
    bit       drain_ok;
    // 跟踪
    bit [TID_W+LANE_W:0] trc_q[$];
    bit       trc_drop_inc;
    // 限速
    int       tokens, rate_cnt, rate_cnt_s, tok_con;
    rm_job    kill_clr[$];
    bit       tok_written, period_written;
    // 注入
    bit       armed;
    bit       armed_double;
    bit       armed_s, armed_double_s;   // 拍初快照：同拍的字看不到本拍写入（§15）
    longint   inj_wr_at;
    longint   last_abort_cycle = -1;
    logic [TID_W-1:0] last_abort_tid;
    // CSR 寄存器
    bit [5:0]  ctrl;
    bit [15:0] tid_en;
    bit [11:0] tmo, age_th, rate_period, run_tmo, pd_idle, starve_th;
    bit [5:0]  err_stat;
    bit [3:0]  irq_stat, irq_mask;
    bit [1:0]  lane_en;
    bit [7:0]  coal_th, trc_drop;
    bit [3:0]  rate_burst, rsv;
    bit [3:0]  dep[NPERI];
    bit [10:0] dbg_sel;
    bit [15:0] cpl_cnt, pre_cnt, lane_busy[NLANE], peri_words[NPERI];
    bit [15:0] retry_cnt, tmo_cnt, kill_cnt, res_words, wb_words, ecc_ce_cnt, starve_cnt, pd_cnt;
    int        starve_inc;
    bit [7:0]  tid_cpl[1 << TID_W];
    logic [7:0] elog[$];
    bit        kill_cnt_inc[NLANE];
    // 第 t 拍开始时的 CSR 快照：§13 的 CSR 写排在响应和完成之前，这些场合规格要求用拍初值
    bit [5:0]  ctrl_s;
    bit [15:0] tid_en_s;
    bit [11:0] tmo_s, age_th_s, rate_period_s, run_tmo_s, pd_idle_s, starve_th_s;
    bit [1:0]  lane_en_s;
    bit [7:0]  coal_th_s;
    bit [3:0]  rate_burst_s, rsv_s;
    bit [3:0]  dep_s[NPERI];
    // CSR 读
    bit        rd_pend;
    // 比较用
    exp_t      x;
    rm_job     x_pre_j;
    lv_t       lv_cur, lv_prev;
    bit        have_prev;
    int        rst_cnt;

    rm_out     out[$];               // 调用方每步取走
    int        hits[string];         // 模型分支命中，用来证明检查不是空转

    function new();
      init_hits();
      reset_state();
    endfunction

    // ---------------------------------------------------------- 工具
    function void hit(string name);
      if (hits.exists(name)) hits[name]++;
      else                   hits[name] = 1;
    endfunction

    local function bit req(bit cond, string rule, viol_cls_e cls, string msg);
      rm_out o;
      if (cond) return 1'b1;
      o       = new(OUT_VIOL);
      o.rule  = rule;
      o.cls   = cls;
      o.cycle = t;
      o.msg   = msg;
      out.push_back(o);
      return 1'b0;
    endfunction

    local function bit guard(bit c, string r, string m); return req(c, r, CLS_GUARD, m); endfunction
    local function bit live (bit c, string r, string m); return req(c, r, CLS_LIVE,  m); endfunction
    local function bit pred (bit c, string r, string m); return req(c, r, CLS_PRED,  m); endfunction
    local function bit envc (bit c, string r, string m); return req(c, r, CLS_ENV,   m); endfunction

    local function void merge(rm_job j, status_e s);
      if (int'(s) > int'(j.status)) j.status = s;
    endfunction

    local function status_e smax(status_e a, status_e b);
      return (int'(a) > int'(b)) ? a : b;
    endfunction

    function bit is_head(rm_job j);
      foreach (slot[s])
        if (slot[s] != null && slot[s].tid == j.tid && slot[s].seq < j.seq) return 1'b0;
      return 1'b1;
    endfunction

    function bit lane_free(int l);
      return lane_job[l] == null && !pre_req_pend[l];
    endfunction

    // §23：调度和抢占看到的“空闲 lane”必须使能
    function bit lane_avail(int l);
      return lane_free(l) && lane_en_s[l];
    endfunction

    local function bit has_free_lane(rm_job j);
      for (int l = 0; l < NLANE; l++) if (j.lmask[l] && lane_avail(l)) return 1'b1;
      return 1'b0;
    endfunction

    function int eprio(rm_job j);
      int e = j.prio;
      if (age_th_s != 0) e += int'((t - j.rdy_at) / age_th_s);
      return (e > 3) ? 3 : e;
    endfunction

    local function int free_cnt();
      int n = 0;
      foreach (slot[s]) if (slot[s] == null) n++;
      return n;
    endfunction

    local function int first_free();
      foreach (slot[s]) if (slot[s] == null) return s;
      return -1;
    endfunction

    // §15 提取候选 5 条
    function bit ext_cand(rm_job j, int p);
      if (j.st != SS_EXTRACT || !j.pend[p]) return 1'b0;
      if (!is_head(j)) return 1'b0;
      foreach (slot[s]) begin
        rm_job k = slot[s];
        if (k == null || k.seq >= j.seq) continue;
        if (k.bar || j.bar) return 1'b0;
      end
      if (((j.pend | j.act) & (dep_s[p] & j.pmask)) != '0) return 1'b0;
      return 1'b1;
    endfunction

    // §5 结束：所有待提取和提取中清空的拍调用
    local function void try_finish(rm_job j);
      if (j.st != SS_EXTRACT || j.nxt_valid || j.pend != '0 || j.act != '0) return;
      j.nxt_valid = 1'b1;
      j.nxt_at    = t + 2;
      if (j.aborted) begin
        merge(j, ST_ABORT);
        j.nxt_st = SS_DONE;
        hit("finish_aborted");
      end else if (j.status != ST_OK) begin
        j.nxt_st = SS_DONE;
        hit("finish_error");
      end else begin
        j.nxt_st = SS_READY;
        hit("finish_ready");
      end
    endfunction

    // ---------------------------------------------------------- 事件入口
    function void step(rm_evt e);
      t = e.cycle;
      case (e.kind)
        EV_RESET:     on_reset(e);
        EV_TICK:      begin prep_cycle(e.cycle, e.lv); check_levels(e.lv); end
        EV_TICK_END:  on_tick_end();
        EV_CSR_RD:    on_csr_rd(e);
        EV_SCH_PICK:  on_sch_pick(e);
        EV_EXT_PICK:  on_ext_pick(e);
        EV_WB_PICK:   on_wb_pick(e);
        EV_PRE_PICK:  on_pre_pick(e);
        EV_CPL_PICK:  on_cpl_pick(e);
        EV_KILL:      on_kill(e);
        EV_ABORT:     on_abort(e);
        EV_CSR_WR:    on_csr_wr(e);
        EV_ADM:       on_adm(e);
        EV_ENQ:       on_enq(e);
        EV_RSP:       on_rsp(e);
        EV_CANCEL:    on_cancel(e);
        EV_EXT_ACK:   on_ext_ack(e);
        EV_DISP_BEAT: on_disp_beat(e);
        EV_EXEC_DONE: on_exec_done(e);
        EV_PRE_ACK:   on_pre_ack(e);
        EV_SPILL:     on_spill(e);
        EV_CPL_HS:    on_cpl_hs(e);
        EV_RES:       on_res(e);
        EV_WB_HS:     on_wb_hs(e);
        EV_KILL_ACK:  on_kill_ack(e);
        EV_TRC_HS:    on_trc_hs(e);
        default: ;
      endcase
    endfunction

    // ---------------------------------------------------------- 复位
    function void reset_state();
      foreach (slot[s]) slot[s] = null;
      seq = 0; hq.delete(); lq.delete(); sw_pend = 0; last_src = 1; hq_streak = 0;
      foreach (e_st[p]) begin
        e_st[p] = E_IDLE; e_job[p] = null; e_prog[p] = 0; e_err[p] = 0; e_ovf[p] = 0;
        e_due[p] = 0; e_may[p] = 0; w_job[p] = null; w_idx[p] = 0; w_gap[p] = 0;
        dep[p] = 0; peri_words[p] = 0; dep_s[p] = 0;
        pw_st[p] = P_ON; pw_cnt[p] = 0; pw_may[p] = 0; p_demand[p] = 0;
      end
      foreach (lane_job[l]) begin
        lane_job[l] = null; pre_req_pend[l] = 0; lane_busy_s[l] = 0; kill_job[l] = null;
        res_open[l] = 0; res_open_bad[l] = 0; lane_busy[l] = 0; kill_cnt_inc[l] = 0;
      end
      pre_active = 0; pre_spilling = 0; pre_lane = 0; spill_buf.delete();
      cpl_job = null; coal_cnt = 0; qst = Q_RUN; drain_ok = 0;
      trc_q.delete(); trc_drop_inc = 0;
      tokens = 0; rate_cnt = 0; tok_con = 0; tok_written = 0; period_written = 0;
      armed = 0; armed_double = 0; armed_s = 0; armed_double_s = 0; inj_wr_at = -1; last_abort_cycle = -1; res_bad_unc = 0;
      ctrl = 0; tid_en = 16'hFFFF; tmo = 0; age_th = 0; rate_period = 0; run_tmo = 0;
      pd_idle = 0; starve_th = 0; lane_en = 2'b11; lane_en_s = 2'b11;
      starve_cnt = 0; pd_cnt = 0; starve_inc = 0;
      err_stat = 0; irq_stat = 0; irq_mask = 0; coal_th = 1; trc_drop = 0;
      rate_burst = 0; rsv = 0; dbg_sel = 0;
      cpl_cnt = 0; pre_cnt = 0; retry_cnt = 0; tmo_cnt = 0; kill_cnt = 0;
      res_words = 0; wb_words = 0; ecc_ce_cnt = 0;
      foreach (tid_cpl[i]) tid_cpl[i] = 0;
      elog.delete();
      rd_pend = 0; have_prev = 0;
      begin exp_t blank; x = blank; end
      x_pre_j = null;
    endfunction

    local function void on_reset(rm_evt e);
      lv_t v = e.lv;
      // 启动的第一拍 DUT 可能还没进入复位，从第二个复位拍起检查 §12“所有输出为 0”。
      // csr_ready、spill_ready 写的是“恒为 1”，hcmd_ready 按第 15 节计算，pwr_req 按 §24 为 1，都不在此列（Q1）。
      if (rst_cnt >= 1)
        void'(pred({v.csr_rvalid, v.irq, v.ext_req, v.ext_cancel, v.rsp_ready, v.disp_valid,
                    v.res_ready, v.wb_valid, v.kill_req, v.pre_req, v.cpl_valid, v.trc_valid,
                    v.prb_cq_enq, v.prb_adm_valid, v.prb_ext_pick, v.prb_wb_pick, v.prb_sch_pick,
                    v.prb_pre_pick, v.prb_cpl_pick} === '0,
                   "R12_RESET_OUTPUT", "复位期间有输出不为 0"));
      rst_cnt++;
      hit("reset");
      reset_state();
    endfunction

    // ---------------------------------------------------------- 拍初：状态迁移 + 期望
    function void prep_cycle(longint c, lv_t lv);
      exp_t  blank;
      int    f, sel;
      t        = c;
      rst_cnt  = 0;
      foreach (slot[s]) begin
        rm_job j = slot[s];
        if (j == null) continue;
        j.restart_tail = 1'b0;
        if (!j.nxt_valid || j.nxt_at > c) begin
          if (j.nxt_valid && j.restarted && j.st == SS_RUN) j.restart_tail = 1'b1;
          continue;
        end
        j.st        = j.nxt_st;
        j.nxt_valid = 1'b0;
        if (j.st == SS_READY) begin j.rdy_at = c; j.starved = 1'b0; end   // §17、§26 的 r
      end
      // Q19：PD_IDLE 被改到计数以下时规格未定；DUT 下电则跟随
      foreach (pw_may[p]) begin
        if (pw_may[p] && lv.pwr_req[p] !== 1'b1) begin
          pw_st[p] = P_SLEEP;
          hit("pwr_may_sleep");
        end
        pw_may[p] = 1'b0;
      end
      armed_s = armed; armed_double_s = armed_double; rate_cnt_s = rate_cnt;
      ctrl_s = ctrl; tid_en_s = tid_en; tmo_s = tmo; age_th_s = age_th;
      rate_period_s = rate_period; run_tmo_s = run_tmo; coal_th_s = coal_th;
      rate_burst_s = rate_burst; rsv_s = rsv;
      pd_idle_s = pd_idle; starve_th_s = starve_th; lane_en_s = lane_en;
      foreach (dep[p]) dep_s[p] = dep[p];

      x = blank;
      x.csr_rvalid = rd_pend;
      rd_pend      = 1'b0;
      x.irq        = |(irq_stat & irq_mask);

      // §15 入队
      begin
        bit hw_room = lv.hcmd_prio[1] === 1'b1 ? hq.size() < CQ_DEPTH : lq.size() < CQ_DEPTH;
        bit hw_e    = (lv.hcmd_valid === 1'b1) && hw_room;
        bit sw_e    = sw_pend && (sw_cmd.prio >= 2 ? hq.size() < CQ_DEPTH : lq.size() < CQ_DEPTH);
        x.hcmd_ready = hw_room && (!sw_e || last_src);
        x.enq        = hw_e || sw_e;
        x.enq_src    = (hw_e && sw_e) ? !last_src : sw_e;
        if (hw_e && sw_e)                   hit("enq_both_src");
        if ((lv.hcmd_valid === 1'b1) && !hw_room) hit("enq_hw_queue_full");
        if (sw_pend && !sw_e)               hit("enq_sw_queue_full");
      end

      // §15 接纳
      f = free_cnt();
      begin
        bit lq_ok = lq.size() != 0 && f > int'(rsv_s);
        bit hq_ok = hq.size() != 0 && f > 0;
        bit both  = lq.size() != 0 && hq.size() != 0;
        sel = -1;
        if (both) begin
          sel = (hq_streak == 4) ? 0 : 1;
          if (hq_streak == 4) hit("adm_streak_force_lq");
          if (sel == 1 && !hq_ok) sel = lq_ok ? 0 : -1;
          else if (sel == 0 && !lq_ok) begin
            sel = hq_ok ? 1 : -1;
            if (sel == 1) hit("adm_fallback_hq");
          end
          // hq_streak 超过 4 时规格的 ==4 不再成立，但这是否为本意不清楚，两队都接受（Q13）
          if (hq_streak > 4 && lq_ok && hq_ok) x.adm_q_may = 1'b1;
        end else if (hq.size() != 0) sel = hq_ok ? 1 : -1;
        else if (lq.size() != 0)     sel = lq_ok ? 0 : -1;
        if (lq.size() != 0 && !lq_ok && f > 0) hit("adm_rsv_block_lq");
        if ((hq.size() != 0 || lq.size() != 0) && f == 0) hit("adm_block_no_slot");
        if ((hq.size() != 0 || lq.size() != 0) && qst != Q_RUN) hit("adm_block_quiesce");
        if (sel >= 0 && qst == Q_RUN) begin
          x.adm      = 1'b1;
          x.adm_q    = sel[0];
          x.adm_slot = first_free();
        end
      end

      // 提取引擎和 §15 候选。§24：只有 ON 才仲裁，非 ON 时候选只构成“需求”
      for (int p = 0; p < NPERI; p++) begin
        rm_job j = e_job[p];
        x.pwr_req[p] = pw_st[p] == P_ON || pw_st[p] == P_WAKE;
        p_demand[p]  = e_st[p] != E_IDLE || w_job[p] != null;
        x.ext_req[p]   = e_st[p] == E_REQ;
        x.rsp_ready[p] = e_st[p] == E_RSP;
        if (j != null) x.ext_tid[p] = j.tid;
        x.ext_cancel[p]     = e_due[p];
        x.ext_cancel_may[p] = e_may[p];
        if (e_st[p] == E_IDLE) begin
          rm_job best = null;
          foreach (slot[s]) begin
            rm_job k = slot[s];
            if (k == null) continue;
            if (k.st == SS_EXTRACT && k.pend[p] && !ext_cand(k, p)) begin
              if (!is_head(k))                                       hit("ext_block_not_head");
              else if (((k.pend | k.act) & dep_s[p] & k.pmask) != 0) hit("ext_block_dep");
              else                                                   hit("ext_block_barrier");
            end
            if (ext_cand(k, p) && (best == null || k.seq < best.seq)) best = k;
          end
          if (best != null) begin
            p_demand[p] = 1'b1;
            if (pw_st[p] == P_ON) begin
              x.ext_pick[p] = 1'b1;
              x.ext_slot[p] = best.slot;
            end else hit("ext_wait_power");
          end
        end
      end

      // 写回引擎（§16）。提取引擎忙时 §24 需求已成立，但写回候选仍要算，这里不依赖提取分支。
      for (int p = 0; p < NPERI; p++) begin
        rm_job j = w_job[p];
        if (j != null) begin
          x.wb_valid[p] = 1'b1;
          x.wb_tid[p]   = j.tid;
          x.wb_data[p]  = j.res[p][w_idx[p]];
          x.wb_last[p]  = w_idx[p] == j.res[p].size() - 1;
        end else begin
          rm_job best = null;
          foreach (slot[s]) begin
            rm_job k = slot[s];
            if (k != null && k.st == SS_WRITEBACK && k.wb_pend[p] &&
                (best == null || k.seq < best.seq)) best = k;
          end
          if (best != null) begin
            p_demand[p] = 1'b1;
            if (pw_st[p] == P_ON) begin
              x.wb_pick[p] = 1'b1;
              x.wb_slot[p] = best.slot;
            end else hit("wb_wait_power");
          end
        end
      end

      // lane 电平
      for (int l = 0; l < NLANE; l++) begin
        rm_job j = lane_job[l];
        lane_busy_s[l] = !lane_free(l);
        x.pre_req[l]   = pre_req_pend[l];
        if (j != null && j.st == SS_RUN) x.res_ready[l] = 1'b1;
        if (j != null && j.st == SS_DISPATCH) begin
          beat_t b = j.beats[j.bidx];
          x.disp_valid[l] = 1'b1;
          x.disp_hdr[l]   = b.hdr;
          x.disp_crc[l]   = b.crc;
          x.disp_last[l]  = b.last;
          x.disp_data[l]  = b.data;
        end
      end

      // §7 + §15 + §18 调度
      begin
        rm_job best = null;
        int    best_e = -1;
        bit    rate_on = rate_burst_s != 0;
        foreach (slot[s]) begin
          rm_job k = slot[s];
          int    ke;
          if (k == null || k.st != SS_READY) continue;
          if (!is_head(k)) begin hit("sch_block_not_head"); continue; end
          if (!has_free_lane(k)) begin
            for (int l = 0; l < NLANE; l++)
              if (k.lmask[l] && lane_free(l)) hit("sch_block_lane_dis");
            continue;
          end
          ke = eprio(k);
          if (ke != int'(k.prio)) hit("sch_cand_aged");
          if (best == null || ke > best_e || (ke == best_e && k.seq < best.seq)) begin
            best = k; best_e = ke;
          end
        end
        if (best != null) begin
          if (qst != Q_RUN)                     hit("sch_block_quiesce");
          else if (lv.ctrl_pause === 1'b1)      hit("sch_block_pause");
          else if (rate_on && tokens == 0)      hit("sch_block_no_token");
          else begin
            x.sch      = 1'b1;
            x.sch_slot = best.slot;
            for (int l = NLANE-1; l >= 0; l--)
              if (best.lmask[l] && lane_avail(l)) x.sch_lane = l;
          end
        end
      end

      // §10 + §15 抢占
      x_pre_j = null;
      if (ctrl_s[C_PREEMPT_EN] && qst == Q_RUN && lv.ctrl_pause !== 1'b1 && !pre_active && !x.sch) begin
        rm_job J = null;
        int    Je = -1;
        foreach (slot[s]) begin
          rm_job k = slot[s];
          int    ke;
          if (k == null || k.st != SS_READY || !is_head(k) || has_free_lane(k)) continue;
          ke = eprio(k);
          if (J == null || ke > Je || (ke == Je && k.seq < J.seq)) begin J = k; Je = ke; end
        end
        x_pre_j = J;
        if (J != null) begin
          rm_job v_best = null;
          int    l_best = -1;
          for (int l = 0; l < NLANE; l++) begin
            rm_job v = lane_job[l];
            if (!J.lmask[l] || v == null || v.st != SS_RUN) continue;
            if (!lane_en_s[l]) begin hit("pre_block_lane_dis"); continue; end
            if (!(int'(v.prio) < Je)) continue;
            if (v.npre >= MAXPRE) begin hit("pre_block_maxpre"); continue; end
            if (v.killed)         begin hit("pre_block_killed"); continue; end
            if (lv.exec_done[l] === 1'b1) begin hit("pre_block_exec_done"); continue; end
            // §19：本拍要发 kill 的 lane 不能当牺牲者
            if (run_tmo_s != 0 && c >= v.run_at + run_tmo_s && !pre_req_pend[l]) begin
              hit("race_kill_vs_pre_pick");
              continue;
            end
            if (v_best == null || v.prio < v_best.prio ||
                (v.prio == v_best.prio && v.seq > v_best.seq)) begin
              v_best = v; l_best = l;
            end
          end
          if (v_best != null) begin
            x.pre      = 1'b1;
            x.pre_lane = l_best;
          end
        end
      end

      // §19 看门狗。组合输出，依赖本拍 exec_done。
      for (int l = 0; l < NLANE; l++) begin
        rm_job j = lane_job[l];
        if (j != null && j.st == SS_RUN && run_tmo_s != 0 && c >= j.run_at + run_tmo_s &&
            !j.killed && !pre_req_pend[l] && lv.exec_done[l] !== 1'b1) begin
          x.kill[l] = 1'b1;
        end
      end

      // §11 完成
      x.cpl_valid = cpl_job != null;
      if (cpl_job == null) begin
        rm_job best = null;
        foreach (slot[s]) begin
          rm_job k = slot[s];
          if (k != null && k.st == SS_DONE && is_head(k) && (best == null || k.seq < best.seq))
            best = k;
        end
        if (best != null) begin
          x.cpl      = 1'b1;
          x.cpl_slot = best.slot;
        end
      end

      x.trc_valid = trc_q.size() != 0;

      // §26 饥饿：看第 t 拍开始时仍在 READY 的 job，置位落在拍末
      starve_inc = 0;
      if (starve_th_s != 0)
        foreach (slot[s]) begin
          rm_job k = slot[s];
          if (k != null && k.st == SS_READY && !k.starved && c >= k.rdy_at + starve_th_s) begin
            k.starved = 1'b1;
            starve_inc++;
          end
        end

      // §12 + §15 静默条件（读第 t 拍开始时的状态）
      drain_ok = !pre_active && cpl_job == null;
      foreach (lane_job[l]) if (!lane_free(l)) drain_ok = 1'b0;
      foreach (slot[s]) begin
        rm_job k = slot[s];
        if (k == null) continue;
        if (k.st == SS_EXTRACT || k.st == SS_DISPATCH || k.st == SS_RUN || k.st == SS_PREEMPT ||
            k.st == SS_WRITEBACK) drain_ok = 1'b0;
        if (k.st == SS_DONE && is_head(k)) drain_ok = 1'b0;
      end
    endfunction

    // 用模型期望填满 lv 的 DUT 输出。只给 stub/ctxsw_hub_selfloop.sv 和单元测试用。
    function void fill_outputs(ref lv_t lv);
      bit [TID_W+LANE_W:0] tq;
      lv.hcmd_ready = x.hcmd_ready; lv.csr_ready = 1'b1; lv.csr_rvalid = x.csr_rvalid;
      lv.csr_rdata  = 'x;           lv.irq = x.irq;      lv.spill_ready = '1;
      lv.ext_cancel = x.ext_cancel | x.ext_cancel_may;
      lv.ext_req    = x.ext_req   & ~(x.ext_cancel | x.ext_cancel_may);
      lv.rsp_ready  = x.rsp_ready & ~(x.ext_cancel | x.ext_cancel_may);
      foreach (lv.ext_tid[p]) lv.ext_tid[p] = x.ext_tid[p];
      lv.disp_valid = x.disp_valid; lv.disp_hdr = x.disp_hdr; lv.disp_last = x.disp_last;
      lv.disp_crc   = x.disp_crc;
      foreach (lv.disp_data[l]) lv.disp_data[l] = x.disp_data[l];
      lv.res_ready  = x.res_ready;  lv.pre_req = x.pre_req; lv.kill_req = x.kill;
      lv.pwr_req    = x.pwr_req;
      lv.wb_valid   = x.wb_valid;   lv.wb_last = x.wb_last;
      foreach (lv.wb_data[p]) begin lv.wb_data[p] = x.wb_data[p]; lv.wb_tid[p] = x.wb_tid[p]; end
      lv.cpl_valid  = x.cpl_valid;
      lv.cpl_tid    = '0; lv.cpl_status = '0; lv.cpl_nwords = '0; lv.cpl_npre = '0;
      if (cpl_job != null) begin
        lv.cpl_tid    = cpl_job.tid;
        lv.cpl_status = cpl_job.status;
        lv.cpl_nwords = cpl_job.last_nwords;
        lv.cpl_npre   = cpl_job.npre;
      end
      lv.trc_valid = x.trc_valid; lv.trc_tid = '0; lv.trc_lane = '0; lv.trc_resume = 1'b0;
      if (trc_q.size() != 0) begin
        tq = trc_q[0];
        {lv.trc_tid, lv.trc_lane, lv.trc_resume} = tq;
      end
      lv.prb_cq_enq = x.enq; lv.prb_cq_src = x.enq_src;
      lv.prb_adm_valid = x.adm; lv.prb_adm_slot = x.adm_slot; lv.prb_adm_q = x.adm_q;
      lv.prb_ext_pick = x.ext_pick; lv.prb_wb_pick = x.wb_pick;
      foreach (lv.prb_ext_slot[p]) begin
        lv.prb_ext_slot[p] = x.ext_slot[p]; lv.prb_wb_slot[p] = x.wb_slot[p];
      end
      lv.prb_sch_pick = x.sch; lv.prb_sch_slot = x.sch_slot; lv.prb_sch_lane = x.sch_lane;
      lv.prb_pre_pick = x.pre; lv.prb_pre_lane = x.pre_lane;
      lv.prb_cpl_pick = x.cpl; lv.prb_cpl_slot = x.cpl_slot;
      lv_cur = lv;
    endfunction

    // 拍级电平比较：规格给出确切拍号的都在这里查到确切拍
    function void check_levels(lv_t lv);
      lv_cur = lv;
      void'(pred(lv.csr_ready === 1'b1, "R12_CSR_READY", "csr_ready 不为 1"));
      void'(pred(lv.spill_ready === '1, "R10_SPILL_READY", "spill_ready 不为全 1"));
      void'(pred(lv.hcmd_ready === x.hcmd_ready, "R15_HCMD_READY",
                 $sformatf("hcmd_ready=%b 期望 %b", lv.hcmd_ready, x.hcmd_ready)));
      void'(pred(lv.csr_rvalid === x.csr_rvalid, "R12_CSR_RVALID",
                 $sformatf("csr_rvalid=%b 期望 %b", lv.csr_rvalid, x.csr_rvalid)));
      void'(pred(lv.irq === x.irq, "R12_IRQ", $sformatf("irq=%b 期望 %b", lv.irq, x.irq)));
      void'(pred(lv.pwr_req === x.pwr_req, "R24_PWR_REQ",
                 $sformatf("pwr_req=%b 期望 %b", lv.pwr_req, x.pwr_req)));

      if (x.enq) void'(live(lv.prb_cq_enq === 1'b1, "R15_ENQ_MISSED", "该入队未入队"));
      else       void'(guard(lv.prb_cq_enq === 1'b0, "R15_ENQ_SPURIOUS", "无资格来源时入队"));
      if (x.adm) void'(live(lv.prb_adm_valid === 1'b1, "R15_ADM_MISSED", "该接纳未接纳"));
      if (x.sch) void'(live(lv.prb_sch_pick === 1'b1, "R7_SCH_MISSED",
                            $sformatf("slot %0d 应被调度", x.sch_slot)));
      if (x.pre && !x.pre_may)
        void'(live(lv.prb_pre_pick === 1'b1, "R10_PRE_MISSED",
                   $sformatf("lane %0d 应被抢占", x.pre_lane)));
      if (x.cpl) void'(live(lv.prb_cpl_pick === 1'b1, "R11_CPL_MISSED",
                            $sformatf("slot %0d 应被完成选择", x.cpl_slot)));

      for (int p = 0; p < NPERI; p++) begin
        bit cancel_now = x.ext_cancel[p] | (x.ext_cancel_may[p] & (lv.ext_cancel[p] === 1'b1));
        if (x.ext_pick[p])
          void'(live(lv.prb_ext_pick[p] === 1'b1, "R15_EXT_MISSED",
                     $sformatf("周边 %0d 应选 slot %0d", p, x.ext_slot[p])));
        if (x.wb_pick[p])
          void'(live(lv.prb_wb_pick[p] === 1'b1, "R16_WB_MISSED",
                     $sformatf("周边 %0d 应选写回 slot %0d", p, x.wb_slot[p])));
        if (x.ext_cancel[p])
          void'(live(lv.ext_cancel[p] === 1'b1, "R5_TMO_MISSED", $sformatf("周边 %0d 该超时", p)));
        else if (!x.ext_cancel_may[p])
          void'(guard(lv.ext_cancel[p] === 1'b0, "R5_TMO_SPURIOUS", $sformatf("周边 %0d", p)));
        void'(pred(lv.ext_req[p] === (x.ext_req[p] & ~cancel_now), "R5_EXT_REQ",
                   $sformatf("周边 %0d ext_req=%b", p, lv.ext_req[p])));
        void'(pred(lv.rsp_ready[p] === (x.rsp_ready[p] & ~cancel_now), "R5_RSP_READY",
                   $sformatf("周边 %0d rsp_ready=%b", p, lv.rsp_ready[p])));
        if (lv.ext_req[p] === 1'b1 && x.ext_req[p])
          void'(pred(lv.ext_tid[p] === x.ext_tid[p], "R5_EXT_TID",
                     $sformatf("周边 %0d ext_tid=%0d 期望 %0d", p, lv.ext_tid[p], x.ext_tid[p])));
        check_wb_level(p, lv);
      end

      for (int l = 0; l < NLANE; l++) begin
        void'(pred(lv.pre_req[l] === x.pre_req[l], "R10_PRE_REQ",
                   $sformatf("lane %0d pre_req=%b", l, lv.pre_req[l])));
        void'(pred(lv.res_ready[l] === x.res_ready[l], "R16_RES_READY",
                   $sformatf("lane %0d res_ready=%b", l, lv.res_ready[l])));
        if (x.kill[l] && !x.kill_may[l])
          void'(live(lv.kill_req[l] === 1'b1, "R19_KILL_MISSED", $sformatf("lane %0d", l)));
        else if (!x.kill[l])
          void'(guard(lv.kill_req[l] === 1'b0, "R19_KILL_SPURIOUS", $sformatf("lane %0d", l)));
        check_disp_level(l, lv);
      end

      void'(pred(lv.cpl_valid === x.cpl_valid, "R11_CPL_VALID",
                 $sformatf("cpl_valid=%b 期望 %b", lv.cpl_valid, x.cpl_valid)));
      void'(pred(lv.trc_valid === x.trc_valid, "R12_TRC_VALID",
                 $sformatf("trc_valid=%b 期望 %b", lv.trc_valid, x.trc_valid)));

      if (have_prev) begin
        if (lv_prev.cpl_valid === 1'b1 && lv_prev.cpl_ready !== 1'b1)
          void'(pred({lv.cpl_tid, lv.cpl_status, lv.cpl_nwords, lv.cpl_npre} ===
                     {lv_prev.cpl_tid, lv_prev.cpl_status, lv_prev.cpl_nwords, lv_prev.cpl_npre},
                     "R11_CPL_HOLD", "cpl 负载在握手前变化"));
        if (lv_prev.trc_valid === 1'b1 && lv_prev.trc_ready !== 1'b1)
          void'(pred({lv.trc_tid, lv.trc_lane, lv.trc_resume} ===
                     {lv_prev.trc_tid, lv_prev.trc_lane, lv_prev.trc_resume},
                     "R12_TRC_HOLD", "trc 负载在握手前变化"));
      end
      void'(pred(!$isunknown({lv.prb_cq_enq, lv.prb_adm_valid, lv.prb_ext_pick, lv.prb_wb_pick,
                              lv.prb_sch_pick, lv.prb_pre_pick, lv.prb_cpl_pick, lv.kill_req,
                              lv.ext_cancel}),
                 "X_OUTPUT", "决策探针或 kill/cancel 为 X"));
    endfunction

    local function void check_disp_level(int l, lv_t lv);
      rm_job j = lane_job[l];
      bit    held = have_prev && lv_prev.disp_valid[l] === 1'b1 && lv_prev.disp_ready[l] !== 1'b1;
      if (held)
        void'(pred(lv.disp_valid[l] === 1'b1 && lv.disp_data[l] === lv_prev.disp_data[l] &&
                   {lv.disp_hdr[l], lv.disp_last[l], lv.disp_crc[l]} ===
                   {lv_prev.disp_hdr[l], lv_prev.disp_last[l], lv_prev.disp_crc[l]},
                   "R8_DISP_HOLD", $sformatf("lane %0d 握手前 valid/数据变化", l)));
      if (j == null || j.st != SS_DISPATCH) begin
        void'(pred(lv.disp_valid[l] === 1'b0, "R8_DISP_VALID_IDLE",
                   $sformatf("lane %0d 不在派发却有 disp_valid", l)));
        return;
      end
      if (j.bidx == 0)
        void'(pred(lv.disp_valid[l] === 1'b1, "R8_HDR_TIMING",
                   $sformatf("lane %0d header 应在此拍 valid", l)));
      else if (j.bidx == 1)
        void'(pred(lv.disp_valid[l] === 1'b1, "R8_FIRST_DATA_TIMING",
                   $sformatf("lane %0d 第 1 个数据字应在此拍 valid", l)));
      else if (lv.disp_valid[l] !== 1'b1) begin
        j.gap++;
        hit("disp_gap");
        void'(live(j.gap < int'(LIVE_WIN), "LIVE_DISP_GAP", $sformatf("lane %0d 空拍过长", l)));
      end else j.gap = 0;
    endfunction

    local function void check_wb_level(int p, lv_t lv);
      rm_job j = w_job[p];
      bit    held = have_prev && lv_prev.wb_valid[p] === 1'b1 && lv_prev.wb_ready[p] !== 1'b1;
      if (held)
        void'(pred(lv.wb_valid[p] === 1'b1 && lv.wb_data[p] === lv_prev.wb_data[p] &&
                   lv.wb_tid[p] === lv_prev.wb_tid[p] && lv.wb_last[p] === lv_prev.wb_last[p],
                   "R16_WB_HOLD", $sformatf("周边 %0d 握手前 valid/数据变化", p)));
      if (j == null) begin
        void'(pred(lv.wb_valid[p] === 1'b0, "R16_WB_VALID_IDLE",
                   $sformatf("周边 %0d 不在写回却有 wb_valid", p)));
        return;
      end
      if (w_idx[p] == 0)
        void'(pred(lv.wb_valid[p] === 1'b1, "R16_WB_TIMING",
                   $sformatf("周边 %0d 第 1 个写回字应在此拍 valid", p)));
      else if (lv.wb_valid[p] !== 1'b1) begin
        w_gap[p]++;
        hit("wb_gap");
        void'(live(w_gap[p] < int'(LIVE_WIN), "LIVE_WB_GAP", $sformatf("周边 %0d 空拍过长", p)));
      end else w_gap[p] = 0;
    endfunction

    // ---------------------------------------------------------- CSR
    function bit csr_mapped(logic [CAW-1:0] a);
      return a <= 8'h29 || a == 8'h30 || a == 8'h31 || (a >= 8'h34 && a <= 8'h3E) ||
             (a >= 8'h40 && a <= 8'h4F);
    endfunction

    local function void on_csr_rd(rm_evt e);
      rm_out         o = new(OUT_EXP_CSR);
      logic [DW-1:0] v = '0;
      logic [DW-1:0] m = '1;
      logic [CAW-1:0] a = e.addr;
      o.addr = a;
      if (!csr_mapped(a)) begin
        err_stat[E_CSR_BAD] = 1'b1;        // Q3：未映射地址的读也置位
        hit("csr_unmapped_rd");
      end else if (a >= A_SLOT0 && a < A_SLOT0 + NSLOT) begin
        rm_job j = slot[a - A_SLOT0];
        if (j != null) begin
          v = {j.tid, 1'b0, 3'(j.st)};
          if (j.restart_tail) begin m[2:0] = '0; hit("slot_restart_tail_rd"); end
        end else m = ~32'h0000_00F0;  // Q2：空闲 slot 的 tid 字段不比较
      end else if (a >= A_DEP0 && a < A_DEP0 + NPERI)       v = dep[a - A_DEP0];
      else if (a >= A_LANE_BUSY0 && a < A_LANE_BUSY0 + NLANE)  v = lane_busy[a - A_LANE_BUSY0];
      else if (a >= A_PERI_WORDS0 && a < A_PERI_WORDS0 + NPERI) v = peri_words[a - A_PERI_WORDS0];
      else if (a >= A_TID_CPL0)                             v = tid_cpl[a - A_TID_CPL0];
      else case (a)
        A_ID:       v = ID_VAL;
        A_CAP:      v = {4'(NLANE), 4'(NSLOT), 4'(NPERI)};
        A_CTRL:     v = ctrl;
        A_TID_EN:   v = tid_en;
        A_TMO:      v = tmo;
        A_STATUS:   v = csr_status();
        A_ERR_STAT: begin
          v = err_stat;
          // Q16：不在 pmask 的结果包进行中，RES_BAD 的置位拍未定
          if (res_bad_unc) m[E_RES_BAD] = 1'b0;
          foreach (res_open_bad[l]) if (res_open_bad[l]) m[E_RES_BAD] = 1'b0;
        end
        A_IRQ_STAT: v = irq_stat;
        A_IRQ_MASK: v = irq_mask;
        A_COAL_TH:  v = coal_th;
        A_CPL_CNT:  v = cpl_cnt;
        A_PRE_CNT:  v = pre_cnt;
        A_TRC_DROP: v = trc_drop;
        A_ELOG_CNT: v = elog.size();
        A_ELOG_POP: begin
          if (elog.size() != 0) begin v = elog.pop_front(); hit("elog_pop"); end
          else hit("elog_pop_empty");
        end
        A_AGE_TH:      v = age_th;
        A_RATE_BURST:  v = rate_burst;
        A_RATE_PERIOD: v = rate_period;
        A_RUN_TMO:     v = run_tmo;
        A_RSV:         v = rsv;
        A_DBG_SEL:     v = dbg_sel;
        A_DBG_DATA:    v = dbg_data();
        A_PD_IDLE:     v = pd_idle;
        A_LANE_EN:     v = lane_en;
        A_PWR_STAT:    foreach (pw_st[p]) v[p] = pw_st[p] == P_ON;
        A_STARVE_TH:   v = starve_th;
        A_STARVE_CNT:  v = starve_cnt;
        A_PD_CNT:      v = pd_cnt;
        A_RETRY_CNT:   v = retry_cnt;
        A_TMO_CNT:     v = tmo_cnt;
        A_KILL_CNT:    v = kill_cnt;
        A_RES_WORDS:   v = res_words;
        A_WB_WORDS:    v = wb_words;
        A_ECC_CE_CNT:  v = ecc_ce_cnt;
        default: ;                          // INJ_ECC、CMD、CANCEL 读 0
      endcase
      o.data  = v;
      o.mask  = m;
      o.cycle = t;
      out.push_back(o);
      rd_pend = 1'b1;
      hit("csr_rd");
    endfunction

    local function logic [DW-1:0] csr_status();
      logic [DW-1:0] v = '0;
      bit            empty = hq.size() == 0 && lq.size() == 0 && !sw_pend;
      foreach (slot[s]) if (slot[s] != null) begin v[8+s] = 1'b1; empty = 1'b0; end
      v[0] = empty;
      v[1] = qst == Q_HALT;
      v[2] = qst == Q_DRAIN;
      return v;
    endfunction

    local function logic [DW-1:0] dbg_data();
      int    s = dbg_sel[2:0];
      int    p = dbg_sel[5:4];
      int    i = dbg_sel[10:8];
      rm_job j = slot[s];
      if (j == null || i >= j.seg[p].size()) begin hit("dbg_empty"); return '0; end
      hit("dbg_word");
      if (j.seg[p][i].ecc != 0) hit("dbg_word_flipped");
      return j.seg[p][i].stored;
    endfunction

    local function void on_csr_wr(rm_evt e);
      logic [CAW-1:0] a = e.addr;
      logic [DW-1:0]  d = e.data;
      hit("csr_wr");
      if (!csr_mapped(a)) begin
        err_stat[E_CSR_BAD] = 1'b1;
        hit("csr_unmapped_wr");
      end else if (a >= A_DEP0 && a < A_DEP0 + NPERI)          dep[a - A_DEP0] = d[3:0];
      else if (a >= A_LANE_BUSY0 && a < A_LANE_BUSY0 + NLANE)  lane_busy[a - A_LANE_BUSY0] = 0;
      else if (a >= A_PERI_WORDS0 && a < A_PERI_WORDS0 + NPERI) peri_words[a - A_PERI_WORDS0] = 0;
      else if (a >= A_TID_CPL0)                                tid_cpl[a - A_TID_CPL0] = 0;
      else case (a)
        A_CTRL:     ctrl = d[5:0];
        A_TID_EN:   tid_en = d[15:0];
        A_TMO:      tmo = d[11:0];
        A_ERR_STAT: begin
          err_stat &= ~d[5:0];
          if (d[E_RES_BAD]) res_bad_unc = 1'b0;
        end
        A_IRQ_STAT: irq_stat &= ~d[3:0];
        A_IRQ_MASK: irq_mask = d[3:0];
        A_COAL_TH:  coal_th = d[7:0];
        A_CPL_CNT:  cpl_cnt = 0;
        A_PRE_CNT:  pre_cnt = 0;
        A_TRC_DROP: trc_drop = 0;
        A_INJ_ECC: begin
          if (armed) hit("inj_rearm");
          armed        = 1'b1;
          armed_double = d[0];
          inj_wr_at    = t;
          hit(d[0] ? "inj_arm_double" : "inj_arm_single");
        end
        A_CMD: begin
          if (sw_pend) begin
            err_stat[E_SW_DROP] = 1'b1;
            hit("sw_drop");
          end else begin
            sw_pend = 1'b1;
            sw_cmd  = '{tid: d[3:0], prio: d[5:4], pmask: d[9:6], lmask: d[11:10], bar: d[12]};
            hit("sw_accept");
          end
        end
        A_AGE_TH:      age_th = d[11:0];
        A_RATE_BURST:  begin rate_burst = d[3:0]; tokens = d[3:0]; tok_written = 1'b1; end
        A_RATE_PERIOD: begin rate_period = d[11:0]; rate_cnt = 0; period_written = 1'b1; end
        A_RUN_TMO:     run_tmo = d[11:0];
        A_RSV:         rsv = d[3:0];
        A_DBG_SEL:     dbg_sel = {d[10:8], 2'b00, d[5:4], 1'b0, d[2:0]};
        A_PD_IDLE:     pd_idle = d[11:0];
        A_LANE_EN:     lane_en = d[1:0];
        A_STARVE_TH:   starve_th = d[11:0];
        A_STARVE_CNT:  starve_cnt = 0;
        A_PD_CNT:      pd_cnt = 0;
        A_CANCEL: begin
          rm_job j = slot[d[2:0]];
          if (j != null) begin
            hit("cancel_csr");
            if (last_abort_cycle == t && last_abort_tid == j.tid) hit("race_cancel_vs_abort");
            abort_job(j);
          end else hit("cancel_free_slot");
        end
        A_RETRY_CNT:   retry_cnt = 0;
        A_TMO_CNT:     tmo_cnt = 0;
        A_KILL_CNT:    kill_cnt = 0;
        A_RES_WORDS:   res_words = 0;
        A_WB_WORDS:    wb_words = 0;
        A_ECC_CE_CNT:  ecc_ce_cnt = 0;
        default: hit("csr_wr_ro");           // RO、ELOG_POP：无效果，不置 CSR_BAD（Q3）
      endcase
    endfunction

    // ---------------------------------------------------------- 入队和接纳
    local function void on_enq(rm_evt e);
      cmd_t c;
      bit   src = e.flag;
      if (!x.enq) return;                    // R15_ENQ_SPURIOUS 已在电平比较里报，不跟随
      void'(guard(src == x.enq_src, "R15_ENQ_SRC",
                  $sformatf("选了来源 %0b，期望 %0b", src, x.enq_src)));
      if (src) begin
        if (!guard(sw_pend, "R15_ENQ_SW_NONE", "软件没有命令")) return;
        c = sw_cmd;
        sw_pend = 1'b0;
        hit("enq_sw");
      end else begin
        c = '{tid: e.tid, prio: e.prio, pmask: e.pmask, lmask: e.lmask, bar: e.bar};
        hit("enq_hw");
      end
      if (c.prio >= 2) begin
        if (!guard(hq.size() < CQ_DEPTH, "R15_ENQ_FULL", "HQ 已满时入队")) return;
        hq.push_back(c);
        hit("enq_to_hq");
      end else begin
        if (!guard(lq.size() < CQ_DEPTH, "R15_ENQ_FULL", "LQ 已满时入队")) return;
        lq.push_back(c);
        hit("enq_to_lq");
      end
      last_src = src;
    endfunction

    local function void on_adm(rm_evt e);
      rm_job j;
      cmd_t  c;
      bit    lq_ne = lq.size() != 0;
      bit    q     = e.flag;
      if (!guard(x.adm, "R15_ADM_SPURIOUS", "当前不满足接纳条件")) begin
        if (qst != Q_RUN) void'(guard(1'b0, "R12_ADM_QUIESCE", "非 RUN 静默状态下接纳"));
        return;
      end
      if (!guard(slot[e.slot] == null, "R4_ADM_SLOT_BUSY", $sformatf("slot %0d 已被占用", e.slot)))
        return;
      void'(guard(e.slot == x.adm_slot, "R4_ADM_SLOT_ORDER",
                  $sformatf("选 slot %0d，最小空闲为 %0d", e.slot, x.adm_slot)));
      if (x.adm_q_may) hit("adm_streak_over4");
      else void'(guard(q == x.adm_q, "R15_ADM_Q", $sformatf("选队列 %0b，期望 %0b", q, x.adm_q)));
      if (q ? hq.size() == 0 : lq.size() == 0) begin
        void'(guard(1'b0, "R15_ADM_Q_EMPTY", "所选队列为空"));
        return;
      end
      if (q) c = hq.pop_front();
      else   c = lq.pop_front();
      if (q) begin
        if (lq_ne) begin hq_streak++; hit("adm_hq_lq_waiting"); end
        hit("adm_hq");
      end else begin
        hq_streak = 0;
        hit("adm_lq");
      end
      j        = new();
      j.slot   = e.slot;
      j.seq    = seq++;
      j.tid    = c.tid;
      j.prio   = c.prio;
      j.pmask  = c.pmask;
      j.lmask  = c.lmask;
      j.bar    = c.bar;
      j.pend   = c.pmask;
      if (c.pmask == '0 || c.lmask == '0) begin
        j.status = ST_BADCMD;
        j.st     = SS_DONE;
        hit("adm_badcmd");
      end else if (!tid_en_s[c.tid]) begin
        j.status = ST_REJECT;
        j.st     = SS_DONE;
        hit("adm_reject");
      end else begin
        j.st = SS_EXTRACT;
        hit("adm_extract");
        if (c.bar) hit("adm_barrier");
      end
      if (j.st == SS_DONE) j.pend = '0;
      foreach (slot[s])
        if (slot[s] != null && slot[s].tid == j.tid) begin hit("adm_same_tid_queued"); break; end
      slot[e.slot] = j;
      if (last_abort_cycle == t && last_abort_tid == j.tid) hit("race_abort_vs_adm");
    endfunction

    // ---------------------------------------------------------- 提取
    local function void on_ext_pick(rm_evt e);
      int    p = e.idx;
      rm_job j = slot[e.slot];
      if (!guard(j != null && j.st == SS_EXTRACT && j.pend[p], "R5_EXT_NOT_PENDING",
                 $sformatf("周边 %0d 选了不待提取的 slot %0d", p, e.slot)))
        return;
      void'(guard(pw_st[p] == P_ON, "R24_EXT_NOT_ON", $sformatf("周边 %0d 不处于 ON", p)));
      if (!guard(e_st[p] == E_IDLE, "R5_EXT_BUSY", $sformatf("周边 %0d 引擎忙", p)))
        return;
      void'(guard(is_head(j), "R15_EXT_NOT_HEAD", $sformatf("slot %0d 不是 tid 队头", e.slot)));
      void'(guard(((j.pend | j.act) & dep_s[p] & j.pmask) == '0, "R15_EXT_DEP",
                  $sformatf("周边 %0d 的依赖未完成", p)));
      void'(guard(ext_cand(j, p) || !is_head(j) ||
                  ((j.pend | j.act) & dep_s[p] & j.pmask) != '0, "R15_EXT_BARRIER",
                  $sformatf("slot %0d 被 barrier 条件阻塞", e.slot)));
      foreach (slot[s]) begin
        rm_job k = slot[s];
        if (k == null || k == j || !ext_cand(k, p)) continue;
        void'(guard(k.seq > j.seq, "R15_EXT_AGE",
                    $sformatf("周边 %0d 选 slot %0d，更老的候选 slot %0d", p, e.slot, s)));
        hit("ext_pick_contended");
      end
      j.pend[p]   = 1'b0;
      j.act[p]    = 1'b1;
      j.ext_cycle = t;
      e_st[p]     = E_REQ;
      e_job[p]    = j;
      e_q[p]      = t;
      e_prog[p]   = 1'b1;
      e_err[p]    = 1'b0;
      e_ovf[p]    = 1'b0;
      e_due[p]    = 1'b0;
      e_may[p]    = 1'b0;
      hit("ext_pick");
    endfunction

    local function void on_ext_ack(rm_evt e);
      int p = e.idx;
      if (!pred(e_st[p] == E_REQ, "R5_EXT_ACK_STATE", $sformatf("周边 %0d 不在请求态", p))) return;
      e_st[p]   = E_RSP;
      e_prog[p] = 1'b1;
      hit("ext_ack");
    endfunction

    local function void on_rsp(rm_evt e);
      int    p = e.idx;
      rm_job j;
      if (!pred(e_st[p] == E_RSP, "R5_RSP_STATE", $sformatf("周边 %0d 不在响应态", p))) return;
      j         = e_job[p];
      e_prog[p] = 1'b1;
      if (j.aborted) hit("rsp_ignored_abort");
      else begin
        if (e.flag) e_err[p] = 1'b1;           // Q8：被溢出丢弃的字带 err 也算本包出错
        if (j.seg[p].size() < MAXW) begin
          word_t w;
          w.orig   = e.data;
          w.stored = e.data;
          w.ecc    = 0;
          if (armed_s) begin
            w.stored[3] = ~w.stored[3];
            w.ecc = 1;
            if (armed_double_s) begin
              w.stored[17] = ~w.stored[17];
              w.ecc = 2;
            end
            armed_s = 1'b0;
            if (inj_wr_at != t) armed = 1'b0;   // 同拍写入重新武装
            hit(armed_double_s ? "inj_consumed_double" : "inj_consumed_single");
          end
          j.seg[p].push_back(w);
          peri_words[p]++;
        end else begin
          e_ovf[p] = 1'b1;
          hit("rsp_overflow_word");
        end
      end
      if (e.last) begin
        if (!j.aborted) begin
          if (e_err[p] && ctrl_s[C_RETRY_EN] && !j.retried[p]) begin
            foreach (j.seg[p][i]) if (j.seg[p][i].ecc != 0) hit("inj_lost_to_retry");
            j.seg[p].delete();
            j.pend[p]    = 1'b1;
            j.retried[p] = 1'b1;
            retry_cnt++;
            hit("retry_first");
          end else begin
            if (e_err[p]) begin
              merge(j, ST_EXTERR);
              hit(j.retried[p] ? "retry_second_fail" : "rsp_err_no_retry");
            end
            if (e_ovf[p]) begin
              merge(j, ST_OVF);
              hit("rsp_overflow_pkt");
            end
          end
        end else hit("rsp_last_ignored_abort");
        j.act[p] = 1'b0;
        e_st[p]  = E_IDLE;
        e_job[p] = null;
        try_finish(j);
      end
    endfunction

    local function void on_cancel(rm_evt e);
      int    p = e.idx;
      rm_job j = e_job[p];
      if (e_st[p] == E_IDLE || !(e_due[p] || e_may[p])) return;   // 非法 cancel 已报，不跟随
      if (e_may[p] && !e_due[p]) hit("tmo_lowered_cancel");
      if (j.aborted) begin
        hit("tmo_in_abort_drain");
        if (j.abort_cycle == t) begin
          // Q5：abort 与 cancel 同拍，TIMEOUT 是否计入规格未定
          j.has_alt    = 1'b1;
          j.alt_status = smax(j.status, ST_TIMEOUT);
          hit("race_abort_vs_cancel");
        end
      end else begin
        merge(j, ST_TIMEOUT);
        hit(e_st[p] == E_REQ ? "tmo_in_req" : "tmo_in_rsp");
      end
      j.seg[p].delete();
      tmo_cnt++;
      j.act[p] = 1'b0;
      e_st[p]  = E_IDLE;
      e_job[p] = null;
      e_due[p] = 1'b0;
      e_may[p] = 1'b0;
      try_finish(j);
    endfunction

    // ---------------------------------------------------------- abort（纯预测）
    local function void on_abort(rm_evt e);
      last_abort_cycle = t;
      last_abort_tid   = e.tid;
      hit("abort");
      foreach (slot[s])
        if (slot[s] != null && slot[s].tid == e.tid) abort_job(slot[s]);
    endfunction

    // §6 的效果。§25 的 CANCEL 走同一路径，由 §13 排序保证看到的是第 t 拍开始时的 job
    local function void abort_job(rm_job j);
      begin
        case (j.st)
          SS_EXTRACT: begin
            if (!j.aborted) begin j.aborted = 1'b1; j.abort_cycle = t; end
            if (j.nxt_valid) begin
              // Q4：结束后的 t+1 拍 job 仍处于 EXTRACT，abort 仍然生效
              merge(j, ST_ABORT);
              j.nxt_st = SS_DONE;
              hit("abort_in_extract_tail");
            end else begin
              if (j.ext_cycle == t) hit("race_abort_vs_ext_pick");
              if (j.act != '0) hit("abort_in_extract_drain");
              else             hit("abort_in_extract_idle");
              j.pend = '0;
              try_finish(j);
            end
          end
          SS_READY: begin
            merge(j, ST_ABORT);
            j.st = SS_DONE;
            hit("abort_in_ready");
          end
          SS_DISPATCH: begin
            if (j.sch_cycle == t) hit("race_abort_vs_sch_pick");
            else                  hit("abort_no_effect");
          end
          SS_WRITEBACK: hit("abort_in_writeback");
          SS_PREEMPT:   hit("abort_in_preempt");
          default:      hit("abort_no_effect");
        endcase
      end
    endfunction

    // ---------------------------------------------------------- 调度和派发
    local function void on_sch_pick(rm_evt e);
      rm_job         j = slot[e.slot];
      int            l = e.lane;
      rm_out         o;
      logic [15:0]   c = 16'hFFFF;
      int            nw = 0;
      bit            crc = ctrl_s[C_CRC_EN];
      beat_t         b;

      if (!guard(j != null && j.st == SS_READY, "R7_SCH_NOT_READY",
                 $sformatf("slot %0d 不处于 READY", e.slot)))
        return;
      if (!guard(j.lmask[l], "R7_SCH_LANE_MASK", $sformatf("lane %0d 不在 lmask", l))) return;
      if (!guard(lane_free(l), "R7_SCH_LANE_BUSY", $sformatf("lane %0d 不空闲", l))) return;
      void'(guard(lane_en_s[l], "R23_SCH_LANE_DIS", $sformatf("lane %0d 未使能", l)));
      void'(guard(qst == Q_RUN, "R12_SCH_QUIESCE", "非 RUN 静默状态下调度"));
      void'(guard(lv_cur.ctrl_pause !== 1'b1, "R7_SCH_PAUSE", "pause 期间调度"));
      void'(guard(is_head(j), "R7_SCH_NOT_HEAD", $sformatf("slot %0d 不是 tid 队头", e.slot)));
      void'(guard(rate_burst_s == 0 || tokens > 0, "R18_SCH_NO_TOKEN", "无 token 时调度"));
      for (int k = 0; k < l; k++)
        void'(guard(!(j.lmask[k] && lane_avail(k)), "R7_SCH_LANE_ORDER",
                    $sformatf("选 lane %0d，更小的 lane %0d 空闲", l, k)));
      foreach (slot[s]) begin
        rm_job k = slot[s];
        if (k == null || k == j || k.st != SS_READY || !is_head(k) || !has_free_lane(k)) continue;
        void'(guard(eprio(k) <= eprio(j), "R7_SCH_PRIO",
                    $sformatf("选 slot %0d eprio=%0d，slot %0d eprio=%0d", e.slot, eprio(j), s, eprio(k))));
        void'(guard(!(eprio(k) == eprio(j) && k.seq < j.seq), "R7_SCH_AGE",
                    $sformatf("选 slot %0d，更老的 slot %0d", e.slot, s)));
        hit("sch_pick_contended");
      end

      // 校验后才跟随，并由模型自己的状态生成派发内容
      j.st        = SS_DISPATCH;
      j.sch_cycle = t;
      j.bidx      = 0;
      j.gap       = 0;
      lane_job[l] = j;
      if (rate_burst_s != 0) tok_con++;
      hit(j.resume ? "sch_pick_resume" : "sch_pick");
      if (eprio(j) != int'(j.prio)) hit("sch_pick_aged");
      if (crc) hit("sch_pick_crc");
      j.beats.delete();
      b = '{data: '0, hdr: 1'b1, crc: 1'b0, last: 1'b0, ecc: 0};
      j.beats.push_back(b);
      for (int p = 0; p < NPERI; p++)
        foreach (j.seg[p][i]) begin
          word_t w = j.seg[p][i];
          b = '{data: (w.ecc == 2) ? w.stored : w.orig, hdr: 1'b0, crc: 1'b0, last: 1'b0, ecc: w.ecc};
          j.beats.push_back(b);
          c = crc16_word(c, b.data);
          nw++;
        end
      foreach (j.spill[i]) begin
        b = '{data: j.spill[i], hdr: 1'b0, crc: 1'b0, last: 1'b0, ecc: 0};
        j.beats.push_back(b);
        c = crc16_word(c, b.data);
        nw++;
      end
      j.beats[0].data = mk_hdr(j.tid, j.prio, j.resume, crc, NW_W'(nw));
      if (crc) begin
        b = '{data: {16'h0, c}, hdr: 1'b0, crc: 1'b1, last: 1'b1, ecc: 0};
        j.beats.push_back(b);
      end else j.beats[j.beats.size()-1].last = 1'b1;
      j.last_nwords = nw;

      o = new(OUT_EXP_DISP);
      o.idx   = l;
      o.beats = j.beats;
      o.cycle = t;
      out.push_back(o);

      // §12 跟踪
      if (ctrl_s[C_TRC_EN]) begin
        bit deq = lv_cur.trc_valid === 1'b1 && lv_cur.trc_ready === 1'b1;
        if (trc_q.size() >= 2 && !deq) begin
          trc_drop_inc = 1'b1;
          hit("trc_drop");
        end else begin
          rm_out to = new(OUT_EXP_TRC);
          if (trc_q.size() >= 2) hit("trc_full_with_deq");
          to.tid        = j.tid;
          to.trc_lane   = l;
          to.trc_resume = j.resume;
          out.push_back(to);
          trc_q.push_back({j.tid, LANE_W'(l), j.resume});
          hit("trc_enq");
        end
      end
    endfunction

    local function void on_disp_beat(rm_evt e);
      int    l = e.idx;
      rm_job j = lane_job[l];
      beat_t b;
      if (!pred(j != null && j.st == SS_DISPATCH && j.bidx < j.beats.size(), "R8_DISP_SPURIOUS",
                $sformatf("lane %0d 没有派发中的 job", l)))
        return;
      b = j.beats[j.bidx];
      if (b.ecc == 1) begin
        ecc_ce_cnt++;
        hit("ecc_single_corrected");
      end else if (b.ecc == 2) begin
        merge(j, ST_ECCERR);
        hit("ecc_double_uncorrected");
      end
      j.bidx++;
      j.gap = 0;
      if (j.bidx == j.beats.size()) begin
        j.st     = SS_RUN;
        j.run_at = t + 1;
        hit("disp_done");
      end
    endfunction

    // ---------------------------------------------------------- 执行、结果
    local function void on_exec_done(rm_evt e);
      int    l = e.idx;
      rm_job j = lane_job[l];
      // §8：末拍握手的下一拍起才是 RUN，与末拍同拍的 exec_done 属于非 RUN
      if (j == null || j.st != SS_RUN || j.run_at > t) begin
        err_stat[E_EXEC_UNEXP] = 1'b1;
        if (j == null)                  hit(pre_req_pend[l] ? "exec_unexp_pre_wait" : "exec_unexp_idle");
        else if (j.st == SS_DISPATCH || j.st == SS_RUN) hit("exec_unexp_dispatch");
        else                            hit("exec_unexp_preempt");
        return;
      end
      void'(envc(!j.killed, "ENV_EXEC_AFTER_KILL", $sformatf("lane %0d kill 后仍发 exec_done", l)));
      if (pre_req_pend[l]) hit("exec_done_with_pre_req");
      if (e.flag) begin
        merge(j, ST_EXECERR);
        hit("exec_err");
      end
      lane_job[l] = null;
      if (e.flag || j.dirty == '0) begin
        j.st = SS_DONE;
        if (j.dirty != '0) hit("exec_err_results_dropped");
        hit("exec_ok_done");
      end else begin
        j.st      = SS_WRITEBACK;
        j.wb_pend = j.dirty;
        hit("exec_to_writeback");
      end
      void'(envc(!res_open[l], "ENV_RES_AFTER_EXEC", $sformatf("lane %0d 结果包未结束就发 exec_done", l)));
      res_open[l] = 1'b0;
      res_open_bad[l] = 1'b0;
    endfunction

    // 结果包被抢占或 kill 截断时，lane 的包状态也要收口
    local function void close_res_pkt(int l);
      if (res_open_bad[l]) res_bad_unc = 1'b1;
      if (res_open[l]) hit("res_pkt_truncated");
      res_open[l]     = 1'b0;
      res_open_bad[l] = 1'b0;
    endfunction

    local function void clear_results(rm_job j);
      foreach (j.res[p]) j.res[p].delete();
      if (j.dirty != '0) hit("results_cleared");
      j.dirty = '0;
    endfunction

    local function void on_res(rm_evt e);
      int    l = e.idx;
      int    p = e.lane;
      rm_job j = lane_job[l];
      if (!pred(j != null && j.st == SS_RUN, "R16_RES_STATE", $sformatf("lane %0d 不在 RUN", l)))
        return;
      if (!j.killed) res_open[l] = 1'b1;   // kill 拍同拍的字：环境默认避开（Q18），包状态不再打开
      if (!j.pmask[p]) begin
        err_stat[E_RES_BAD] = 1'b1;
        res_open_bad[l]     = !e.last && !j.killed;
        res_bad_unc         = 1'b0;
        hit("res_bad_peri");
      end else if (j.res[p].size() < MAXW) begin
        j.res[p].push_back(e.data);
        j.dirty[p] = 1'b1;
        res_words++;
        hit("res_store");
      end else begin
        err_stat[E_RES_BAD] = 1'b1;
        hit("res_overflow");
      end
      if (e.last) begin
        res_open[l]     = 1'b0;
        res_open_bad[l] = 1'b0;
      end
    endfunction

    local function void on_wb_pick(rm_evt e);
      int    p = e.idx;
      rm_job j = slot[e.slot];
      rm_out o;
      if (!guard(j != null && j.st == SS_WRITEBACK && j.wb_pend[p], "R16_WB_NOT_DIRTY",
                 $sformatf("周边 %0d 选了不需要写回的 slot %0d", p, e.slot)))
        return;
      if (!guard(w_job[p] == null, "R16_WB_BUSY", $sformatf("周边 %0d 写回引擎忙", p))) return;
      void'(guard(pw_st[p] == P_ON, "R24_WB_NOT_ON", $sformatf("周边 %0d 不处于 ON", p)));
      foreach (slot[s]) begin
        rm_job k = slot[s];
        if (k == null || k == j || k.st != SS_WRITEBACK || !k.wb_pend[p]) continue;
        void'(guard(k.seq > j.seq, "R16_WB_AGE",
                    $sformatf("周边 %0d 选 slot %0d，更老的 slot %0d", p, e.slot, s)));
        hit("wb_pick_contended");
      end
      j.wb_pend[p] = 1'b0;
      j.wb_act[p]  = 1'b1;
      w_job[p]     = j;
      w_idx[p]     = 0;
      w_gap[p]     = 0;
      o = new(OUT_EXP_WB);
      o.idx = p;
      foreach (j.res[p][i]) begin
        wb_beat_t b;
        b.data = j.res[p][i];
        b.tid  = j.tid;
        b.last = i == j.res[p].size() - 1;
        o.wb_beats.push_back(b);
      end
      out.push_back(o);
      hit("wb_pick");
    endfunction

    local function void on_wb_hs(rm_evt e);
      int    p = e.idx;
      rm_job j = w_job[p];
      if (!pred(j != null, "R16_WB_SPURIOUS", $sformatf("周边 %0d 没有写回中的 job", p))) return;
      wb_words++;
      w_gap[p] = 0;
      w_idx[p]++;
      if (w_idx[p] == j.res[p].size()) begin
        if (e.flag) begin
          merge(j, ST_WBERR);
          hit("wb_err");
        end
        j.wb_act[p] = 1'b0;
        w_job[p]    = null;
        hit("wb_seg_done");
        if (j.wb_pend == '0 && j.wb_act == '0) begin
          j.nxt_valid = 1'b1;
          j.nxt_st    = SS_DONE;
          j.nxt_at    = t + 2;
          hit("wb_job_done");
        end
      end
    endfunction

    // ---------------------------------------------------------- 看门狗（§19）
    local function void on_kill(rm_evt e);
      int    l = e.idx;
      rm_job j = lane_job[l];
      if (!x.kill[l]) return;                 // R19_KILL_SPURIOUS 已报，不跟随
      if (!guard(j != null && j.st == SS_RUN, "R19_KILL_STATE", $sformatf("lane %0d", l))) return;
      j.killed        = 1'b1;
      kill_job[l]     = j;
      kill_cnt_inc[l] = 1'b1;
      kill_clr.push_back(j);                   // §19：同拍的结果字按拍初计数处理，拍末才清除
      close_res_pkt(l);
      hit("kill");
    endfunction

    local function void on_kill_ack(rm_evt e);
      int    l = e.idx;
      rm_job j = kill_job[l];
      if (!envc(j != null, "ENV_KILL_ACK_STRAY", $sformatf("lane %0d 没有 kill 却回 kill_ack", l)))
        return;
      lane_job[l] = null;
      kill_job[l] = null;
      if (ctrl_s[C_RESTART_EN] && !j.restarted) begin
        // §27。Q20：kill 标记按运行计，重启后看门狗重新生效，否则“否则”分支走不到第二次
        j.restarted = 1'b1;
        j.killed    = 1'b0;
        j.resume    = 1'b0;
        j.spill.delete();
        j.nxt_valid = 1'b1;
        j.nxt_st    = SS_READY;
        j.nxt_at    = t + 2;
        hit("kill_restart");
      end else begin
        merge(j, ST_KILLED);
        j.st = SS_DONE;
        hit(j.restarted ? "kill_after_restart" : "kill_final");
      end
    endfunction

    // ---------------------------------------------------------- 抢占
    local function void on_pre_pick(rm_evt e);
      int    l = e.idx;
      rm_job v = lane_job[l];
      rm_job J = x_pre_j;
      int    Je;
      if (!guard(!pre_active, "R10_PRE_ACTIVE", "已有进行中的抢占")) return;
      if (!guard(v != null && v.st == SS_RUN, "R10_PRE_NOT_RUN", $sformatf("lane %0d 不在 RUN", l)))
        return;
      void'(guard(ctrl_s[C_PREEMPT_EN], "R10_PRE_DISABLED", "PREEMPT_EN=0 时抢占"));
      void'(guard(qst == Q_RUN, "R12_PRE_QUIESCE", "非 RUN 静默状态下抢占"));
      void'(guard(lv_cur.ctrl_pause !== 1'b1, "R10_PRE_PAUSE", "pause 期间抢占"));
      void'(guard(!x.sch, "R10_PRE_WITH_SCH", "本拍有调度选择时抢占"));
      void'(guard(v.npre < MAXPRE, "R10_PRE_MAXPRE", "牺牲者 npre 已到上限"));
      void'(guard(!v.killed, "R19_PRE_KILLED", "牺牲者已发过 kill"));
      void'(guard(lv_cur.exec_done[l] !== 1'b1, "R10_PRE_EXEC_DONE", "牺牲者本拍收到 exec_done"));
      void'(guard(lane_en_s[l], "R23_PRE_LANE_DIS", $sformatf("lane %0d 未使能", l)));
      if (guard(J != null, "R10_PRE_NO_TARGET", "没有需要抢占的 job")) begin
        Je = eprio(J);
        void'(guard(J.lmask[l], "R10_PRE_LANE_MASK", $sformatf("lane %0d 不在 J.lmask", l)));
        void'(guard(int'(v.prio) < Je, "R10_PRE_PRIO",
                    $sformatf("V.prio=%0d 不低于 J.eprio=%0d", v.prio, Je)));
        void'(guard(!x.pre || x.pre_lane == l, "R10_PRE_VICTIM_ORDER",
                    $sformatf("选 lane %0d，期望 lane %0d", l, x.pre_lane)));
        if (Je != int'(J.prio)) hit("pre_pick_aged");
      end
      pre_active      = 1'b1;
      pre_lane        = l;
      pre_req_pend[l] = 1'b1;
      pre_spilling    = 1'b0;
      hit("pre_pick");
    endfunction

    local function void on_pre_ack(rm_evt e);
      int    l    = e.idx;
      rm_job j    = lane_job[l];
      bit    nack = e.flag;
      if (!pred(pre_active && pre_lane == l && pre_req_pend[l], "R10_PRE_ACK_STATE",
                $sformatf("lane %0d 没有等待 ack 的抢占", l)))
        return;
      pre_req_pend[l] = 1'b0;
      if (nack) begin
        if (j != null && j.st == SS_RUN)
          void'(envc(j.killed, "ENV_NACK_NO_DONE", $sformatf("lane %0d nack 但没有发过 exec_done", l)));
        pre_active = 1'b0;
        hit("pre_nack");
        if (lv_cur.exec_done[l] === 1'b1) hit("race_exec_vs_pre_ack");
      end else begin
        if (!envc(j != null && j.st == SS_RUN, "ENV_ACK_AFTER_DONE",
                  $sformatf("lane %0d 已发 exec_done 却回 nack=0", l))) begin
          pre_active = 1'b0;
          return;
        end
        j.st          = SS_PREEMPT;
        pre_spilling  = 1'b1;
        pre_ack_cycle = t;
        spill_buf.delete();
        clear_results(j);
        close_res_pkt(l);
        hit("pre_ack_ok");
      end
    endfunction

    local function void on_spill(rm_evt e);
      int    l = e.idx;
      rm_job j = lane_job[l];
      if (!envc(pre_spilling && pre_lane == l && t > pre_ack_cycle, "ENV_SPILL_STRAY",
                $sformatf("lane %0d 没有抢占却收到现场字", l)))
        return;
      if (spill_buf.size() < SPILLW) spill_buf.push_back(e.data);
      else begin
        err_stat[E_SPILL_OVF] = 1'b1;
        hit("spill_overflow");
      end
      if (e.last) begin
        j.spill       = spill_buf;
        j.npre++;
        j.resume      = 1'b1;
        pre_cnt++;
        j.nxt_valid   = 1'b1;
        j.nxt_st      = SS_READY;
        j.nxt_at      = t + 2;
        lane_job[l]   = null;
        pre_active    = 1'b0;
        pre_spilling  = 1'b0;
        hit("pre_spill_done");
        if (j.npre == MAXPRE) hit("pre_reach_maxpre");
      end
    endfunction

    // ---------------------------------------------------------- 完成
    local function void on_cpl_pick(rm_evt e);
      rm_job j = slot[e.slot];
      rm_out o;
      if (!guard(j != null && j.st == SS_DONE, "R11_CPL_NOT_DONE",
                 $sformatf("slot %0d 不处于 DONE", e.slot)))
        return;
      if (!guard(cpl_job == null, "R11_CPL_BUSY", "完成引擎忙")) return;
      void'(guard(is_head(j), "R11_CPL_NOT_HEAD", $sformatf("slot %0d 不是 tid 队头", e.slot)));
      foreach (slot[s]) begin
        rm_job k = slot[s];
        if (k == null || k == j || k.st != SS_DONE || !is_head(k)) continue;
        void'(guard(k.seq > j.seq, "R11_CPL_AGE",
                    $sformatf("选 slot %0d，更老的 slot %0d", e.slot, s)));
        hit("cpl_pick_contended");
      end
      cpl_job = j;
      o = new(OUT_EXP_CPL);
      o.tid        = j.tid;
      o.status     = j.status;
      o.has_alt    = j.has_alt;
      o.alt_status = j.alt_status;
      o.nwords     = j.last_nwords;
      o.npre       = j.npre;
      o.cycle      = t;
      out.push_back(o);
      hit("cpl_pick");
    endfunction

    local function void on_cpl_hs(rm_evt e);
      rm_job   j = cpl_job;
      status_e st;
      int      th;
      if (!pred(j != null, "R11_CPL_SPURIOUS", "完成引擎空闲时握手")) return;
      st = j.status;
      if (j.has_alt && e.status === 4'(j.alt_status)) st = j.alt_status;  // 只在模型已给的两值间选
      cpl_cnt++;
      tid_cpl[j.tid]++;
      if (st != ST_OK) begin
        irq_stat[I_ERRJOB] = 1'b1;
        hit("cpl_errjob");
      end
      coal_cnt++;
      th = (coal_th_s == 0) ? 1 : int'(coal_th_s);
      if (coal_cnt >= th) begin
        irq_stat[I_COAL] = 1'b1;
        coal_cnt = 0;
        hit("cpl_coal");
      end
      if (int'(st) >= int'(ST_EXTERR)) begin
        if (elog.size() >= 4) begin
          err_stat[E_ELOG_OVF] = 1'b1;
          hit("elog_ovf");
        end else begin
          elog.push_back({4'(st), j.tid});
          hit("elog_enq");
        end
      end
      if (lv_cur.csr_valid === 1'b1 && lv_cur.csr_write === 1'b1) begin
        if (lv_cur.csr_addr == A_IRQ_STAT) hit("race_w1c_vs_cpl");
        if (lv_cur.csr_addr == A_CPL_CNT)  hit("race_cplcnt_clear_vs_inc");
      end
      slot[j.slot] = null;
      cpl_job      = null;
      hit("cpl");
    endfunction

    local function void on_trc_hs(rm_evt e);
      if (!pred(trc_q.size() != 0, "R12_TRC_SPURIOUS", "跟踪 FIFO 空时握手")) return;
      void'(trc_q.pop_front());
      hit("trc_deq");
    endfunction

    // ---------------------------------------------------------- 拍末
    local function void on_tick_end();
      bit q = ctrl_s[C_QUIESCE];
      bit wr = lv_cur.csr_valid === 1'b1 && lv_cur.csr_write === 1'b1;

      // 排在 CSR 写之后落地的硬件更新：同拍写清零时结果为增量（§12、§21）
      if (trc_drop_inc) begin
        if (trc_drop != 8'hFF) trc_drop++;
        else hit("trc_drop_saturated");
        if (wr && lv_cur.csr_addr == A_TRC_DROP) hit("race_trcdrop_clear_vs_inc");
        trc_drop_inc = 1'b0;
      end
      foreach (kill_cnt_inc[l]) if (kill_cnt_inc[l]) begin
        kill_cnt++;
        kill_cnt_inc[l] = 1'b0;
        if (wr && lv_cur.csr_addr == A_KILL_CNT) hit("race_killcnt_clear_vs_inc");
      end
      foreach (lane_busy_s[l]) if (lane_busy_s[l]) lane_busy[l]++;
      if (starve_inc != 0) begin
        irq_stat[I_STARVE] = 1'b1;
        starve_cnt += starve_inc;
        if (wr && lv_cur.csr_addr == A_IRQ_STAT)   hit("race_w1c_vs_starve");
        if (wr && lv_cur.csr_addr == A_STARVE_CNT) hit("race_starvecnt_clear_vs_inc");
        hit("starve_mark");
        if (starve_inc > 1) hit("starve_multi");
        starve_inc = 0;
      end

      // §24 电源
      for (int p = 0; p < NPERI; p++) begin
        case (pw_st[p])
          P_ON: begin
            pw_cnt[p] = p_demand[p] ? 0 : pw_cnt[p] + 1;
            if (pd_idle_s != 0 && !p_demand[p]) begin
              if (pw_cnt[p] == int'(pd_idle_s)) begin
                pw_st[p] = P_SLEEP;
                hit("pwr_sleep");
              end else if (pw_cnt[p] > int'(pd_idle_s)) pw_may[p] = 1'b1;
            end
          end
          P_SLEEP: begin
            if (p_demand[p]) hit("pwr_demand_in_sleep");
            if (lv_cur.pwr_ack[p] === 1'b0) begin
              pw_st[p] = P_OFF;
              pd_cnt++;
              if (wr && lv_cur.csr_addr == A_PD_CNT) hit("race_pdcnt_clear_vs_inc");
              hit("pwr_off");
            end
          end
          P_OFF: if (p_demand[p]) begin
            pw_st[p] = P_WAKE;
            hit("pwr_wake");
          end
          P_WAKE: if (lv_cur.pwr_ack[p] === 1'b1) begin
            pw_st[p]  = P_ON;
            pw_cnt[p] = 0;
            hit("pwr_on");
          end
          default: ;
        endcase
      end

      // §12 静默
      case (qst)
        Q_RUN: if (q) begin qst = Q_DRAIN; hit("quiesce_enter_drain"); end
        default: begin
          if (!q) begin
            if (qst == Q_DRAIN && drain_ok) hit("race_quiesce0_vs_halt");
            hit(qst == Q_HALT ? "quiesce_exit_halt" : "quiesce_exit_drain");
            qst = Q_RUN;
          end else if (qst == Q_DRAIN && drain_ok) begin
            qst = Q_HALT;
            irq_stat[I_QUIESCED] = 1'b1;
            if (wr && lv_cur.csr_addr == A_IRQ_STAT) hit("race_w1c_vs_quiesced");
            hit("quiesce_halt");
          end
        end
      endcase

      // §5 超时：判定用本拍开始时的 TMO，结果在下一拍输出
      for (int p = 0; p < NPERI; p++) begin
        e_due[p] = 1'b0;
        e_may[p] = 1'b0;
        if (e_st[p] == E_IDLE) begin e_prog[p] = 1'b0; continue; end
        if (e_prog[p]) begin
          e_q[p]    = t;
          e_prog[p] = 1'b0;
        end else if (tmo_s != 0) begin
          longint n = t - e_q[p];
          if (n == tmo_s)     e_due[p] = 1'b1;
          else if (n > tmo_s) e_may[p] = 1'b1;   // Q6：TMO 被改到已过去的值以下
        end
      end

      // §18 限速：写优先，补充和消耗相抵
      begin
        bit rep = 1'b0;
        int nxt = rate_cnt_s + 1;
        if (rate_period_s != 0 && rate_cnt_s == int'(rate_period_s) - 1) begin
          rep = 1'b1;
          nxt = 0;
        end
        if (!period_written) rate_cnt = nxt & 12'hFFF;
        if (!tok_written) begin
          int v = tokens + int'(rep) - tok_con;
          if (rep) hit("rate_replenish");
          if (rep && tok_con != 0) hit("rate_replenish_and_consume");
          tokens = (v > int'(rate_burst_s)) ? int'(rate_burst_s) : v;
        end else if (rep || tok_con != 0) hit("race_rate_write_wins");
        tok_con        = 0;
        tok_written    = 1'b0;
        period_written = 1'b0;
      end
      while (kill_clr.size() != 0) begin
        rm_job kj = kill_clr.pop_front();
        clear_results(kj);
      end

      lv_prev   = lv_cur;
      have_prev = 1'b1;
    endfunction

    // ---------------------------------------------------------- 收尾
    function bit all_idle();
      foreach (slot[s]) if (slot[s] != null) return 1'b0;
      foreach (e_st[p]) if (e_st[p] != E_IDLE || w_job[p] != null) return 1'b0;
      foreach (lane_job[l]) if (!lane_free(l)) return 1'b0;
      return hq.size() == 0 && lq.size() == 0 && !sw_pend && cpl_job == null && !pre_active &&
             trc_q.size() == 0;
    endfunction

    function void final_check(longint c);
      t = c;
      foreach (slot[s])
        if (slot[s] != null)
          void'(live(1'b0, "EOT_JOB_LEFT",
                     $sformatf("slot %0d 的 job 未完成：seq=%0d tid=%0d st=%s pend=%b act=%b wb_pend=%b killed=%0b q=%s",
                               s, slot[s].seq, slot[s].tid, slot[s].st.name(), slot[s].pend,
                               slot[s].act, slot[s].wb_pend, slot[s].killed, qst.name())));
      void'(live(hq.size() == 0 && lq.size() == 0, "EOT_CQ_LEFT", "命令队列非空"));
      void'(live(!sw_pend, "EOT_SW_PEND", "软件命令未入队"));
      void'(live(lv_prev.hcmd_valid !== 1'b1, "EOT_HCMD_STUCK", "硬件命令一直没有被接受"));
      void'(live(cpl_job == null, "EOT_CPL_PENDING", "完成引擎未空闲"));
      void'(live(!pre_active, "EOT_PRE_ACTIVE", "抢占未结束"));
      void'(live(trc_q.size() == 0, "EOT_TRC_LEFT", "跟踪 FIFO 未排空"));
      foreach (e_st[p]) begin
        void'(live(e_st[p] == E_IDLE, "EOT_EXT_BUSY", $sformatf("周边 %0d 提取引擎未空闲", p)));
        void'(live(w_job[p] == null, "EOT_WB_BUSY", $sformatf("周边 %0d 写回引擎未空闲", p)));
      end
      foreach (lane_job[l])
        void'(live(lane_free(l), "EOT_LANE_BUSY",
                   $sformatf("lane %0d 未空闲：job=%0d pre_req=%0b run_tmo=%0d",
                             l, lane_job[l] == null ? -1 : lane_job[l].slot, pre_req_pend[l], run_tmo)));
    endfunction

    // 所有分支先登记为 0，这样 [RM_HIT] 能显示出没走到的分支
    local function void init_hits();
      string names[] = '{
        "abort", "abort_in_extract_drain", "abort_in_extract_idle", "abort_in_extract_tail",
        "abort_in_preempt", "abort_in_ready", "abort_in_writeback", "abort_no_effect",
        "adm_badcmd", "adm_barrier", "adm_block_no_slot", "adm_block_quiesce", "adm_extract",
        "adm_fallback_hq", "adm_hq", "adm_hq_lq_waiting", "adm_lq", "adm_reject",
        "adm_rsv_block_lq", "adm_same_tid_queued", "adm_streak_force_lq", "adm_streak_over4",
        "cpl", "cpl_coal", "cpl_errjob", "cpl_pick", "cpl_pick_contended",
        "csr_rd", "csr_unmapped_rd", "csr_unmapped_wr", "csr_wr", "csr_wr_ro",
        "dbg_empty", "dbg_word", "dbg_word_flipped",
        "disp_done", "disp_gap", "ecc_double_uncorrected", "ecc_single_corrected",
        "elog_enq", "elog_ovf", "elog_pop", "elog_pop_empty",
        "enq_both_src", "enq_hw", "enq_hw_queue_full", "enq_sw", "enq_sw_queue_full",
        "enq_to_hq", "enq_to_lq",
        "exec_done_with_pre_req", "exec_err", "exec_err_results_dropped", "exec_ok_done",
        "exec_to_writeback", "exec_unexp_dispatch", "exec_unexp_idle", "exec_unexp_pre_wait",
        "exec_unexp_preempt",
        "ext_ack", "ext_block_barrier", "ext_block_dep", "ext_block_not_head", "ext_pick",
        "ext_pick_contended",
        "finish_aborted", "finish_error", "finish_ready",
        "inj_arm_double", "inj_arm_single", "inj_consumed_double", "inj_consumed_single",
        "inj_lost_to_retry", "inj_rearm",
        "kill",
        "pre_ack_ok", "pre_block_exec_done", "pre_block_killed", "pre_block_maxpre", "pre_nack",
        "pre_pick", "pre_pick_aged", "pre_reach_maxpre", "pre_spill_done",
        "quiesce_enter_drain", "quiesce_exit_drain", "quiesce_exit_halt", "quiesce_halt",
        "race_abort_vs_adm", "race_abort_vs_cancel", "race_abort_vs_ext_pick",
        "race_abort_vs_sch_pick", "race_cplcnt_clear_vs_inc", "race_exec_vs_pre_ack",
        "race_kill_vs_pre_pick", "race_killcnt_clear_vs_inc", "race_quiesce0_vs_halt",
        "race_rate_write_wins", "race_trcdrop_clear_vs_inc", "race_w1c_vs_cpl",
        "race_w1c_vs_quiesced",
        "rate_replenish", "rate_replenish_and_consume",
        "res_bad_peri", "res_overflow", "res_pkt_truncated", "res_store", "results_cleared", "reset",
        "retry_first", "retry_second_fail",
        "rsp_err_no_retry", "rsp_ignored_abort", "rsp_last_ignored_abort", "rsp_overflow_pkt",
        "rsp_overflow_word",
        "sch_block_no_token", "sch_block_not_head", "sch_block_pause", "sch_block_quiesce",
        "sch_cand_aged", "sch_pick", "sch_pick_aged", "sch_pick_contended", "sch_pick_crc",
        "sch_pick_resume",
        "spill_overflow", "sw_accept", "sw_drop",
        "tmo_in_abort_drain", "tmo_in_req", "tmo_in_rsp", "tmo_lowered_cancel",
        "trc_deq", "trc_drop", "trc_drop_saturated", "trc_enq", "trc_full_with_deq",
        "wb_err", "wb_gap", "wb_job_done", "wb_pick", "wb_pick_contended", "wb_seg_done",
        "cancel_csr", "cancel_free_slot", "ext_wait_power", "wb_wait_power",
        "kill_after_restart", "kill_final", "kill_restart", "pre_block_lane_dis",
        "pwr_demand_in_sleep", "pwr_may_sleep", "pwr_off", "pwr_on", "pwr_sleep", "pwr_wake",
        "race_cancel_vs_abort", "race_pdcnt_clear_vs_inc", "race_starvecnt_clear_vs_inc",
        "race_w1c_vs_starve", "sch_block_lane_dis", "slot_restart_tail_rd", "starve_mark",
        "starve_multi"
      };
      foreach (names[i]) hits[names[i]] = 0;
    endfunction
  endclass
endpackage
