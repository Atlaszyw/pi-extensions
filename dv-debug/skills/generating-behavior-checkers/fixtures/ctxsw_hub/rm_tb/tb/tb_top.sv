module tb_top;
  import uvm_pkg::*;
  import ctxsw_hub_pkg::*;
  import ctxsw_hub_env_pkg::*;

  logic clk = 0;
  always #5 clk = ~clk;

  ctxsw_hub_if vif(clk);

  // DUT 的 cpl_status 可能声明成 logic [3:0] 或 status_e，经中间线连接，两种都能连上接口里的枚举
  wire [3:0] cpl_status_w;
  assign vif.cpl_status = status_e'(cpl_status_w);

  ctxsw_hub u_dut (
    .clk           (clk),
    .rst_n         (vif.rst_n),
    .hcmd_valid    (vif.hcmd_valid),
    .hcmd_ready    (vif.hcmd_ready),
    .hcmd_tid      (vif.hcmd_tid),
    .hcmd_prio     (vif.hcmd_prio),
    .hcmd_pmask    (vif.hcmd_pmask),
    .hcmd_lmask    (vif.hcmd_lmask),
    .hcmd_bar      (vif.hcmd_bar),
    .abort_valid   (vif.abort_valid),
    .abort_tid     (vif.abort_tid),
    .ctrl_pause    (vif.ctrl_pause),
    .csr_valid     (vif.csr_valid),
    .csr_ready     (vif.csr_ready),
    .csr_write     (vif.csr_write),
    .csr_addr      (vif.csr_addr),
    .csr_wdata     (vif.csr_wdata),
    .csr_rvalid    (vif.csr_rvalid),
    .csr_rdata     (vif.csr_rdata),
    .irq           (vif.irq),
    .ext_req       (vif.ext_req),
    .ext_tid       (vif.ext_tid),
    .ext_ack       (vif.ext_ack),
    .ext_cancel    (vif.ext_cancel),
    .rsp_valid     (vif.rsp_valid),
    .rsp_ready     (vif.rsp_ready),
    .rsp_data      (vif.rsp_data),
    .rsp_last      (vif.rsp_last),
    .rsp_err       (vif.rsp_err),
    .disp_valid    (vif.disp_valid),
    .disp_ready    (vif.disp_ready),
    .disp_hdr      (vif.disp_hdr),
    .disp_data     (vif.disp_data),
    .disp_last     (vif.disp_last),
    .disp_crc      (vif.disp_crc),
    .exec_done     (vif.exec_done),
    .exec_err      (vif.exec_err),
    .res_valid     (vif.res_valid),
    .res_ready     (vif.res_ready),
    .res_peri      (vif.res_peri),
    .res_data      (vif.res_data),
    .res_last      (vif.res_last),
    .wb_valid      (vif.wb_valid),
    .wb_ready      (vif.wb_ready),
    .wb_tid        (vif.wb_tid),
    .wb_data       (vif.wb_data),
    .wb_last       (vif.wb_last),
    .wb_err        (vif.wb_err),
    .pwr_req       (vif.pwr_req),
    .pwr_ack       (vif.pwr_ack),
    .kill_req      (vif.kill_req),
    .kill_ack      (vif.kill_ack),
    .pre_req       (vif.pre_req),
    .pre_ack       (vif.pre_ack),
    .pre_nack      (vif.pre_nack),
    .spill_valid   (vif.spill_valid),
    .spill_ready   (vif.spill_ready),
    .spill_data    (vif.spill_data),
    .spill_last    (vif.spill_last),
    .cpl_valid     (vif.cpl_valid),
    .cpl_ready     (vif.cpl_ready),
    .cpl_tid       (vif.cpl_tid),
    .cpl_status    (cpl_status_w),
    .cpl_nwords    (vif.cpl_nwords),
    .cpl_npre      (vif.cpl_npre),
    .trc_valid     (vif.trc_valid),
    .trc_ready     (vif.trc_ready),
    .trc_tid       (vif.trc_tid),
    .trc_lane      (vif.trc_lane),
    .trc_resume    (vif.trc_resume),
    .prb_cq_enq    (vif.prb_cq_enq),
    .prb_cq_src    (vif.prb_cq_src),
    .prb_adm_valid (vif.prb_adm_valid),
    .prb_adm_slot  (vif.prb_adm_slot),
    .prb_adm_q     (vif.prb_adm_q),
    .prb_ext_pick  (vif.prb_ext_pick),
    .prb_ext_slot  (vif.prb_ext_slot),
    .prb_wb_pick   (vif.prb_wb_pick),
    .prb_wb_slot   (vif.prb_wb_slot),
    .prb_sch_pick  (vif.prb_sch_pick),
    .prb_sch_slot  (vif.prb_sch_slot),
    .prb_sch_lane  (vif.prb_sch_lane),
    .prb_pre_pick  (vif.prb_pre_pick),
    .prb_pre_lane  (vif.prb_pre_lane),
    .prb_cpl_pick  (vif.prb_cpl_pick),
    .prb_cpl_slot  (vif.prb_cpl_slot)
  );

  initial begin
    vif.rst_n = 1'b0;
    uvm_config_db#(virtual ctxsw_hub_if)::set(null, "*", "vif", vif);
    run_test("ctxsw_hub_test");
  end
endmodule
