// UVM 外壳：monitor → aligner → rm_comp → scoreboard，加环境模型和随机激励。
// 真实环境里每个接口一个 agent；这里合并成单个 monitor 和单个激励组件。
package ctxsw_hub_env_pkg;
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import ctxsw_hub_pkg::*;
  import ctxsw_hub_rm_pkg::*;

  // ------------------------------------------------------------ monitor：引脚 → 带拍号事件
  class ctxsw_hub_monitor extends uvm_component;
    `uvm_component_utils(ctxsw_hub_monitor)
    uvm_analysis_port #(rm_evt) ap;
    virtual ctxsw_hub_if vif;
    longint cyc;

    function new(string name, uvm_component parent);
      super.new(name, parent);
      ap = new("ap", this);
    endfunction

    function void build_phase(uvm_phase phase);
      if (!uvm_config_db#(virtual ctxsw_hub_if)::get(this, "", "vif", vif))
        `uvm_fatal("NOVIF", "ctxsw_hub_if 未配置")
    endfunction

    task run_phase(uvm_phase phase);
      forever @(posedge vif.clk) begin
        lv_t   lv;
        rm_evt q[$];
        cyc++;
        lv = sample();
        if (vif.rst_n !== 1'b1) begin
          rm_evt e = new(EV_RESET, cyc);
          e.lv = lv;
          ap.write(e);
        end else begin
          rm_build_events(lv, cyc, q);
          foreach (q[i]) ap.write(q[i]);
        end
      end
    endtask

    local function lv_t sample();
      lv_t v;
      v.rst_n = vif.rst_n;
      v.hcmd_valid = vif.hcmd_valid; v.hcmd_ready = vif.hcmd_ready; v.hcmd_tid = vif.hcmd_tid;
      v.hcmd_prio = vif.hcmd_prio; v.hcmd_pmask = vif.hcmd_pmask; v.hcmd_lmask = vif.hcmd_lmask;
      v.hcmd_bar = vif.hcmd_bar;
      v.abort_valid = vif.abort_valid; v.abort_tid = vif.abort_tid; v.ctrl_pause = vif.ctrl_pause;
      v.csr_valid = vif.csr_valid; v.csr_ready = vif.csr_ready; v.csr_write = vif.csr_write;
      v.csr_addr = vif.csr_addr; v.csr_wdata = vif.csr_wdata; v.csr_rvalid = vif.csr_rvalid;
      v.csr_rdata = vif.csr_rdata; v.irq = vif.irq;
      v.ext_req = vif.ext_req; v.ext_ack = vif.ext_ack; v.ext_cancel = vif.ext_cancel;
      v.rsp_valid = vif.rsp_valid; v.rsp_ready = vif.rsp_ready; v.rsp_last = vif.rsp_last;
      v.rsp_err = vif.rsp_err;
      v.wb_valid = vif.wb_valid; v.wb_ready = vif.wb_ready; v.wb_last = vif.wb_last;
      v.wb_err = vif.wb_err; v.pwr_req = vif.pwr_req; v.pwr_ack = vif.pwr_ack;
      for (int p = 0; p < NPERI; p++) begin
        v.ext_tid[p] = vif.ext_tid[p]; v.rsp_data[p] = vif.rsp_data[p];
        v.wb_tid[p] = vif.wb_tid[p]; v.wb_data[p] = vif.wb_data[p];
        v.prb_ext_slot[p] = vif.prb_ext_slot[p]; v.prb_wb_slot[p] = vif.prb_wb_slot[p];
      end
      v.disp_valid = vif.disp_valid; v.disp_ready = vif.disp_ready; v.disp_hdr = vif.disp_hdr;
      v.disp_last = vif.disp_last; v.disp_crc = vif.disp_crc;
      v.exec_done = vif.exec_done; v.exec_err = vif.exec_err;
      v.res_valid = vif.res_valid; v.res_ready = vif.res_ready; v.res_last = vif.res_last;
      v.kill_req = vif.kill_req; v.kill_ack = vif.kill_ack;
      v.pre_req = vif.pre_req; v.pre_ack = vif.pre_ack; v.pre_nack = vif.pre_nack;
      v.spill_valid = vif.spill_valid; v.spill_ready = vif.spill_ready;
      v.spill_last = vif.spill_last;
      for (int l = 0; l < NLANE; l++) begin
        v.disp_data[l] = vif.disp_data[l]; v.res_peri[l] = vif.res_peri[l];
        v.res_data[l] = vif.res_data[l]; v.spill_data[l] = vif.spill_data[l];
      end
      v.cpl_valid = vif.cpl_valid; v.cpl_ready = vif.cpl_ready; v.cpl_tid = vif.cpl_tid;
      v.cpl_status = vif.cpl_status; v.cpl_nwords = vif.cpl_nwords; v.cpl_npre = vif.cpl_npre;
      v.trc_valid = vif.trc_valid; v.trc_ready = vif.trc_ready; v.trc_tid = vif.trc_tid;
      v.trc_lane = vif.trc_lane; v.trc_resume = vif.trc_resume;
      v.prb_cq_enq = vif.prb_cq_enq; v.prb_cq_src = vif.prb_cq_src;
      v.prb_adm_valid = vif.prb_adm_valid; v.prb_adm_slot = vif.prb_adm_slot;
      v.prb_adm_q = vif.prb_adm_q; v.prb_ext_pick = vif.prb_ext_pick;
      v.prb_wb_pick = vif.prb_wb_pick; v.prb_sch_pick = vif.prb_sch_pick;
      v.prb_sch_slot = vif.prb_sch_slot; v.prb_sch_lane = vif.prb_sch_lane;
      v.prb_pre_pick = vif.prb_pre_pick; v.prb_pre_lane = vif.prb_pre_lane;
      v.prb_cpl_pick = vif.prb_cpl_pick; v.prb_cpl_slot = vif.prb_cpl_slot;
      return v;
    endfunction
  endclass

  // ------------------------------------------------------------ aligner：按拍分桶、同拍定序
  class ctxsw_hub_aligner extends uvm_subscriber #(rm_evt);
    `uvm_component_utils(ctxsw_hub_aligner)
    uvm_analysis_port #(rm_evt) ap;
    rm_evt bucket[$];
    bit    no_sort;

    function new(string name, uvm_component parent);
      super.new(name, parent);
      ap = new("ap", this);
    endfunction

    function void build_phase(uvm_phase phase);
      no_sort = $test$plusargs("RM_NO_SORT");   // 负向实验用
    endfunction

    function void write(rm_evt t);
      bucket.push_back(t);
      if (t.kind != EV_TICK_END && t.kind != EV_RESET) return;
      if (!no_sort) bucket.sort(x) with (int'(x.kind) * 256 + x.idx);   // 同类事件按序号升序（§15）
      foreach (bucket[i]) ap.write(bucket[i]);
      bucket.delete();
    endfunction
  endclass

  // ------------------------------------------------------------ scoreboard：只排队和比较
  class ctxsw_hub_scb extends uvm_component;
    `uvm_component_utils(ctxsw_hub_scb)
    beat_t    exp_disp[NLANE][$];
    wb_beat_t exp_wb[NPERI][$];
    rm_out    exp_cpl[$], exp_trc[$], exp_csr[$];
    int       n_cpl, n_disp;
    int       viol[string];
    int unsigned MAX_PER_RULE = 30;     // 每条规则最多打印的条数，总数在 [RM_VIOL] 里

    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction

    function void fail(string rule, string msg);
      if (!viol.exists(rule)) viol[rule] = 0;
      viol[rule]++;
      if (viol[rule] <= int'(MAX_PER_RULE)) `uvm_error(rule, msg)
    endfunction

    function void flush();
      foreach (exp_disp[l]) exp_disp[l].delete();
      foreach (exp_wb[p])   exp_wb[p].delete();
      exp_cpl.delete(); exp_trc.delete(); exp_csr.delete();
    endfunction

    function void add(rm_out o);
      case (o.kind)
        OUT_EXP_DISP: begin
          if (exp_disp[o.idx].size() != 0)
            fail("SCB_DISP_TRUNC", $sformatf("lane %0d 上一次派发还差 %0d 拍", o.idx, exp_disp[o.idx].size()));
          exp_disp[o.idx] = o.beats;
          n_disp++;
        end
        OUT_EXP_WB: begin
          if (exp_wb[o.idx].size() != 0)
            fail("SCB_WB_TRUNC", $sformatf("周边 %0d 上一次写回还差 %0d 拍", o.idx, exp_wb[o.idx].size()));
          exp_wb[o.idx] = o.wb_beats;
        end
        OUT_EXP_CPL: exp_cpl.push_back(o);
        OUT_EXP_TRC: exp_trc.push_back(o);
        OUT_EXP_CSR: exp_csr.push_back(o);
        default: ;
      endcase
    endfunction

    function void act_disp(rm_evt e);
      beat_t x;
      int    l = e.idx;
      if (exp_disp[l].size() == 0) begin
        fail("SCB_DISP_EXTRA", $sformatf("cycle %0d lane %0d 未预期的派发拍", e.cycle, l));
        return;
      end
      x = exp_disp[l].pop_front();
      if (e.data !== x.data)
        fail(x.crc ? "SCB_DISP_CRC" : x.hdr ? "SCB_DISP_HDR" : "SCB_DISP_DATA",
             $sformatf("cycle %0d lane %0d 数据 %h 期望 %h", e.cycle, l, e.data, x.data));
      if (e.hdr !== x.hdr)
        fail("SCB_DISP_HDR_FLAG", $sformatf("cycle %0d lane %0d disp_hdr=%b", e.cycle, l, e.hdr));
      if (e.crc !== x.crc)
        fail("SCB_DISP_CRC_FLAG", $sformatf("cycle %0d lane %0d disp_crc=%b", e.cycle, l, e.crc));
      if (e.last !== x.last)
        fail("SCB_DISP_LAST", $sformatf("cycle %0d lane %0d disp_last=%b", e.cycle, l, e.last));
    endfunction

    function void act_wb(rm_evt e);
      wb_beat_t x;
      int       p = e.idx;
      if (exp_wb[p].size() == 0) begin
        fail("SCB_WB_EXTRA", $sformatf("cycle %0d 周边 %0d 未预期的写回拍", e.cycle, p));
        return;
      end
      x = exp_wb[p].pop_front();
      if (e.data !== x.data)
        fail("SCB_WB_DATA", $sformatf("cycle %0d 周边 %0d 数据 %h 期望 %h", e.cycle, p, e.data, x.data));
      if (e.tid !== x.tid)
        fail("SCB_WB_TID", $sformatf("cycle %0d 周边 %0d tid %0d 期望 %0d", e.cycle, p, e.tid, x.tid));
      if (e.last !== x.last)
        fail("SCB_WB_LAST", $sformatf("cycle %0d 周边 %0d wb_last=%b", e.cycle, p, e.last));
    endfunction

    function void act_cpl(rm_evt e);
      rm_out x;
      n_cpl++;
      if (exp_cpl.size() == 0) begin
        fail("SCB_CPL_EXTRA", $sformatf("cycle %0d 未预期的完成", e.cycle));
        return;
      end
      x = exp_cpl.pop_front();
      if (e.tid !== x.tid)
        fail("SCB_CPL_TID", $sformatf("cycle %0d tid %0d 期望 %0d", e.cycle, e.tid, x.tid));
      if (e.status !== 4'(x.status) && !(x.has_alt && e.status === 4'(x.alt_status)))
        fail("SCB_CPL_STATUS", $sformatf("cycle %0d tid %0d status %0d 期望 %s",
                                         e.cycle, x.tid, e.status, x.status.name()));
      if (e.nwords !== NW_W'(x.nwords))
        fail("SCB_CPL_NWORDS", $sformatf("cycle %0d tid %0d nwords %0d 期望 %0d",
                                         e.cycle, x.tid, e.nwords, x.nwords));
      if (e.npre !== NPRE_W'(x.npre))
        fail("SCB_CPL_NPRE", $sformatf("cycle %0d tid %0d npre %0d 期望 %0d",
                                       e.cycle, x.tid, e.npre, x.npre));
    endfunction

    function void act_trc(rm_evt e);
      rm_out x;
      if (exp_trc.size() == 0) begin
        fail("SCB_TRC_EXTRA", $sformatf("cycle %0d 未预期的跟踪事件", e.cycle));
        return;
      end
      x = exp_trc.pop_front();
      if (e.tid !== x.tid || e.trc_lane !== LANE_W'(x.trc_lane) || e.trc_resume !== x.trc_resume)
        fail("SCB_TRC_PAYLOAD", $sformatf("cycle %0d tid/lane/resume=%0d/%0d/%0d 期望 %0d/%0d/%0d",
             e.cycle, e.tid, e.trc_lane, e.trc_resume, x.tid, x.trc_lane, x.trc_resume));
    endfunction

    function void act_csr(rm_evt e);
      rm_out x;
      if (exp_csr.size() == 0) return;   // R12_CSR_RVALID 已报
      x = exp_csr.pop_front();
      if ((e.data & x.mask) !== (x.data & x.mask))
        fail("SCB_CSR_RDATA", $sformatf("cycle %0d 地址 0x%02h 读 %h 期望 %h 掩码 %h",
                                        e.cycle, x.addr, e.data, x.data, x.mask));
    endfunction

    function void check_phase(uvm_phase phase);
      foreach (exp_disp[l])
        if (exp_disp[l].size() != 0)
          fail("SCB_DISP_TRUNC", $sformatf("结束时 lane %0d 还差 %0d 拍派发", l, exp_disp[l].size()));
      foreach (exp_wb[p])
        if (exp_wb[p].size() != 0)
          fail("SCB_WB_TRUNC", $sformatf("结束时周边 %0d 还差 %0d 拍写回", p, exp_wb[p].size()));
      if (exp_cpl.size() != 0) fail("SCB_CPL_LEFT", $sformatf("结束时还差 %0d 个完成", exp_cpl.size()));
      if (exp_trc.size() != 0) fail("SCB_TRC_LEFT", $sformatf("结束时还差 %0d 个跟踪事件", exp_trc.size()));
    endfunction
  endclass

  // ------------------------------------------------------------ rm_comp：驱动模型并分发结果
  // 关键约束：先 step，后比较，保证期望先于实际到达 scoreboard。
  class ctxsw_hub_rm_comp extends uvm_subscriber #(rm_evt);
    `uvm_component_utils(ctxsw_hub_rm_comp)
    ctxsw_hub_rm_core core;
    ctxsw_hub_scb     scb;
    bit               no_guard;
    int               suppressed;
    longint           last_cycle;

    function new(string name, uvm_component parent);
      super.new(name, parent);
      core = new();
    endfunction

    function void build_phase(uvm_phase phase);
      no_guard = $test$plusargs("RM_NO_GUARD");
    endfunction

    function void write(rm_evt t);
      last_cycle = t.cycle;
      if (t.kind == EV_RESET) scb.flush();
      core.step(t);
      drain();
      case (t.kind)
        EV_DISP_BEAT: scb.act_disp(t);
        EV_WB_HS:     scb.act_wb(t);
        EV_CPL_HS:    scb.act_cpl(t);
        EV_TRC_HS:    scb.act_trc(t);
        EV_CSR_RSP:   scb.act_csr(t);
        default: ;
      endcase
    endfunction

    function void drain();
      while (core.out.size() != 0) begin
        rm_out o = core.out.pop_front();
        if (o.kind != OUT_VIOL) scb.add(o);
        else if (no_guard && o.cls == CLS_GUARD) suppressed++;
        else scb.fail(o.rule, $sformatf("cycle %0d: %s", o.cycle, o.msg));
      end
    endfunction

    function void check_phase(uvm_phase phase);
      core.final_check(last_cycle);
      drain();
    endfunction

    function void report_phase(uvm_phase phase);
      string k;
      `uvm_info("RM_SUMMARY", $sformatf("cpl=%0d disp=%0d suppressed_guard=%0d",
                scb.n_cpl, scb.n_disp, suppressed), UVM_NONE)
      if (core.hits.first(k))
        do `uvm_info("RM_HIT", $sformatf("%s=%0d", k, core.hits[k]), UVM_NONE)
        while (core.hits.next(k));
      if (scb.viol.first(k))
        do `uvm_info("RM_VIOL", $sformatf("%s=%0d", k, scb.viol[k]), UVM_NONE)
        while (scb.viol.next(k));
    endfunction
  endclass

  // ------------------------------------------------------------ 环境模型和随机激励（逐拍）
  // 每次 posedge 读第 c 拍的电平，决定第 c+1 拍的输入，全部用 NBA。
  // 上下游模型遵守 §14、§22、§29；故意违约的行为只能由 +STIM_UNEXP_ALL 打开。
  // 规格未定的同拍组合默认避开，+STIM_AMBIG 打开（见 SPEC_QUESTIONS.md）。
  class ctxsw_hub_stim extends uvm_component;
    `uvm_component_utils(ctxsw_hub_stim)
    virtual ctxsw_hub_if vif;
    ctxsw_hub_rm_core    core_h;      // 只用来避开歧义，激励不靠它决定行为
    bit stim_stop, stop_done;
    int reset_at = -1;
    int cyc;
    bit allow_ambig, unexp_all;

    // 百分比和范围旋钮，每个 episode 重新取值
    int hcmd_pct, sw_pct, ntid, bad_pct, hi_pct, bar_pct, one_lane_pct;
    int abort_pct, pause_pct, ack_max, rsp_pct, err_pct, ovf_pct, hole_pct;
    int disp_rdy, cpl_rdy, trc_rdy, wb_rdy, wb_err_pct;
    int exec_max, exec_err_pct, hang_pct, unexp_pct;
    int res_pkt_pct, res_pct, res_long_pct;
    int pre_ack_max, nack_race_pct, spill_pct, spill_long_pct;
    int kill_ack_max, pwr_dly_max;
    int csr_pct, csr_race_pct, inj_pct, wr_pct, hammer_pct, dbg_pct;
    bit keep_ctrl;
    logic [CAW-1:0] hammer_addr;
    int ep_left;

    typedef struct { bit wr; logic [CAW-1:0] addr; logic [DW-1:0] data; } csr_op_t;
    csr_op_t csr_q[$];
    bit [5:0]  ctrl_sh;
    int        tmo_sh, rtmo_sh, q_left, inj_cool, burst_sh, period_sh, rate_cnt_sh;
    bit        rate_zero_next, inj_mode, inj_mode_valid, dep_desc, dbg_read_next;

    // 周边模型
    typedef enum int {PI_IDLE, PI_REQ, PI_RSP} pst_e;
    pst_e pst[NPERI];
    int   ackd[NPERI], stall[NPERI], rem[NPERI], pwr_dly[NPERI];

    // 下游模型
    typedef enum int {L_IDLE, L_DISP, L_RUN, L_SPILL, L_KILL} lst_e;
    typedef struct { int p; int len; } res_pkt_t;
    lst_e ls[NLANE];
    int   timer[NLANE], run_age[NLANE], pre_dly[NLANE], spill_left[NLANE], kill_dly[NLANE];
    int   res_left[NLANE], res_p[NLANE];
    bit   pre_wait[NLANE];
    res_pkt_t res_plan[NLANE][$];

    // 本拍驱动结果，给 CSR 竞争用
    bit any_rsp_n, spill_last_n, exec_spur_n, cpl_hs_n, res_open_n;

    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction

    function void build_phase(uvm_phase phase);
      if (!uvm_config_db#(virtual ctxsw_hub_if)::get(this, "", "vif", vif))
        `uvm_fatal("NOVIF", "ctxsw_hub_if 未配置")
      void'($value$plusargs("RESET_AT=%d", reset_at));
      allow_ambig = $test$plusargs("STIM_AMBIG");
      unexp_all   = $test$plusargs("STIM_UNEXP_ALL");
    endfunction

    local function bit pct(int n);
      return $urandom_range(99) < n;
    endfunction

    local function int rnd(int lo, int hi);
      return (hi <= lo) ? lo : $urandom_range(hi, lo);
    endfunction

    local function void push_wr(logic [CAW-1:0] a, logic [DW-1:0] d);
      csr_op_t o;
      o.wr = 1'b1; o.addr = a; o.data = d;
      csr_q.push_back(o);
    endfunction

    local function void clear_inputs();
      vif.hcmd_valid <= 0; vif.hcmd_tid <= '0; vif.hcmd_prio <= '0; vif.hcmd_pmask <= '0;
      vif.hcmd_lmask <= '0; vif.hcmd_bar <= 0;
      vif.abort_valid <= 0; vif.abort_tid <= '0; vif.ctrl_pause <= 0;
      vif.csr_valid <= 0; vif.csr_write <= 0; vif.csr_addr <= '0; vif.csr_wdata <= '0;
      vif.ext_ack <= '0; vif.rsp_valid <= '0; vif.rsp_last <= '0; vif.rsp_err <= '0;
      vif.disp_ready <= '0; vif.exec_done <= '0; vif.exec_err <= '0;
      vif.res_valid <= '0; vif.res_last <= '0;
      vif.wb_ready <= '0; vif.wb_err <= '0; vif.kill_ack <= '0; vif.pwr_ack <= '1;
      vif.pre_ack <= '0; vif.pre_nack <= '0; vif.spill_valid <= '0; vif.spill_last <= '0;
      vif.cpl_ready <= 0; vif.trc_ready <= 0;
      foreach (vif.rsp_data[p]) vif.rsp_data[p] <= '0;
      foreach (vif.spill_data[l]) begin
        vif.spill_data[l] <= '0; vif.res_data[l] <= '0; vif.res_peri[l] <= '0;
      end
      foreach (pst[p]) begin
        pst[p] = PI_IDLE; ackd[p] = 0; stall[p] = 0; rem[p] = 0; pwr_dly[p] = 0;
      end
      foreach (ls[l]) begin
        ls[l] = L_IDLE; timer[l] = 0; run_age[l] = 0; pre_dly[l] = 0; spill_left[l] = 0;
        kill_dly[l] = 0; res_left[l] = 0; res_p[l] = 0; pre_wait[l] = 0; res_plan[l].delete();
      end
      csr_q.delete();
      ctrl_sh = 0; tmo_sh = 0; rtmo_sh = 0; q_left = 0; inj_cool = 0; burst_sh = 0;
      period_sh = 0; rate_cnt_sh = 0; rate_zero_next = 0; inj_mode_valid = 0; dep_desc = 0;
      dbg_read_next = 0; ep_left = 0; stop_done = 0;
    endfunction

    // ---------------------------------------------------------- episode：场景权重
    local function void new_profile();
      int prof = $urandom_range(15);
      bit quiesce = ctrl_sh[C_QUIESCE];
      int tmo_v, rtmo_v, age_v, starve_v, pd_v, burst_v, period_v, rsv_v, lane_v;
      // 基线
      dbg_pct = 0; keep_ctrl = 0;
      hcmd_pct = 25; sw_pct = 5; ntid = 6; bad_pct = 3; hi_pct = 40; bar_pct = 5; one_lane_pct = 30;
      abort_pct = 1; pause_pct = 2; ack_max = 4; rsp_pct = 85; err_pct = 2; ovf_pct = 3; hole_pct = 2;
      disp_rdy = 80; cpl_rdy = 70; trc_rdy = 70; wb_rdy = 75; wb_err_pct = 8;
      exec_max = 20; exec_err_pct = 4; hang_pct = 2; unexp_pct = 1;
      res_pkt_pct = 25; res_pct = 80; res_long_pct = 6;
      pre_ack_max = 4; nack_race_pct = 25; spill_pct = 80; spill_long_pct = 10;
      kill_ack_max = 6; pwr_dly_max = 4;
      csr_pct = 25; csr_race_pct = 20; inj_pct = 3; wr_pct = 45;
      // 同一寄存器连续写，打写清零/W1C 与硬件置位同拍
      begin
        logic [CAW-1:0] h[] = '{A_IRQ_STAT, A_ERR_STAT, A_CPL_CNT, A_PRE_CNT, A_TRC_DROP, A_KILL_CNT,
                                A_STARVE_CNT, A_PD_CNT, A_ECC_CE_CNT, A_RES_WORDS, A_WB_WORDS,
                                A_TMO_CNT, A_RETRY_CNT, A_RATE_BURST};
        hammer_addr = h[$urandom_range(h.size() - 1)];
        hammer_pct  = pct(35) ? 30 : 0;
      end
      ctrl_sh = 0;
      ctrl_sh[C_RETRY_EN] = pct(50); ctrl_sh[C_PREEMPT_EN] = pct(70); ctrl_sh[C_TRC_EN] = pct(50);
      ctrl_sh[C_CRC_EN] = pct(50); ctrl_sh[C_RESTART_EN] = pct(50); ctrl_sh[C_QUIESCE] = quiesce;
      tmo_v = pct(50) ? 0 : rnd(10, 60);
      rtmo_v = pct(70) ? 0 : rnd(20, 90);
      age_v = pct(60) ? 0 : rnd(2, 30);
      starve_v = pct(60) ? 0 : rnd(5, 60);
      pd_v = pct(50) ? 0 : rnd(1, 20);
      burst_v = pct(70) ? 0 : rnd(1, 4);
      period_v = pct(30) ? 0 : rnd(1, 30);
      rsv_v = pct(60) ? 0 : rnd(1, 3);
      lane_v = pct(85) ? 3 : rnd(1, 2);
      case (prof)
        0: ;                                                                  // 均衡
        1: begin hcmd_pct = 90; sw_pct = 30; exec_max = 60; cpl_rdy = 25; end // CQ 满、slot 满
        2: begin ntid = 2; hcmd_pct = 50; end                                 // 同 tid 排队
        3: begin err_pct = 25; ctrl_sh[C_RETRY_EN] = 1; ovf_pct = 8; end      // 重试和二次失败
        4: begin tmo_v = rnd(1, 12); hole_pct = 35; abort_pct = 5; end        // 超时，含 abort 排空中
        5: begin abort_pct = 18; ntid = 2; hcmd_pct = 55; end                 // abort 风暴
        6: begin                                                              // 抢占
          ctrl_sh[C_PREEMPT_EN] = 1; exec_max = 90; hi_pct = 50; one_lane_pct = 10;
          hcmd_pct = 40; rtmo_v = 0; burst_v = 0; lane_v = 3; ntid = 8;
          spill_long_pct = 30; keep_ctrl = 1;
        end
        7: begin inj_pct = 40; csr_pct = 40; ctrl_sh[C_CRC_EN] = pct(70); dbg_pct = 40; end // ECC 和 CRC
        8: begin                                                              // 静默
          q_left = rnd(80, 400); ctrl_sh[C_QUIESCE] = 1; ntid = 8; hcmd_pct = 5; sw_pct = 0;
          abort_pct = 5;
          hammer_addr = A_IRQ_STAT; hammer_pct = pct(50) ? 30 : 0;
        end
        9: begin                                                              // 跟踪丢弃
          ctrl_sh[C_TRC_EN] = 1; trc_rdy = 3; hcmd_pct = 50; exec_max = 6; keep_ctrl = 1;
          hammer_addr = A_TRC_DROP; hammer_pct = pct(50) ? 30 : 0;
        end
        10: begin csr_pct = 85; wr_pct = 55; csr_race_pct = 50; end           // CSR 轰炸
        11: begin res_pkt_pct = 70; res_long_pct = 20; wb_rdy = 30; end       // 写回
        12: begin                                                             // 看门狗和重启
          rtmo_v = rnd(3, 25); hang_pct = 50; ctrl_sh[C_RESTART_EN] = pct(70);
          kill_ack_max = 15; res_pkt_pct = 40; keep_ctrl = pct(50);
          hammer_addr = A_KILL_CNT; hammer_pct = pct(50) ? 40 : 0;
        end
        13: begin
          burst_v = rnd(1, 3); period_v = rnd(1, 8); age_v = rnd(2, 10); starve_v = rnd(4, 20);
          hcmd_pct = 60; hammer_addr = pct(50) ? A_STARVE_CNT : A_IRQ_STAT;
          hammer_pct = pct(60) ? 40 : 0;
        end
        14: begin pd_v = rnd(1, 6); pwr_dly_max = 15; hcmd_pct = 8; sw_pct = 2; end // 电源
        15: begin rsv_v = rnd(1, 7); hcmd_pct = 70; hi_pct = 50; bar_pct = 20; end  // RSV 和 barrier
        default: ;
      endcase
      ep_left = rnd(200, 600);
      push_wr(A_CTRL, ctrl_sh);
      push_wr(A_TMO, tmo_v);
      push_wr(A_RUN_TMO, rtmo_v);
      push_wr(A_AGE_TH, age_v);
      push_wr(A_STARVE_TH, starve_v);
      push_wr(A_PD_IDLE, pd_v);
      push_wr(A_RSV, rsv_v);
      push_wr(A_LANE_EN, lane_v);
      if (pct(30)) begin           // DEP 换方向：先清零，保证任一时刻无环（§15）
        dep_desc = pct(50);
        for (int p = 0; p < NPERI; p++) push_wr(A_DEP0 + p, 0);
        for (int p = 0; p < NPERI; p++) begin
          logic [3:0] m = $urandom();
          logic [3:0] lower = (4'b0001 << p) - 4'b0001;
          push_wr(A_DEP0 + p, m & (dep_desc ? ~(lower | (4'b0001 << p)) : lower));
        end
      end
      // RATE_PERIOD 和 RATE_BURST 由 drive_csr 处理避让，这里只把新值排队
      if (pct(50)) begin
        csr_op_t o;
        o.wr = 1; o.addr = A_RATE_PERIOD; o.data = period_v; csr_q.push_back(o);
        o.addr = A_RATE_BURST; o.data = burst_v; csr_q.push_back(o);
      end
    endfunction

    // ---------------------------------------------------------- 主循环
    task run_phase(uvm_phase phase);
      vif.rst_n <= 0;
      clear_inputs();
      repeat (5) @(posedge vif.clk);
      vif.rst_n <= 1;
      forever begin
        @(posedge vif.clk);
        cyc++;
        if (cyc == reset_at) begin
          vif.rst_n <= 0;
          clear_inputs();
          repeat (3) @(posedge vif.clk);
          vif.rst_n <= 1;
          continue;
        end
        if (stim_stop && !stop_done) begin
          // 收尾：解除一切会让 job 永远等待的配置
          csr_q.delete();
          ctrl_sh[C_QUIESCE] = 0; q_left = 0;
          push_wr(A_CTRL, ctrl_sh);
          push_wr(A_RATE_BURST, 0);
          push_wr(A_RSV, 0);
          push_wr(A_LANE_EN, 3);
          stop_done = 1;
        end
        if (!stim_stop && ep_left == 0) new_profile();
        if (ep_left > 0) ep_left--;
        any_rsp_n = 0; spill_last_n = 0; exec_spur_n = 0; res_open_n = 0;
        drive_hcmd();
        drive_ctrl();
        for (int p = 0; p < NPERI; p++) begin
          drive_peri(p);
          drive_wb_pwr(p);
        end
        for (int l = 0; l < NLANE; l++) drive_lane(l);
        drive_ready();
        drive_csr();
      end
    endtask

    local function void gen_cmd(output logic [TID_W-1:0] tid, output logic [1:0] prio,
                                output logic [NPERI-1:0] pmask, output logic [NLANE-1:0] lmask,
                                output logic bar);
      tid   = TID_W'($urandom_range(ntid - 1));
      prio  = pct(hi_pct) ? 2'($urandom_range(3, 2)) : 2'($urandom_range(1));
      pmask = NPERI'($urandom_range(15, 1));
      lmask = pct(one_lane_pct) ? NLANE'($urandom_range(2, 1)) : 2'b11;
      bar   = pct(bar_pct);
      if (pct(bad_pct)) begin
        if (pct(50)) pmask = '0; else lmask = '0;
      end
    endfunction

    local function void drive_hcmd();
      logic [TID_W-1:0] tid; logic [1:0] prio; logic [NPERI-1:0] pm; logic [NLANE-1:0] lm; logic bar;
      if (vif.hcmd_valid === 1'b1 && vif.hcmd_ready !== 1'b1) return;  // 保持
      gen_cmd(tid, prio, pm, lm, bar);
      vif.hcmd_valid <= !stim_stop && pct(hcmd_pct);
      vif.hcmd_tid   <= tid;
      vif.hcmd_prio  <= prio;
      vif.hcmd_pmask <= pm;
      vif.hcmd_lmask <= lm;
      vif.hcmd_bar   <= bar;
    endfunction

    local function void drive_ctrl();
      vif.abort_valid <= !stim_stop && pct(abort_pct);
      vif.abort_tid   <= TID_W'($urandom_range(ntid - 1));
      if (stim_stop)                vif.ctrl_pause <= 0;
      else if (vif.ctrl_pause === 1'b1) vif.ctrl_pause <= !pct(30);
      else                          vif.ctrl_pause <= pct(pause_pct);
    endfunction

    local function int hole_len();
      return (tmo_sh != 0) ? rnd(tmo_sh / 2, tmo_sh + 8) : rnd(3, 20);
    endfunction

    // 周边提取（§14）。响应字可以和 cancel 同拍 valid，看到 cancel 后下一拍撤销
    local function void drive_peri(int p);
      bit word = 1'b0;
      vif.rsp_data[p] <= $urandom();
      if (vif.ext_cancel[p] === 1'b1) begin
        pst[p] = PI_IDLE;
        vif.ext_ack[p] <= 0;
        vif.rsp_valid[p] <= 0;
        return;
      end
      case (pst[p])
        PI_IDLE: begin
          if (vif.prb_ext_pick[p] === 1'b1 || vif.ext_req[p] === 1'b1) begin
            pst[p]   = PI_REQ;
            stall[p] = (!stim_stop && pct(hole_pct)) ? hole_len() : 0;
            ackd[p]  = stim_stop ? 0 : rnd(0, ack_max);
            vif.ext_ack[p] <= stall[p] == 0 && ackd[p] == 0;
          end else vif.ext_ack[p] <= 0;
        end
        PI_REQ: begin
          if (vif.ext_req[p] === 1'b1 && vif.ext_ack[p] === 1'b1) begin
            vif.ext_ack[p] <= 0;
            pst[p]   = PI_RSP;
            rem[p]   = pct(ovf_pct) ? MAXW + rnd(1, 3) : rnd(1, MAXW);
            stall[p] = (!stim_stop && pct(hole_pct)) ? hole_len() : 0;
            word     = 1'b1;
          end else if (vif.ext_ack[p] !== 1'b1) begin
            if (stall[p] > 0 && !stim_stop) stall[p]--;
            else if (ackd[p] > 0)           ackd[p]--;
            else                            stall[p] = 0;
            vif.ext_ack[p] <= stall[p] == 0 && ackd[p] == 0;
          end
        end
        PI_RSP: begin
          if (vif.rsp_valid[p] === 1'b1 && vif.rsp_ready[p] === 1'b1) begin
            rem[p]--;
            if (rem[p] == 0) begin
              pst[p] = PI_IDLE;
              vif.rsp_valid[p] <= 0;
              vif.rsp_last[p]  <= $urandom();
              vif.rsp_err[p]   <= $urandom();
              return;
            end
            if (!stim_stop && pct(hole_pct / 2)) stall[p] = hole_len();
            word = 1'b1;
          end else if (vif.rsp_valid[p] === 1'b1) begin
            any_rsp_n = 1'b1;                    // 保持到握手或 cancel，数据不变
            vif.rsp_data[p] <= vif.rsp_data[p];
            return;
          end else word = 1'b1;
        end
        default: ;
      endcase
      if (!word) begin
        if (pst[p] != PI_RSP) vif.rsp_valid[p] <= 0;
        return;
      end
      if (stall[p] > 0 && !stim_stop) begin
        stall[p]--;
        vif.rsp_valid[p] <= 0;
        vif.rsp_last[p]  <= $urandom();
        vif.rsp_err[p]   <= $urandom();
      end else if (stim_stop || pct(rsp_pct)) begin
        vif.rsp_valid[p] <= 1;
        vif.rsp_last[p]  <= rem[p] == 1;
        vif.rsp_err[p]   <= pct(err_pct);
        any_rsp_n = 1'b1;
      end else begin
        vif.rsp_valid[p] <= 0;
        vif.rsp_last[p]  <= $urandom();
        vif.rsp_err[p]   <= $urandom();
      end
    endfunction

    local function void drive_wb_pwr(int p);
      vif.wb_ready[p] <= stim_stop || pct(wb_rdy);
      vif.wb_err[p]   <= pct(wb_err_pct);
      if (vif.pwr_req[p] === 1'b0 || vif.pwr_req[p] === 1'b1) begin
        if (vif.pwr_ack[p] !== vif.pwr_req[p]) begin          // §29：若干拍后跟随
          if (pwr_dly[p] == 0 || stim_stop) begin
            vif.pwr_ack[p] <= vif.pwr_req[p];
            pwr_dly[p] = rnd(0, pwr_dly_max);
          end else pwr_dly[p]--;
        end
      end
    endfunction

    // 下游模型（§14、§16、§19、§22）
    local function void drive_lane(int l);
      bit   exec_n = 0, ack_n = 0, nack_n = $urandom(), kack_n = 0, res_n = 0, spill_n = 0;
      bit   spur = 0, spill_lastw = 0;
      lst_e ls0;

      // 观测第 c 拍
      if (vif.prb_sch_pick === 1'b1 && vif.prb_sch_lane === LANE_W'(l)) ls[l] = L_DISP;
      if (vif.disp_valid[l] === 1'b1 && vif.disp_ready[l] === 1'b1 && vif.disp_last[l] === 1'b1 &&
          ls[l] == L_DISP) begin
        ls[l]      = L_RUN;
        run_age[l] = 0;
        timer[l]   = pct(hang_pct) ? rnd(100, 300) : rnd(0, exec_max);
        res_plan[l].delete();
        res_left[l] = 0;
        for (int p = 0; p < NPERI; p++)
          if (pct(res_pkt_pct)) begin
            res_pkt_t r;
            r.p   = p;
            r.len = pct(res_long_pct) ? MAXW + rnd(1, 2) : rnd(1, MAXW);
            res_plan[l].push_back(r);
          end
      end
      if (vif.kill_req[l] === 1'b1 && ls[l] == L_RUN) begin
        ls[l]       = L_KILL;
        kill_dly[l] = stim_stop ? 0 : rnd(0, kill_ack_max);
        res_left[l] = 0;
        res_plan[l].delete();
      end
      if ((vif.prb_pre_pick === 1'b1 && vif.prb_pre_lane === LANE_W'(l) ||
           vif.pre_req[l] === 1'b1) && !pre_wait[l] && vif.pre_ack[l] !== 1'b1) begin
        pre_wait[l] = 1'b1;
        pre_dly[l]  = stim_stop ? 0 : rnd(0, pre_ack_max);
        // 让 exec_done 落在握手拍或之前，造出 nack
        if (ls[l] == L_RUN && pct(nack_race_pct) && timer[l] > pre_dly[l])
          timer[l] = rnd(0, pre_dly[l]);
      end
      ls0 = ls[l];

      // 现场字：ack 在上一次调用决定，所以第一个字至少晚于握手 1 拍（§14）
      if (ls[l] == L_SPILL && (stim_stop || pct(spill_pct))) begin
        spill_n     = 1'b1;
        spill_lastw = spill_left[l] == 1;
        spill_left[l]--;
        if (spill_left[l] == 0) ls[l] = L_IDLE;
      end
      if (spill_lastw) spill_last_n = 1'b1;

      // exec_done：全部结果包结束之后（§22）
      if (ls[l] == L_RUN) begin
        if (stim_stop) timer[l] = 0;
        if (timer[l] == 0 && res_left[l] == 0 && res_plan[l].size() == 0) begin
          exec_n = 1'b1;
          ls[l]  = L_IDLE;
        end else if (timer[l] > 0) timer[l]--;
      end

      // 抢占回应：exec_done 已发或同拍发时只能 nack（§10），kill 后也只能 nack（Q17）
      if (pre_wait[l]) begin
        if (pre_dly[l] == 0) begin
          ack_n       = 1'b1;
          pre_wait[l] = 1'b0;
          if (ls[l] == L_RUN) begin
            nack_n        = 1'b0;
            ls[l]         = L_SPILL;
            spill_left[l] = pct(spill_long_pct) ? SPILLW + rnd(1, 3) : rnd(1, SPILLW);
            res_left[l]   = 0;
            res_plan[l].delete();
          end else nack_n = 1'b1;
        end else pre_dly[l]--;
      end

      if (ls[l] == L_KILL) begin
        if (kill_dly[l] == 0) begin
          kack_n = 1'b1;
          ls[l]  = L_IDLE;
        end else kill_dly[l]--;
      end

      // 结果字。kill 拍的字归属未定（Q18），避开看门狗可能触发的拍
      if (ls[l] == L_RUN) begin
        if (res_left[l] == 0 && res_plan[l].size() != 0) begin
          res_pkt_t r = res_plan[l].pop_front();
          res_p[l]    = r.p;
          res_left[l] = r.len;
        end
        if (res_left[l] != 0 && (allow_ambig || rtmo_sh == 0 || run_age[l] + 1 < rtmo_sh) &&
            pct(res_pct)) begin
          res_n = 1'b1;
          vif.res_peri[l] <= 2'(res_p[l]);
          vif.res_last[l] <= res_left[l] == 1;
          res_left[l]--;
        end
        if (res_left[l] != 0) res_open_n = 1'b1;
        run_age[l]++;
      end
      if (!res_n) begin
        vif.res_peri[l] <= $urandom();
        vif.res_last[l] <= $urandom();
      end
      vif.res_valid[l] <= res_n;
      vif.res_data[l]  <= $urandom();

      // 落在非 RUN lane 的 exec_done（§9）
      if (!exec_n && !stim_stop && pct(unexp_pct) && !pre_wait[l] &&
          (ls0 == L_IDLE || (unexp_all && (ls0 == L_DISP || ls0 == L_SPILL)))) begin
        spur = 1'b1;
        exec_spur_n = 1'b1;
      end

      vif.exec_done[l]  <= exec_n | spur;
      vif.exec_err[l]   <= (exec_n | spur) ? pct(exec_err_pct) : $urandom();
      vif.pre_ack[l]    <= ack_n;
      vif.pre_nack[l]   <= nack_n;
      vif.kill_ack[l]   <= kack_n;
      vif.spill_valid[l] <= spill_n;
      vif.spill_data[l] <= $urandom();
      vif.spill_last[l] <= spill_n ? spill_lastw : $urandom();
      vif.disp_ready[l] <= stim_stop || pct(disp_rdy);
    endfunction

    local function void drive_ready();
      bit r = stim_stop || pct(cpl_rdy);
      cpl_hs_n = r && vif.cpl_valid === 1'b1 && vif.cpl_ready !== 1'b1;
      vif.cpl_ready <= r;
      vif.trc_ready <= stim_stop || pct(trc_rdy);
    endfunction

    // ---------------------------------------------------------- CSR
    local function bit wr_allowed(csr_op_t o);
      if (allow_ambig) return 1'b1;
      // Q15：RATE_PERIOD 写与补充同拍时 token 是否照加未定
      if (o.addr == A_RATE_PERIOD && burst_sh != 0 && period_sh != 0 &&
          rate_cnt_sh == period_sh - 1) return 1'b0;
      // Q9：INJ_ECC 写与存字同拍；Q14：不同模式重复武装
      if (o.addr == A_INJ_ECC) begin
        if (any_rsp_n) return 1'b0;
        if (inj_mode_valid && o.data[0] != inj_mode &&
            (inj_cool != 0 || (core_h != null && core_h.armed))) return 1'b0;
      end
      return 1'b1;
    endfunction

    local function csr_op_t random_op();
      csr_op_t o;
      int      r = $urandom_range(23);
      o.wr = 1'b1; o.addr = A_ID; o.data = $urandom();
      case (r)
        0: begin
          o.addr = A_CTRL;
          if (!keep_ctrl) begin
            ctrl_sh[C_RETRY_EN] = pct(50); ctrl_sh[C_PREEMPT_EN] = pct(70);
            ctrl_sh[C_TRC_EN] = pct(50); ctrl_sh[C_CRC_EN] = pct(50);
            ctrl_sh[C_RESTART_EN] = pct(50);
            if (q_left == 0 && pct(5)) begin ctrl_sh[C_QUIESCE] = 1; q_left = rnd(10, 80); end
          end
          o.data = ctrl_sh;
        end
        1: begin o.addr = A_TMO; o.data = pct(40) ? 0 : rnd(8, 60); end
        2: begin o.addr = A_TID_EN; o.data = pct(60) ? 32'hFFFF : 32'hFFFF ^ (32'h1 << rnd(0, 7)); end
        3: begin o.addr = A_COAL_TH; o.data = rnd(0, 5); end
        4: begin o.addr = A_IRQ_MASK; end
        5: begin o.addr = A_ERR_STAT; if (res_open_n) o.data[E_RES_BAD] = 0; end   // Q16
        6: begin o.addr = A_IRQ_STAT; end
        7: begin
          // 写清零的计数器
          logic [CAW-1:0] cnt[] = '{A_CPL_CNT, A_PRE_CNT, A_TRC_DROP, A_RETRY_CNT, A_TMO_CNT,
                                    A_KILL_CNT, A_RES_WORDS, A_WB_WORDS, A_ECC_CE_CNT,
                                    A_STARVE_CNT, A_PD_CNT};
          o.addr = cnt[$urandom_range(cnt.size() - 1)];
        end
        8:  o.addr = A_LANE_BUSY0 + rnd(0, NLANE - 1);
        9:  o.addr = A_PERI_WORDS0 + rnd(0, NPERI - 1);
        10: o.addr = A_TID_CPL0 + rnd(0, ntid - 1);
        11: begin o.addr = A_AGE_TH; o.data = pct(40) ? 0 : rnd(2, 30); end
        12: begin o.addr = A_RATE_PERIOD; o.data = rnd(0, 30); end
        13: begin o.addr = A_RATE_BURST; o.data = rnd(0, 4); end
        14: begin o.addr = A_RUN_TMO; o.data = pct(50) ? 0 : rnd(5, 60); end
        15: begin o.addr = A_RSV; o.data = pct(90) ? rnd(0, 3) : rnd(4, 15); end
        16: begin o.addr = A_PD_IDLE; o.data = pct(50) ? 0 : rnd(1, 20); end
        17: begin o.addr = A_LANE_EN; o.data = pct(70) ? 3 : rnd(0, 2); end
        18: begin o.addr = A_STARVE_TH; o.data = pct(50) ? 0 : rnd(4, 40); end
        19: begin o.addr = A_CANCEL; o.data = rnd(0, 7); end
        20: begin o.addr = A_DBG_SEL; o.data = $urandom(); dbg_read_next = 1'b1; end
        21: begin                                  // 未映射写
          logic [CAW-1:0] bad[] = '{8'h2A, 8'h2F, 8'h32, 8'h33, 8'h3F, 8'h50, 8'h7F, 8'hFF};
          o.addr = bad[$urandom_range(bad.size() - 1)];
        end
        22: begin                                  // RO 和 ELOG_POP 的写：无效果
          logic [CAW-1:0] ro[] = '{A_ID, A_CAP, A_STATUS, A_ELOG_CNT, A_ELOG_POP, A_DBG_DATA,
                                   A_SLOT0, A_PWR_STAT};
          o.addr = ro[$urandom_range(ro.size() - 1)];
        end
        default: begin o.addr = A_COAL_TH; o.data = rnd(0, 3); end
      endcase
      return o;
    endfunction

    local function csr_op_t read_op();
      csr_op_t o;
      o.wr = 1'b0; o.data = $urandom();
      if (dbg_read_next) begin
        o.addr = A_DBG_DATA;
        dbg_read_next = 1'b0;
      end else case ($urandom_range(9))
        0, 1:    o.addr = A_STATUS;
        2:       o.addr = A_SLOT0 + rnd(0, NSLOT - 1);
        3:       o.addr = pct(50) ? A_ELOG_POP : A_ELOG_CNT;
        4:       o.addr = A_ERR_STAT;
        5:       o.addr = A_IRQ_STAT;
        6:       o.addr = A_PWR_STAT;
        default: o.addr = rnd(0, 95);              // 含全部映射地址和一部分未映射地址
      endcase
      return o;
    endfunction

    local function void drive_csr();
      csr_op_t o;
      bit      go = 1'b0;
      // RATE_PERIOD 的镜像：rate_cnt_sh 是将要驱动的这一拍的计数值
      if (rate_zero_next) begin rate_cnt_sh = 0; rate_zero_next = 0; end
      else if (period_sh != 0)
        rate_cnt_sh = (rate_cnt_sh >= period_sh - 1) ? 0 : rate_cnt_sh + 1;
      if (inj_cool > 0) inj_cool--;

      if (q_left > 0 && !stim_stop) begin
        q_left--;
        if (q_left == 0) begin
          ctrl_sh[C_QUIESCE] = 0;
          push_wr(A_CTRL, ctrl_sh);
        end
      end

      if (csr_q.size() != 0) begin
        if (wr_allowed(csr_q[0])) begin
          o  = csr_q.pop_front();
          go = 1'b1;
        end
      end else if (!stim_stop) begin
        if (cpl_hs_n && pct(csr_race_pct)) begin
          logic [CAW-1:0] a[] = '{A_IRQ_STAT, A_CPL_CNT, A_TID_CPL0 + vif.cpl_tid};
          o.wr = 1'b1; o.addr = a[$urandom_range(2)]; o.data = '1;
          go = 1'b1;
        end else if (spill_last_n && pct(csr_race_pct)) begin
          o.wr = 1'b1; o.addr = A_PRE_CNT; o.data = '1; go = 1'b1;
        end else if (exec_spur_n && pct(csr_race_pct)) begin
          o.wr = 1'b1; o.addr = A_ERR_STAT; o.data = 32'h2; go = 1'b1;
        end else if (pct(hammer_pct)) begin
          o.wr = 1'b1; o.addr = hammer_addr; o.data = $urandom();
          if (hammer_addr == A_RATE_BURST) o.data = rnd(1, 4);
          go = wr_allowed(o);
        end else if (pct(dbg_pct)) begin
          o.wr = 1'b1; o.addr = A_DBG_SEL; o.data = {rnd(0, 1), 8'(rnd(0, 3) << 4 | rnd(0, 7))};
          dbg_read_next = 1'b1; go = 1'b1;
        end else if (dbg_read_next || pct(sw_pct)) begin
          if (dbg_read_next) begin
            o = read_op(); go = 1'b1;
          end else begin
            logic [TID_W-1:0] tid; logic [1:0] prio; logic [NPERI-1:0] pm; logic [NLANE-1:0] lm; logic bar;
            gen_cmd(tid, prio, pm, lm, bar);
            o.wr = 1'b1; o.addr = A_CMD; o.data = {bar, lm, pm, prio, tid}; go = 1'b1;
          end
        end else if (pct(inj_pct)) begin
          o.wr = 1'b1; o.addr = A_INJ_ECC; o.data = pct(50); go = wr_allowed(o);
        end else if (pct(csr_pct)) begin
          o  = (dbg_read_next || !pct(wr_pct)) ? read_op() : random_op();
          go = wr_allowed(o);
        end
      end

      if (go && o.wr) begin
        // 影子值在真正写出时才更新：排队的写可能被收尾丢弃
        if (o.addr == A_TMO)         tmo_sh   = int'(o.data[11:0]);
        if (o.addr == A_RUN_TMO)     rtmo_sh  = int'(o.data[11:0]);
        if (o.addr == A_RATE_BURST)  burst_sh = int'(o.data[3:0]);
        if (o.addr == A_RATE_PERIOD) begin period_sh = int'(o.data[11:0]); rate_zero_next = 1'b1; end
        if (o.addr == A_INJ_ECC) begin
          inj_mode = o.data[0]; inj_mode_valid = 1'b1; inj_cool = 3;
        end
      end
      vif.csr_valid <= go;
      vif.csr_write <= go ? o.wr : $urandom();
      vif.csr_addr  <= go ? o.addr : $urandom();
      vif.csr_wdata <= go ? o.data : $urandom();
    endfunction
  endclass

  // ------------------------------------------------------------ env / test
  class ctxsw_hub_env extends uvm_env;
    `uvm_component_utils(ctxsw_hub_env)
    ctxsw_hub_monitor mon;
    ctxsw_hub_aligner aln;
    ctxsw_hub_rm_comp rm;
    ctxsw_hub_scb     scb;
    ctxsw_hub_stim    stim;

    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction

    function void build_phase(uvm_phase phase);
      mon  = ctxsw_hub_monitor::type_id::create("mon", this);
      aln  = ctxsw_hub_aligner::type_id::create("aln", this);
      rm   = ctxsw_hub_rm_comp::type_id::create("rm", this);
      scb  = ctxsw_hub_scb::type_id::create("scb", this);
      stim = ctxsw_hub_stim::type_id::create("stim", this);
    endfunction

    function void connect_phase(uvm_phase phase);
      mon.ap.connect(aln.analysis_export);
      aln.ap.connect(rm.analysis_export);
      rm.scb      = scb;
      stim.core_h = rm.core;
    endfunction
  endclass

  class ctxsw_hub_test extends uvm_test;
    `uvm_component_utils(ctxsw_hub_test)
    ctxsw_hub_env env;
    int cycles = 20000;
    int drain_max = 5000;

    function new(string name, uvm_component parent);
      super.new(name, parent);
    endfunction

    function void build_phase(uvm_phase phase);
      env = ctxsw_hub_env::type_id::create("env", this);
      void'($value$plusargs("CYCLES=%d", cycles));
    endfunction

    task run_phase(uvm_phase phase);
      phase.raise_objection(this);
      repeat (cycles) @(posedge env.stim.vif.clk);
      env.stim.stim_stop = 1;
      // 收尾：DUT 挂死时这里到上限退出，由 check_phase 的 EOT_* 报告残留
      for (int i = 0; i < drain_max && !(i > 16 && env.rm.core.all_idle()); i++)
        @(posedge env.stim.vif.clk);
      repeat (30) @(posedge env.stim.vif.clk);
      phase.drop_objection(this);
    endtask
  endclass
endpackage
