// 写法样例 eot（收尾检查）。Form=eot，运行中只计数、在前提成立时 chk_act，final 块里用立即断言判定。
// 本行 Property 说"最终会完成"、又没有给出界时用它；给了界就是有界超时（disp_qualified.sv 的写法），不要编一个界。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_LIVE_901  Spec_Ref=§89
//   Property=仿真结束时，每个被接收的请求都已完成：接收数等于完成数。
//   Preconditions=请求被接收（in 握手）。
//   signal_map（全部 comb，都是 DUT 端口）：in_valid、in_ready、out_valid、out_ready
//
// 要点：
// - final 块之间的先后没有定义，chk_report 的统计行可能先于这里的失败打印；工具以 [CHK:...] 失败行为准，
//   所以 chk_act 必须在运行中调用，不能放进 final。
// - final 里只读运行中攒下的变量，不读 DUT 信号（仿真已结束，信号值没有意义）。
// - 计数随复位清零：DUT 复位后不再有在途请求，checker 的模型跟着从空开始。
// - 本行 Preconditions 还带别的条件（例如"环境已履行某项义务"）时，那个条件也要有 Map_Keys 里的概念并写进计数条件；
//   本行 Map_Keys 里没有（不管 signal_map 有没有）就对这一行 remap（每行一次，第二次转 pending）。
// - UVM 环境里已有 chk_env 时，收尾检查也可以写在 tracker 的 check_phase 里（见 uvm_comp_tracker.sv）。
module chk_live_901_drain (
  input logic clk,
  input logic rst_n,
  input logic in_valid,   // in_valid（1，comb）
  input logic in_ready,   // in_ready（1，comb）
  input logic out_valid,  // out_valid（1，comb）
  input logic out_ready   // out_ready（1，comb）
);
  import chk_pkg::*;

  bit              on_;
  longint unsigned acc_n;  // 复位以来接收的请求数
  longint unsigned cpl_n;  // 复位以来完成的请求数

  initial begin
    chk_register("CHK_LIVE_901");
    on_ = chk_on("CHK_LIVE_901");
  end

  always @(posedge clk) begin
    if (rst_n !== 1'b1 || !on_) begin
      acc_n = 0;
      cpl_n = 0;
    end else begin
      c_CHK_LIVE_901: cover (in_valid === 1'b1 && in_ready === 1'b1);
      if (in_valid === 1'b1 && in_ready === 1'b1) begin
        chk_act("CHK_LIVE_901");
        acc_n++;
      end
      if (out_valid === 1'b1 && out_ready === 1'b1) cpl_n++;
    end
  end

  final begin
    if (on_) begin
      // Property"仿真结束时……接收数等于完成数"
      a_CHK_LIVE_901: assert (acc_n == cpl_n)
        else chk_fail("CHK_LIVE_901", $sformatf("end of test: %0d request(s) accepted, %0d completed", acc_n, cpl_n));
    end
  end
endmodule

bind demo_dut chk_live_901_drain u_chk_live_901 (
  .clk       (clk),
  .rst_n     (rst_n),
  .in_valid  (in_valid),
  .in_ready  (in_ready),
  .out_valid (out_valid),
  .out_ready (out_ready)
);
