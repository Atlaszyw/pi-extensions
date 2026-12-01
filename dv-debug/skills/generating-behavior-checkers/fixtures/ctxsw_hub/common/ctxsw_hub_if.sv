// ctxsw_hub 全部信号。顶层模块 ctxsw_hub 的端口与这里的信号一一同名、同宽，
// 端口列表用 (input clk, 其余按本文件顺序) 声明，方向见注释：I 为 DUT 输入，O 为 DUT 输出。
interface ctxsw_hub_if(input logic clk);
  import ctxsw_hub_pkg::*;

  logic                rst_n;                  // I

  // 硬件命令
  logic                hcmd_valid;             // I
  logic                hcmd_ready;             // O
  logic [TID_W-1:0]    hcmd_tid;               // I
  logic [1:0]          hcmd_prio;              // I
  logic [NPERI-1:0]    hcmd_pmask;             // I
  logic [NLANE-1:0]    hcmd_lmask;             // I
  logic                hcmd_bar;               // I

  // 控制
  logic                abort_valid;            // I
  logic [TID_W-1:0]    abort_tid;              // I
  logic                ctrl_pause;             // I

  // CSR
  logic                csr_valid;              // I
  logic                csr_ready;              // O
  logic                csr_write;              // I
  logic [CAW-1:0]      csr_addr;               // I
  logic [DW-1:0]       csr_wdata;              // I
  logic                csr_rvalid;             // O
  logic [DW-1:0]       csr_rdata;              // O
  logic                irq;                    // O

  // 周边提取，每周边一组
  logic [NPERI-1:0]    ext_req;                // O
  logic [TID_W-1:0]    ext_tid   [NPERI];      // O
  logic [NPERI-1:0]    ext_ack;                // I
  logic [NPERI-1:0]    ext_cancel;             // O
  logic [NPERI-1:0]    rsp_valid;              // I
  logic [NPERI-1:0]    rsp_ready;              // O
  logic [DW-1:0]       rsp_data  [NPERI];      // I
  logic [NPERI-1:0]    rsp_last;               // I
  logic [NPERI-1:0]    rsp_err;                // I

  // 派发，每 lane 一组
  logic [NLANE-1:0]    disp_valid;             // O
  logic [NLANE-1:0]    disp_ready;             // I
  logic [NLANE-1:0]    disp_hdr;               // O
  logic [DW-1:0]       disp_data [NLANE];      // O
  logic [NLANE-1:0]    disp_last;              // O
  logic [NLANE-1:0]    disp_crc;               // O

  // 执行反馈
  logic [NLANE-1:0]    exec_done;              // I
  logic [NLANE-1:0]    exec_err;               // I

  // 结果回传
  logic [NLANE-1:0]    res_valid;              // I
  logic [NLANE-1:0]    res_ready;              // O
  logic [1:0]          res_peri  [NLANE];      // I
  logic [DW-1:0]       res_data  [NLANE];      // I
  logic [NLANE-1:0]    res_last;               // I

  // 写回周边
  logic [NPERI-1:0]    wb_valid;               // O
  logic [NPERI-1:0]    wb_ready;               // I
  logic [TID_W-1:0]    wb_tid    [NPERI];      // O
  logic [DW-1:0]       wb_data   [NPERI];      // O
  logic [NPERI-1:0]    wb_last;                // O
  logic [NPERI-1:0]    wb_err;                 // I

  // 周边电源
  logic [NPERI-1:0]    pwr_req;                // O
  logic [NPERI-1:0]    pwr_ack;                // I

  // 运行看门狗
  logic [NLANE-1:0]    kill_req;               // O
  logic [NLANE-1:0]    kill_ack;               // I

  // 抢占
  logic [NLANE-1:0]    pre_req;                // O
  logic [NLANE-1:0]    pre_ack;                // I
  logic [NLANE-1:0]    pre_nack;               // I
  logic [NLANE-1:0]    spill_valid;            // I
  logic [NLANE-1:0]    spill_ready;            // O
  logic [DW-1:0]       spill_data [NLANE];     // I
  logic [NLANE-1:0]    spill_last;             // I

  // 完成
  logic                cpl_valid;              // O
  logic                cpl_ready;              // I
  logic [TID_W-1:0]    cpl_tid;                // O
  status_e             cpl_status;             // O
  logic [NW_W-1:0]     cpl_nwords;             // O
  logic [NPRE_W-1:0]   cpl_npre;               // O

  // 跟踪
  logic                trc_valid;              // O
  logic                trc_ready;              // I
  logic [TID_W-1:0]    trc_tid;                // O
  logic [LANE_W-1:0]   trc_lane;               // O
  logic                trc_resume;             // O

  // 探针：只给决策结果
  logic                prb_cq_enq;             // O
  logic                prb_cq_src;             // O
  logic                prb_adm_valid;          // O
  logic [SLOT_W-1:0]   prb_adm_slot;           // O
  logic                prb_adm_q;              // O
  logic [NPERI-1:0]    prb_ext_pick;           // O
  logic [SLOT_W-1:0]   prb_ext_slot [NPERI];   // O
  logic [NPERI-1:0]    prb_wb_pick;            // O
  logic [SLOT_W-1:0]   prb_wb_slot  [NPERI];   // O
  logic                prb_sch_pick;           // O
  logic [SLOT_W-1:0]   prb_sch_slot;           // O
  logic [LANE_W-1:0]   prb_sch_lane;           // O
  logic                prb_pre_pick;           // O
  logic [LANE_W-1:0]   prb_pre_lane;           // O
  logic                prb_cpl_pick;           // O
  logic [SLOT_W-1:0]   prb_cpl_slot;           // O
endinterface
