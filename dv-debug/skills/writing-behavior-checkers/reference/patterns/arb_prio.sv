// 写法样例 ARB（grant 优先级与资格）。Form=sva_bind，在仲裁器边界上做组合检查：直接读"有资格"和"优先级"，
// 只检查授权结果与它们一致，不重算资格和优先级本身是怎么来的。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_ARB_901  Spec_Ref=§94
//   Property=授权拍所选请求者必须有资格；不得存在 pri 更高的有资格请求者；pri 相同时所选者的 age 最大（等得最久）。
//   Preconditions=第 t 拍发生授权。  Switches=tie=oldest@§94
//   signal_map（全部 comb）：
//     请求有资格 -> req_elig（8，每请求者一位）  请求优先级 -> req_pri（2x8）  请求等待时长 -> req_age（8x8）
//     授权事件   -> gnt_valid（1）                授权对象   -> gnt_idx（3）
//
// 要点：
// - 违规种类算成一个编号 bad（0 合规），一条断言判 bad==0，消息里带 bad、所选者和"本该被选"的那个。
// - 同级规则只按本行 Property / Switches 写。两者都没写同级怎么选时，不检查同级（去掉 bad=3 那段），
//   不要自己选一种。
// - 轮转（例如 Switches 写"两方都有资格时选上次的另一方"）要一个记录上次的寄存器：
//     always_ff @(posedge clk) if (rst_n !== 1'b1) last <= <Switches 规定的复位值>; else if (gnt) last <= who;
//   前提 `both_elig && gnt`，性质 `who != last`。复位值 Switches 没写时，这一行 pending。
module chk_arb_901_pri (
  input logic       clk,
  input logic       rst_n,
  input logic [7:0] req_elig,     // 请求有资格（8，comb）
  input logic [1:0] req_pri [8],  // 请求优先级（2x8，comb）
  input logic [7:0] req_age [8],  // 请求等待时长（8x8，comb）
  input logic       gnt_valid,    // 授权事件（1，comb）
  input logic [2:0] gnt_idx       // 授权对象（3，comb）
);
  import chk_pkg::*;

  bit on_;
  int bad;  // 0 合规；1 所选者无资格；2 有 pri 更高的有资格者；3 同 pri 有 age 更大的有资格者
  int who;  // bad 为 2 或 3 时，本该被选的请求者

  initial begin
    chk_register("CHK_ARB_901");
    on_ = chk_on("CHK_ARB_901");
  end

  always_comb begin
    bad = 0;
    who = -1;
    // Property"所选请求者必须有资格"
    if (req_elig[gnt_idx] !== 1'b1) bad = 1;
    // Property"不得存在 pri 更高的有资格请求者"
    for (int s = 0; s < 8; s++)
      if (bad == 0 && req_elig[s] === 1'b1 && req_pri[s] > req_pri[gnt_idx]) begin
        bad = 2;
        who = s;
      end
    // Switches tie=oldest：pri 相同时选 age 最大者
    for (int s = 0; s < 8; s++)
      if (bad == 0 && req_elig[s] === 1'b1 && req_pri[s] == req_pri[gnt_idx] && req_age[s] > req_age[gnt_idx]) begin
        bad = 3;
        who = s;
      end
  end

  c_CHK_ARB_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) gnt_valid === 1'b1)
    chk_act("CHK_ARB_901");

  a_CHK_ARB_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
    gnt_valid === 1'b1 |-> bad == 0)
    else chk_fail("CHK_ARB_901", $sformatf("granted %0d, bad=%0d (1=not eligible 2=higher pri eligible 3=older same pri), %0d should win, elig=%b",
                                           $sampled(gnt_idx), $sampled(bad), $sampled(who), $sampled(req_elig)));
endmodule

bind demo_dut chk_arb_901_pri u_chk_arb_901 (
  .clk       (clk),
  .rst_n     (rst_n),
  .req_elig  (req_elig),
  .req_pri   (req_pri),
  .req_age   (req_age),
  .gnt_valid (gnt_valid),
  .gnt_idx   (gnt_idx)
);
