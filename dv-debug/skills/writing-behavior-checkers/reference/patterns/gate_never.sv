// 写法样例 GATE（门控：禁止条件下不得发生）。Form=sva_bind，并发断言 `cond |-> !event`，按编号逐个展开。
// 假想 DUT demo_dut，假想的行和映射（示意，不来自任何真实 doc 或 DUT）：
//
//   Chk_ID=CHK_GATE_901  Spec_Ref=§91
//   Property=通道 c 被暂停的拍，不得发起通道 c 的取数。
//   Preconditions=通道 c 被暂停。
//   signal_map（Scope 全为空 = DUT 顶层）：
//     通道暂停 -> ch_paused  Width 1x4（unpacked，每通道一个元素）  Align comb
//     取数发起 -> fetch_go   Width 4（packed，每通道一位）          Align comb
//
// 要点：
// - 激活（c_ / chk_act）计的是"禁止条件成立"的拍，不是被禁止的事件：DUT 合规时被禁止的事件从不出现，
//   拿它当前提，act 永远是 0。
// - 不按编号的门控（例如"模式不为 ACTIVE 时不派发"）去掉 for，直接写一条 `cond |-> !event`。
module chk_gate_901_paused (
  input logic       clk,            // DUT 的时钟端口
  input logic       rst_n,          // env.toml reset（active=low）
  input logic       ch_paused [4],  // 通道暂停（1x4，comb）
  input logic [3:0] fetch_go        // 取数发起（4，comb）
);
  import chk_pkg::*;

  bit on_;  // +CHK_OFF 开关。chk_on() 会打印 warning（有副作用），只在 initial 里调一次，结果存起来

  initial begin
    chk_register("CHK_GATE_901");
    on_ = chk_on("CHK_GATE_901");
  end

  for (genvar c = 0; c < 4; c++) begin : g_ch
    // 前提（Preconditions"通道 c 被暂停"）：每拍、每个 c 各计一次激活
    c_CHK_GATE_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
      ch_paused[c] === 1'b1)
      chk_act("CHK_GATE_901");

    // 性质（Property"不得发起通道 c 的取数"）
    a_CHK_GATE_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
      ch_paused[c] === 1'b1 |-> fetch_go[c] === 1'b0)
      else chk_fail("CHK_GATE_901", $sformatf("ch=%0d: ch_paused=1 but fetch_go=%b", c, $sampled(fetch_go[c])));
  end
endmodule

bind demo_dut chk_gate_901_paused u_chk_gate_901 (
  .clk       (clk),
  .rst_n     (rst_n),
  .ch_paused (ch_paused),
  .fetch_go  (fetch_go)
);
