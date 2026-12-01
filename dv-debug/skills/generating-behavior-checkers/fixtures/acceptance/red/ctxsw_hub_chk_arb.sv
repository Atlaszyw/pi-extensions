// 独立 checker 第 2 批：授权优先级（§4 接纳、§5 提取仲裁）。依据 SPEC.md，不读模型代码。
// 在本模块内重建最小的 job 状态：CQ 镜像、slot 占用/seq/tid/bar/pmask、待提取位、提取引擎、重试标记。
// 决策读取第 t 拍开始时的状态（§0、§13），事件效果在 t 拍末生效。
module ctxsw_hub_chk_arb (ctxsw_hub_if vif);
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import ctxsw_hub_pkg::*;

  typedef struct {
    logic [TID_W-1:0]  tid;
    logic [1:0]        prio;
    logic [NPERI-1:0]  pmask;
    logic [NLANE-1:0]  lmask;
    bit                bar;
  } cmd_t;

  longint cyc = 0;
  cmd_t   hq[$], lq[$];
  cmd_t   sw_buf;
  bit     sw_pend = 0;
  int     seq_ctr = 0;

  // slot 状态（决策用的是 t 拍开始时的值）
  bit                s_occ   [NSLOT];
  int                s_seq   [NSLOT];
  logic [TID_W-1:0]  s_tid   [NSLOT];
  bit                s_bar   [NSLOT];
  logic [NPERI-1:0]  s_pmask [NSLOT];
  logic [NPERI-1:0]  s_pend  [NSLOT];     // 待提取位（§5）
  logic [NPERI-1:0]  s_retried [NSLOT];   // 已重试标记（§5，job 内每周边一位）
  bit                s_abrt  [NSLOT];     // 被 abort 或 cancel 作用过（§6，§25）

  // 提取引擎（§5）
  bit                e_busy  [NPERI];
  int                e_slot  [NPERI];
  bit                e_pkt_err [NPERI];

  // 完成引擎（§11）：pick 之后到握手
  bit                c_busy;
  int                c_slot;

  // CSR 镜像（写入后 t+1 起可见）
  logic [NPERI-1:0]  dep_r [NPERI];
  logic [15:0]       tid_en_r = 16'hFFFF;
  bit                retry_en_r = 0;

  // 统计
  int n_adm, n_ext_arb, n_retry, n_adm_arb;

  // 候选判定（§5 候选条件 1–5），全部读取当前（t 拍开始）状态
  function automatic bit is_cand(int j, int p);
    if (!s_occ[j]) return 0;
    if (!s_pend[j][p]) return 0;
    // 条件 2：tid 队头
    for (int k = 0; k < NSLOT; k++)
      if (k != j && s_occ[k] && s_tid[k] == s_tid[j] && s_seq[k] < s_seq[j]) return 0;
    // 条件 3/4：barrier
    if (s_bar[j]) begin
      for (int k = 0; k < NSLOT; k++)
        if (k != j && s_occ[k] && s_seq[k] < s_seq[j]) return 0;
    end else begin
      for (int k = 0; k < NSLOT; k++)
        if (k != j && s_occ[k] && s_bar[k] && s_seq[k] < s_seq[j]) return 0;
    end
    // 条件 5：DEP[p] & pmask 中的周边都已提取完成（不待提取、不提取中）
    for (int q = 0; q < NPERI; q++)
      if (dep_r[p][q] && s_pmask[j][q]) begin
        if (s_pend[j][q]) return 0;
        if (e_busy[q] && e_slot[q] == j) return 0;
      end
    return 1;
  endfunction

  // 最小 seq 候选，无则返回 -1
  function automatic int best_cand(int p);
    int best = -1;
    for (int j = 0; j < NSLOT; j++)
      if (is_cand(j, p) && (best < 0 || s_seq[j] < s_seq[best])) best = j;
    return best;
  endfunction

  function int lowest_free();
    for (int j = 0; j < NSLOT; j++) if (!s_occ[j]) return j;
    return -1;
  endfunction

  function void err(string rule, string msg);
    `uvm_error(rule, $sformatf("cycle %0d: %s", cyc, msg))
  endfunction

  always @(posedge vif.clk) begin
    cyc++;
    if (vif.rst_n !== 1'b1) begin
      for (int j = 0; j < NSLOT; j++) begin
        s_occ[j] = 0; s_pend[j] = 0; s_retried[j] = 0; s_abrt[j] = 0;
      end
      for (int p = 0; p < NPERI; p++) begin
        e_busy[p] = 0; e_pkt_err[p] = 0; dep_r[p] = 0;
      end
      c_busy = 0; sw_pend = 0; seq_ctr = 0; hq.delete(); lq.delete();
      tid_en_r = 16'hFFFF; retry_en_r = 0;
    end else begin
      // ------------------------------------------------ 0. 快照：t 拍开始的 CSR 相关值
      automatic bit retry_start = retry_en_r;
      automatic bit sw_pend_start = sw_pend;
      automatic logic [15:0] tid_en_start = tid_en_r;

      // ------------------------------------------------ 1. 提取仲裁（§5）
      for (int p = 0; p < NPERI; p++) begin
        if (vif.prb_ext_pick[p]) begin
          int best;
          n_ext_arb++;
          if (e_busy[p])
            err("CHK_ARB_EXT_BUSY", $sformatf("周边 %0d 提取引擎忙时发生 pick（§5）", p));
          best = best_cand(p);
          if (best < 0)
            err("CHK_ARB_EXT_NOCAND", $sformatf("周边 %0d pick 时没有候选（§5）", p));
          else if (int'(vif.prb_ext_slot[p]) != best)
            err("CHK_ARB_EXT_PRIO", $sformatf("周边 %0d 选 slot %0d，期望最小 seq 候选 slot %0d（seq %0d）",
                                              p, vif.prb_ext_slot[p], best, s_seq[best]));
        end
        // 提取中的 tid 与 job 一致（§5 请求）
        if (e_busy[p] && vif.ext_req[p] && s_occ[e_slot[p]] && vif.ext_tid[p] !== s_tid[e_slot[p]])
          err("CHK_EXT_TID", $sformatf("周边 %0d ext_tid=%0d 期望 %0d", p, vif.ext_tid[p], s_tid[e_slot[p]]));
      end

      // ------------------------------------------------ 2. 接纳（§4）：最低空闲 slot、队列非空
      if (vif.prb_adm_valid) begin
        automatic int fs = lowest_free();
        n_adm++;
        if (fs < 0 || int'(vif.prb_adm_slot) != fs)
          err("CHK_ARB_ADM_SLOT", $sformatf("接纳 slot %0d，期望最低空闲 slot %0d（§4）", vif.prb_adm_slot, fs));
        if (vif.prb_adm_q == 1'b1 ? hq.size() == 0 : lq.size() == 0)
          err("CHK_ADM_EMPTY", $sformatf("接纳队列 %s 为空（§4）", vif.prb_adm_q ? "HQ" : "LQ"));
      end

      // ------------------------------------------------ 3. 事件效果（§13 顺序：abort、CSR 写、入队与接纳、响应）
      // 3a. abort（§6）
      if (vif.abort_valid) begin
        for (int j = 0; j < NSLOT; j++)
          if (s_occ[j] && s_tid[j] == vif.abort_tid) begin
            s_pend[j] = 0;
            s_abrt[j] = 1;
          end
      end

      // 3b. CSR 写：CMD 入口、TID_EN、CTRL、DEP、CANCEL（§3、§12、§15、§25）
      if (vif.csr_valid && vif.csr_write) begin
        case (vif.csr_addr)
          A_CMD: if (!sw_pend_start) begin
            sw_buf.tid   = vif.csr_wdata[3:0];
            sw_buf.prio  = vif.csr_wdata[5:4];
            sw_buf.pmask = vif.csr_wdata[9:6];
            sw_buf.lmask = vif.csr_wdata[11:10];
            sw_buf.bar   = vif.csr_wdata[12];
            sw_pend = 1;   // 从下一拍起
          end
          A_TID_EN: tid_en_r = vif.csr_wdata[15:0];
          A_CTRL:   retry_en_r = vif.csr_wdata[C_RETRY_EN];
          A_CANCEL: if (s_occ[vif.csr_wdata[2:0]]) begin
            s_pend[vif.csr_wdata[2:0]] = 0;
            s_abrt[vif.csr_wdata[2:0]] = 1;
          end
          default: ;
        endcase
        if (vif.csr_addr >= A_DEP0 && vif.csr_addr < A_DEP0 + NPERI)
          dep_r[int'(vif.csr_addr - A_DEP0)] = vif.csr_wdata[3:0];
      end
      // CMD 写的 sw_pend 清除在入队 sw 命令时（下面）；CSR 写与 sw 入队互斥（sw_pend_start）

      // 3c. 入队（§3）与接纳（§4）。接纳取 t 拍开始时的队头，入队在 t 拍末生效。
      begin
        if (vif.prb_adm_valid) begin
          cmd_t c;
          automatic bit   from_hq = (vif.prb_adm_q == 1'b1);
          if (from_hq && hq.size() != 0) c = hq.pop_front();
          else if (!from_hq && lq.size() != 0) c = lq.pop_front();
          else begin c.tid = '0; c.prio = '0; c.pmask = '0; c.lmask = '0; c.bar = 0; end
          // 占用 slot（t+1 拍起）
          begin
            automatic int a = int'(vif.prb_adm_slot);
            s_occ[a]   = 1;
            s_seq[a]   = seq_ctr++;
            s_tid[a]   = c.tid;
            s_bar[a]   = c.bar;
            s_pmask[a] = c.pmask;
            s_retried[a] = 0;
            s_abrt[a]  = 0;
            // BADCMD / REJECT 直接进入 DONE，不提取（§4）
            if (c.pmask != 0 && c.lmask != 0 && !tid_en_start[c.tid])
              s_pend[a] = 0;   // REJECT：不提取
            else if (c.pmask != 0 && c.lmask != 0)
              s_pend[a] = c.pmask;
            else
              s_pend[a] = 0;
          end
        end
        if (vif.prb_cq_enq) begin
          cmd_t e;
          if (vif.prb_cq_src == 1'b0) begin
            e.tid = vif.hcmd_tid; e.prio = vif.hcmd_prio; e.pmask = vif.hcmd_pmask;
            e.lmask = vif.hcmd_lmask; e.bar = vif.hcmd_bar;
          end else begin
            e = sw_buf;
            sw_pend = 0;   // 软件命令入队后清除（t+1 起）
          end
          if (e.prio >= 2) hq.push_back(e); else lq.push_back(e);
        end
      end

      // 3d. 提取引擎：pick 生效（t+1 起忙），待提取位清零（§5）
      for (int p = 0; p < NPERI; p++)
        if (vif.prb_ext_pick[p]) begin
          automatic int ps = int'(vif.prb_ext_slot[p]);
          e_busy[p] = 1;
          e_slot[p] = ps;
          e_pkt_err[p] = 0;
          s_pend[ps][p] = 0;
        end

      // 3e. 响应（§5）：字计错，last 拍判定重试；ext_cancel 拍引擎空闲（不重试）
      for (int p = 0; p < NPERI; p++) begin
        if (e_busy[p] && vif.rsp_valid[p] && vif.rsp_ready[p]) begin
          automatic int j = e_slot[p];
          bit err_pkt;
          if (vif.rsp_err[p]) e_pkt_err[p] = 1;
          if (vif.rsp_last[p]) begin
            err_pkt = e_pkt_err[p];
            if (err_pkt && retry_start && !s_retried[j][p] && !s_abrt[j]) begin
              s_pend[j][p] = 1;
              s_retried[j][p] = 1;
              n_retry++;
            end
            e_busy[p] = 0;
            e_pkt_err[p] = 0;
          end
        end
        if (vif.ext_cancel[p]) begin
          e_busy[p] = 0;
          e_pkt_err[p] = 0;
        end
      end

      // 3f. 完成握手释放 slot（§11），pick 记录 slot
      if (vif.prb_cpl_pick) c_slot = int'(vif.prb_cpl_slot);
      if (vif.cpl_valid && vif.cpl_ready) begin
        s_occ[c_slot] = 0;
        s_pend[c_slot] = 0;
      end
    end
  end
  final $display("[CHK_ARB_STAT] adm=%0d ext_arb=%0d retry=%0d", n_adm, n_ext_arb, n_retry);
endmodule
