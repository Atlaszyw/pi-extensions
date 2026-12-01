// 写法样例 RACE（同拍冲突的裁决）。Form=sva_bind，认出同拍组合，按本行写明的生效顺序判定下一拍的结果；
// 每种组合配一条 cover，主组合是 c_<ID>，其余叫 c_<ID>_<组合名>。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_RACE_901  Spec_Ref=§90
//   Property=输出握手置位 INT_STAT.DONE 与软件写 INT_STAT（wdata[0]=1，写 1 清零）发生在同一拍时，置位优先：
//            下一拍 INT_STAT.DONE 为 1。
//   Preconditions=同一拍既有输出握手，又有对 INT_STAT 的写且 wdata[0]=1。  Switches=winner=hw_set@§90
//   signal_map（全部 comb）：
//     out_valid、out_ready、reg_wr、reg_addr（8）、reg_wdata（32）、CSR INT_STAT.DONE -> int_stat_q[0]
//
// 要点：
// - 谁赢只来自本行（这里 Switches winner=hw_set）；本行没写谁赢时，这一行 pending，不按"常见做法"选。
// - `|=>` 是本行 Property 的"下一拍"，不是阈值；Property 写明的拍数照写，不经 chk_max。
// - CSR 地址取自 doc 的 CSR 表（`sections --show`），写成 localparam 并注明出处。
// - 只有单个事件的组合（set_only、w1c_only）只做 cover，用来确认激励真的分别打到了；它们的结果是别的行的事。
module chk_race_901_int_w1c (
  input logic        clk,
  input logic        rst_n,
  input logic        out_valid,     // out_valid（1，comb）
  input logic        out_ready,     // out_ready（1，comb）
  input logic        reg_wr,        // reg_wr（1，comb）
  input logic [7:0]  reg_addr,      // reg_addr（8，comb）
  input logic [31:0] reg_wdata,     // reg_wdata（32，comb）
  input logic        int_stat_q_0   // CSR INT_STAT.DONE（Signal int_stat_q[0]，1，comb）
);
  import chk_pkg::*;

  localparam logic [7:0] A_INT_STAT = 8'h1C;  // doc §90 CSR 表中 INT_STAT 的地址（示意值）

  bit   on_;
  logic set_ev;  // 硬件置位：输出握手
  logic w1c_ev;  // 软件写 1 清零 DONE 位

  initial begin
    chk_register("CHK_RACE_901");
    on_ = chk_on("CHK_RACE_901");
  end

  assign set_ev = out_valid === 1'b1 && out_ready === 1'b1;
  assign w1c_ev = reg_wr === 1'b1 && reg_addr == A_INT_STAT && reg_wdata[0] === 1'b1;

  c_CHK_RACE_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) set_ev && w1c_ev)
    chk_act("CHK_RACE_901");
  c_CHK_RACE_901_set_only: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) set_ev && !w1c_ev);
  c_CHK_RACE_901_w1c_only: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) !set_ev && w1c_ev);

  // Switches winner=hw_set：同拍时置位优先，下一拍 DONE 必须为 1
  a_CHK_RACE_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
    set_ev && w1c_ev |=> int_stat_q_0 === 1'b1)
    else chk_fail("CHK_RACE_901", $sformatf("cycle after same-cycle DONE set and W1C write: INT_STAT.DONE=%b, expected 1 (set wins)",
                                            $sampled(int_stat_q_0)));
endmodule

bind demo_dut chk_race_901_int_w1c u_chk_race_901 (
  .clk          (clk),
  .rst_n        (rst_n),
  .out_valid    (out_valid),
  .out_ready    (out_ready),
  .reg_wr       (reg_wr),
  .reg_addr     (reg_addr),
  .reg_wdata    (reg_wdata),
  .int_stat_q_0 (int_stat_q[0])
);
