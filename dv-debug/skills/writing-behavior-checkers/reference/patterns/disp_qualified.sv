// 写法样例 DISP（资源可用到派发）。Form=sva_bind，带前提的等待计数器。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_DISP_901  Spec_Ref=§93
//   Property=工作模式为 ACTIVE、存在空闲表项、且输入队列非空的状态持续时，N 拍内必须派发
//            （N=0：前提成立的那一拍就必须派发）。
//   Preconditions=第 t 拍开始时工作模式为 ACTIVE；存在空闲表项；输入队列非空。  Threshold=0@§93
//   signal_map（全部 comb）：
//     工作模式（IDLE=0 ACTIVE=1 FLUSH=2） -> mode_q（2）       编码取自概念名里的括号
//     表项状态                            -> ent_state（2x8）  编码取自 doc 的状态表：0=FREE
//     输入队列非空                        -> inq_nempty（1）
//     派发事件                            -> issue_go（1）
//
// 本样例实现的读法：前提连续成立的拍数计数，发生派发或前提中断都清零；前提已连续成立 N 拍、本拍仍成立却
// 没有派发，就失败。前提中断后重新计数。
// 本行 Property 说的若是"每个请求到达后 N 拍内派发"（中途前提中断也不重新计时），那是按请求计时，用
// lat_exact.sv 的到期拍队列写法。Property 和 Switches 看不出是哪种读法时，这一行 pending，不要自己选。
//
// 要点：
// - 前提的每个组成部分都是一个映射好的信号，由 checker 自己组合（这里的 has_free、pre），不用 RTL 合成的使能。
// - 前提里的"存在""全部"在 always_comb 里用循环算；并发断言里只引用算好的标量。
// - 只检查"必须发生"。"资源不可用时不得派发"是另一行（GATE 写法），"派发给谁"是 ARB 写法。
// - LIVE 的有界超时、ISO、QSC 的"必须转移"同样写，前提照本行 Preconditions。
module chk_disp_901_issue (
  input logic       clk,
  input logic       rst_n,
  input logic [1:0] mode_q,         // 工作模式（IDLE=0 ACTIVE=1 FLUSH=2）（2，comb）
  input logic [1:0] ent_state [8],  // 表项状态（2x8，comb）
  input logic       inq_nempty,     // 输入队列非空（1，comb）
  input logic       issue_go        // 派发事件（1，comb）
);
  import chk_pkg::*;

  localparam logic [1:0] MODE_ACTIVE = 2'd1;  // 概念名里的编码 ACTIVE=1
  localparam logic [1:0] ENT_FREE    = 2'd0;  // doc §93 表项状态表：0=FREE（示意）

  bit          on_;
  int          n_;        // Threshold 0@§93
  logic        has_free;  // 前提组成部分：存在空闲表项
  logic        pre;       // 本拍前提全部成立
  int unsigned wait_n;    // 前提已连续成立却没有派发的拍数（不含本拍）

  initial begin
    chk_register("CHK_DISP_901");
    on_ = chk_on("CHK_DISP_901");
    n_  = chk_max("CHK_DISP_901", 0);
  end

  always_comb begin
    has_free = 1'b0;
    foreach (ent_state[e])
      if (ent_state[e] == ENT_FREE) has_free = 1'b1;
    pre = (mode_q == MODE_ACTIVE) && has_free && (inq_nempty === 1'b1);
  end

  always_ff @(posedge clk) begin
    if (rst_n !== 1'b1)                 wait_n <= 0;
    else if (pre && issue_go !== 1'b1)  wait_n <= wait_n + 1;
    else                                wait_n <= 0;
  end

  c_CHK_DISP_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) pre)
    chk_act("CHK_DISP_901");

  // 已等了 n_ 拍（wait_n 不含本拍）还没派发，本拍必须派发
  a_CHK_DISP_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
    pre && wait_n >= n_ |-> issue_go === 1'b1)
    else chk_fail("CHK_DISP_901", $sformatf("preconditions held %0d cycle(s) without issue (N=%0d): mode=%0d inq_nempty=%b",
                                            $sampled(wait_n) + 1, n_, $sampled(mode_q), $sampled(inq_nempty)));
endmodule

bind demo_dut chk_disp_901_issue u_chk_disp_901 (
  .clk        (clk),
  .rst_n      (rst_n),
  .mode_q     (mode_q),
  .ent_state  (ent_state),
  .inq_nempty (inq_nempty),
  .issue_go   (issue_go)
);
