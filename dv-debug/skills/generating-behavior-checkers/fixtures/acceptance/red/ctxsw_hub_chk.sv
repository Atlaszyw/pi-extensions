// 独立于参考模型的 DUT 行为 checker（依据 SPEC.md，不读模型代码）。
// 只采样引脚和探针，不驱动任何信号。每拍在 posedge 采样，t 为当前采样拍，t-1 为上一采样拍。
// 第 1 批：跨接口握手时序，即“pick 拍为 t-1，则 valid/req 在 t 拍起”及各 valid/ready 的保持规则。
module ctxsw_hub_chk (ctxsw_hub_if vif);
  import uvm_pkg::*;
  `include "uvm_macros.svh"
  import ctxsw_hub_pkg::*;

  longint cyc = 0;
  int n_ext_pick, n_sch_pick, n_cpl_pick, n_wb_pick, n_pre_pick, n_hdr;

  // ---- 上一采样拍 (t-1) 的值
  bit                  p_ext_pick [NPERI];
  bit                  p_ext_req  [NPERI];
  bit                  p_ext_ack  [NPERI];
  bit                  p_rsp_ready[NPERI];
  bit                  p_rsp_hs_last[NPERI];   // 上一拍 rsp_valid&&rsp_ready&&rsp_last
  bit                  p_ext_cancel[NPERI];
  bit                  p_sch_pick;
  bit [NLANE-1:0]      p_sch_lane_oh;          // one-hot，按 prb_sch_lane 译码
  bit                  p_disp_valid [NLANE];
  bit                  p_disp_ready [NLANE];
  bit                  p_disp_hdr   [NLANE];
  bit                  p_disp_last  [NLANE];
  bit                  p_disp_crc   [NLANE];
  logic [DW-1:0]       p_disp_data  [NLANE];
  bit                  p_cpl_pick;
  bit                  p_cpl_valid;
  bit                  p_cpl_ready;
  logic [TID_W-1:0]    p_cpl_tid;
  status_e             p_cpl_status;
  logic [NW_W-1:0]     p_cpl_nwords;
  logic [NPRE_W-1:0]   p_cpl_npre;
  bit                  p_wb_pick  [NPERI];
  bit                  p_wb_valid [NPERI];
  bit                  p_wb_ready [NPERI];
  bit                  p_wb_last  [NPERI];
  logic [TID_W-1:0]    p_wb_tid   [NPERI];
  logic [DW-1:0]       p_wb_data  [NPERI];
  bit                  p_pre_pick;
  bit [NLANE-1:0]      p_pre_lane_oh;
  bit [NLANE-1:0]      p_pre_req;
  bit [NLANE-1:0]      p_pre_ack;
  bit                  p_pre_busy;             // 上一拍 pre_req 中仍有未握手的 lane（用于检查 pick 时无进行中的抢占）

  // 当前拍的 ext/rsp 握手（由 always 内部求出，供后续拍使用）
  bit c_ext_hs [NPERI];
  bit c_rsp_hs_last [NPERI];

  function void err(string rule, string msg);
    `uvm_error(rule, $sformatf("cycle %0d: %s", cyc, msg))
  endfunction

  function bit [NLANE-1:0] lane_oh(logic [LANE_W-1:0] l);
    return NLANE'(1) << l;
  endfunction

  // 保存当前拍为“上一拍”
  task save_prev();
    for (int p = 0; p < NPERI; p++) begin
      p_ext_pick[p]   = 0;   // 由 pick 单独设置
      p_ext_req[p]    = vif.ext_req[p];
      p_ext_ack[p]    = vif.ext_ack[p];
      p_rsp_ready[p]  = vif.rsp_ready[p];
      p_rsp_hs_last[p]= vif.rsp_valid[p] && vif.rsp_ready[p] && vif.rsp_last[p];
      p_ext_cancel[p] = vif.ext_cancel[p];
      p_wb_valid[p]   = vif.wb_valid[p];
      p_wb_ready[p]   = vif.wb_ready[p];
      p_wb_last[p]    = vif.wb_last[p];
      p_wb_tid[p]     = vif.wb_tid[p];
      p_wb_data[p]    = vif.wb_data[p];
    end
    for (int l = 0; l < NLANE; l++) begin
      p_disp_valid[l] = vif.disp_valid[l];
      p_disp_ready[l] = vif.disp_ready[l];
      p_disp_hdr[l]   = vif.disp_hdr[l];
      p_disp_last[l]  = vif.disp_last[l];
      p_disp_crc[l]   = vif.disp_crc[l];
      p_disp_data[l]  = vif.disp_data[l];
    end
    p_cpl_valid  = vif.cpl_valid;
    p_cpl_ready  = vif.cpl_ready;
    p_cpl_tid    = vif.cpl_tid;
    p_cpl_status = vif.cpl_status;
    p_cpl_nwords = vif.cpl_nwords;
    p_cpl_npre   = vif.cpl_npre;
    p_pre_req    = vif.pre_req;
    p_pre_ack    = vif.pre_ack;
  endtask

  always @(posedge vif.clk) begin
    cyc++;
    if (vif.rst_n !== 1'b1) begin
      // 复位期间不检查；清除上一拍的 pick 记录
      save_prev();
      p_sch_pick = 0; p_cpl_pick = 0; p_pre_pick = 0; p_pre_busy = 0;
      for (int p = 0; p < NPERI; p++) p_wb_pick[p] = 0;
    end else begin
      // ---------------------------------------------------------------- 1. 扩展请求（§5）
      // ext_req(t) == pick(t-1) || (ext_req(t-1) && !ext_ack(t-1) && !ext_cancel(t))
      // 另外：ext_cancel 拍 ext_req=0，rsp_ready=0（§5 超时）
      for (int p = 0; p < NPERI; p++) begin
        automatic bit exp_req = p_ext_pick[p] || (p_ext_req[p] && !p_ext_ack[p] && !vif.ext_cancel[p]);
        if (vif.ext_req[p] !== exp_req)
          err("CHK_EXT_REQ_TIMING", $sformatf("周边 %0d ext_req=%b 期望 %b（pick/握手/cancel，§5）",
                                              p, vif.ext_req[p], exp_req));
        if (vif.ext_cancel[p] && (vif.ext_req[p] || vif.rsp_ready[p]))
          err("CHK_EXT_CANCEL_LEVEL", $sformatf("周边 %0d cancel 拍 ext_req=%b rsp_ready=%b，应均为 0（§5）",
                                                p, vif.ext_req[p], vif.rsp_ready[p]));
        c_ext_hs[p] = vif.ext_req[p] && vif.ext_ack[p];
      end

      // ---------------------------------------------------------------- 2. 响应窗口（§5）
      // rsp_ready(t) == ext 握手(t-1) || (rsp_ready(t-1) && 未收到 last)，cancel 拍为 0
      for (int p = 0; p < NPERI; p++) begin
        automatic bit exp_rdy = (p_ext_req[p] && p_ext_ack[p]) || (p_rsp_ready[p] && !p_rsp_hs_last[p]);
        if (vif.ext_cancel[p]) exp_rdy = 0;
        if (vif.rsp_ready[p] !== exp_rdy)
          err("CHK_RSP_WINDOW", $sformatf("周边 %0d rsp_ready=%b 期望 %b（§5 响应窗口）",
                                          p, vif.rsp_ready[p], exp_rdy));
      end

      // ---------------------------------------------------------------- 3. 派发头（§8）
      for (int l = 0; l < NLANE; l++) begin
        // pick(t-1) 在 lane l 上 => header 在 t 拍起 valid 且 hdr=1
        if (p_sch_pick && p_sch_lane_oh[l]) begin
          if (!(vif.disp_valid[l] && vif.disp_hdr[l]))
            err("CHK_DISP_HDR_TIMING", $sformatf("lane %0d pick 之后下一拍 disp_valid=%b disp_hdr=%b，应为 1/1（§8）",
                                                 l, vif.disp_valid[l], vif.disp_hdr[l]));
        end
        // hdr=1 且 valid=1 只能是 pick 之后的首拍，或 header 尚未握手
        if (vif.disp_valid[l] && vif.disp_hdr[l]) begin
          automatic bit from_pick = p_sch_pick && p_sch_lane_oh[l];
          automatic bit from_hold = p_disp_valid[l] && p_disp_hdr[l] && !p_disp_ready[l];
          if (!from_pick && !from_hold)
            err("CHK_DISP_HDR_STRAY", $sformatf("lane %0d 出现 disp_hdr 但既非 pick 之后的首拍，也非未握手的 header（§8）", l));
        end
        // valid 保持到握手：未握手则下一拍仍 valid，且数据和标志不变（§8）
        if (p_disp_valid[l] && !p_disp_ready[l]) begin
          if (!vif.disp_valid[l])
            err("CHK_DISP_VALID_DROP", $sformatf("lane %0d 派发未握手就撤销 valid（§8）", l));
          else if (vif.disp_data[l] !== p_disp_data[l] || vif.disp_hdr[l] !== p_disp_hdr[l] ||
                   vif.disp_last[l] !== p_disp_last[l] || vif.disp_crc[l] !== p_disp_crc[l])
            err("CHK_DISP_HOLD_DATA", $sformatf("lane %0d 握手前数据或标志变化（§8）", l));
        end
      end

      // ---------------------------------------------------------------- 4. 完成（§11）
      begin
        automatic bit exp_cpl = p_cpl_pick || (p_cpl_valid && !p_cpl_ready);
        if (p_cpl_pick && p_cpl_valid)
          err("CHK_CPL_BUSY", "完成引擎忙时发生完成选择（§11）");
        if (vif.cpl_valid !== exp_cpl)
          err("CHK_CPL_TIMING", $sformatf("cpl_valid=%b 期望 %b（pick 之后 t+1 起 valid，握手后撤销，§11）",
                                          vif.cpl_valid, exp_cpl));
        if (p_cpl_valid && !p_cpl_ready && vif.cpl_valid &&
            (vif.cpl_tid !== p_cpl_tid || vif.cpl_status !== p_cpl_status ||
             vif.cpl_nwords !== p_cpl_nwords || vif.cpl_npre !== p_cpl_npre))
          err("CHK_CPL_HOLD_DATA", "完成握手前负载变化（§11）");
      end

      // ---------------------------------------------------------------- 5. 写回（§16）
      for (int p = 0; p < NPERI; p++) begin
        if (p_wb_pick[p] && p_wb_valid[p])
          err("CHK_WB_BUSY", $sformatf("周边 %0d 写回引擎忙时发生写回选择（§16）", p));
        if (p_wb_pick[p] && !vif.wb_valid[p])
          err("CHK_WB_TIMING", $sformatf("周边 %0d pick 之后下一拍 wb_valid=0（§16）", p));
        if (vif.wb_valid[p] && !p_wb_pick[p] && !p_wb_valid[p])
          err("CHK_WB_STRAY", $sformatf("周边 %0d 出现 wb_valid 但无 pick 且上一拍未在发送（§16）", p));
        if (p_wb_valid[p] && !p_wb_ready[p] && !vif.wb_valid[p])
          err("CHK_WB_VALID_DROP", $sformatf("周边 %0d 写回未握手就撤销 valid（§16）", p));
        if (p_wb_valid[p] && p_wb_last[p] && p_wb_ready[p] && vif.wb_valid[p])
          err("CHK_WB_AFTER_LAST", $sformatf("周边 %0d 末字握手之后仍 valid（§16）", p));
        if (p_wb_valid[p] && !p_wb_ready[p] &&
            (vif.wb_tid[p] !== p_wb_tid[p] || vif.wb_data[p] !== p_wb_data[p]))
          err("CHK_WB_HOLD_DATA", $sformatf("周边 %0d 写回握手前数据变化（§16）", p));
      end

      // ---------------------------------------------------------------- 6. 抢占请求（§10）
      for (int l = 0; l < NLANE; l++) begin
        automatic bit exp_pre = (p_pre_pick && p_pre_lane_oh[l]) || (p_pre_req[l] && !p_pre_ack[l]);
        if (p_pre_pick && p_pre_req[l] && p_pre_lane_oh[l])
          err("CHK_PRE_BUSY", $sformatf("lane %0d 抢占进行中又选中为抢占 lane（§10）", l));
        if (vif.pre_req[l] !== exp_pre)
          err("CHK_PRE_TIMING", $sformatf("lane %0d pre_req=%b 期望 %b（§10）", l, vif.pre_req[l], exp_pre));
      end

      // ---------------------------------------------------------------- 本拍的 pick 记录
      // 同拍 pick 由探针给出，供下一拍检查；此处保存 t 拍的 pick 记录。
      // (见下方 pick 采样段)
      save_prev();
      // 上一拍 pick 信息在 save_prev 之后由 pick 段覆盖
    end

    // ---- pick 探针采样（每拍都要更新，供下一拍使用）
    p_sch_pick    = vif.prb_sch_pick;
    p_sch_lane_oh = lane_oh(vif.prb_sch_lane);
    p_cpl_pick    = vif.prb_cpl_pick;
    p_pre_pick    = vif.prb_pre_pick;
    p_pre_lane_oh = lane_oh(vif.prb_pre_lane);
    for (int p = 0; p < NPERI; p++) begin
      p_ext_pick[p] = vif.prb_ext_pick[p];
      p_wb_pick[p]  = vif.prb_wb_pick[p];
      if (vif.rst_n === 1'b1 && vif.prb_ext_pick[p]) n_ext_pick++;
      if (vif.rst_n === 1'b1 && vif.prb_wb_pick[p])  n_wb_pick++;
    end
    if (vif.rst_n === 1'b1) begin
      if (vif.prb_sch_pick) n_sch_pick++;
      if (vif.prb_cpl_pick) n_cpl_pick++;
      if (vif.prb_pre_pick) n_pre_pick++;
      if (vif.rst_n === 1'b1 && vif.disp_valid != '0 && vif.disp_hdr != '0) n_hdr++;
    end
  end

  final $display("[CHK_STAT] cycles=%0d ext_pick=%0d sch_pick=%0d cpl_pick=%0d wb_pick=%0d pre_pick=%0d disp_hdr_beats=%0d",
                 cyc, n_ext_pick, n_sch_pick, n_cpl_pick, n_wb_pick, n_pre_pick, n_hdr);
endmodule
