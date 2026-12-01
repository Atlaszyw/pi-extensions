// 写法样例 CNT（计数器作判据）。Form=sva_bind，影子计数器：checker 从映射好的事件自己数，每拍与 DUT 的
// 计数 CSR 比对。EFFECT（"事件后下一拍寄存器变成某值"）、STARVE 的单调性也是这种"自己维护期望值、每拍比对"的写法。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_CNT_901  Spec_Ref=§98
//   Property=DONE_CNT 等于复位或上次写清零以来输出握手的次数（模 2^16）。
//   Preconditions=无。  Switches=wrap=mod2^16@§98;clear_on_write=yes@§98;clr_inc=one@§98
//   signal_map（全部 comb）：
//     out_valid、out_ready、reg_wr、reg_addr（8）、CSR DONE_CNT -> stat_q[2]（16）
//
// 要点：
// - 回绕、饱和、写清零、"同拍写清零与递增"的结果，全都只按本行 Switches 写，代码里每个分支旁注释它对应的 Switch。
//   本例的 clr_inc=one 只是这一行假想的选择，不是通用规定；Switches 没规定同拍怎么办、而同拍可能发生时，
//   这一行 pending，不要自己选。
// - Signal 带下标（stat_q[2]、cfg_q[0]）时，端口名把下标写进名字（stat_q_2），bind 里连 `.stat_q_2(stat_q[2])`。
// - CSR 地址是 doc 的常数：用 `chkgen.py sections --dir=<chk> --show=<CSR 表所在小节>` 查 doc，写成 localparam
//   并注明出处，不从 RTL 抄。
// - 对齐：CSR 概念 Align=comb 表示第 t 拍读到的是"第 t 拍开始时"的值；影子计数器在时钟沿用 <= 更新，
//   第 t 拍的值同样是"第 t 拍开始时"的值，所以直接逐拍相等比较。
// - 激活：Preconditions 为"无"，按 conventions.md 第 4 节第 3 条，激活计触发检查的事件，这里是被数的输出握手；
//   没有事件时比对只是 0==0，不算激活。
module chk_cnt_901_done_cnt (
  input logic        clk,
  input logic        rst_n,
  input logic        out_valid,  // out_valid（1，comb）
  input logic        out_ready,  // out_ready（1，comb）
  input logic        reg_wr,     // reg_wr（1，comb）
  input logic [7:0]  reg_addr,   // reg_addr（8，comb）
  input logic [15:0] stat_q_2    // CSR DONE_CNT（Signal stat_q[2]，16，comb）
);
  import chk_pkg::*;

  localparam logic [7:0] A_DONE_CNT = 8'h18;  // doc §98 CSR 表中 DONE_CNT 的地址（示意值）

  bit          on_;
  logic        ev;      // 被数的事件：输出握手
  logic        clr;     // 写清零
  logic [15:0] shadow;  // 期望的 DONE_CNT

  initial begin
    chk_register("CHK_CNT_901");
    on_ = chk_on("CHK_CNT_901");
  end

  assign ev  = out_valid === 1'b1 && out_ready === 1'b1;
  assign clr = reg_wr === 1'b1 && reg_addr == A_DONE_CNT;  // Switches clear_on_write=yes

  always_ff @(posedge clk) begin
    if (rst_n !== 1'b1) shadow <= '0;
    else if (clr)       shadow <= ev ? 16'd1 : 16'd0;  // Switches clr_inc=one：同拍清零与递增结果为 1（clr_inc=zero 时写 16'd0）
    else if (ev)        shadow <= shadow + 16'd1;      // Switches wrap=mod2^16：自然回绕（饱和时写 (shadow == '1) ? shadow : shadow + 1）
  end

  c_CHK_CNT_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) ev)
    chk_act("CHK_CNT_901");

  a_CHK_CNT_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) stat_q_2 === shadow)
    else chk_fail("CHK_CNT_901", $sformatf("DONE_CNT=%0d, expected %0d", $sampled(stat_q_2), $sampled(shadow)));
endmodule

bind demo_dut chk_cnt_901_done_cnt u_chk_cnt_901 (
  .clk       (clk),
  .rst_n     (rst_n),
  .out_valid (out_valid),
  .out_ready (out_ready),
  .reg_wr    (reg_wr),
  .reg_addr  (reg_addr),
  .stat_q_2  (stat_q[2])
);
