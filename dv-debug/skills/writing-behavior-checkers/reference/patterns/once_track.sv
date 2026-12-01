// 写法样例 ONCE（恰好一次）。Form=sva_bind，按 tag 的关联数组：运行中查"不重复完成、不凭空完成"，
// final 块里查"没有遗漏"。STATUS（每事务记录观测到的条件，完成时比对）也用这种按 ID 的记录。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_ONCE_901  Spec_Ref=§96
//   Property=每个被接收的请求（按 tag）恰好完成一次：不重复完成，不凭空完成；仿真结束时没有未完成的请求。
//   Preconditions=请求被接收（in 握手）。  Switches=same_cycle=no@§96（同拍接收的请求不能同拍完成）
//   signal_map（全部 comb，都是 DUT 端口）：in_valid、in_ready、in_tag（8）、out_valid、out_ready、out_tag（8）
//
// 要点：
// - 一个 Chk_ID 有几条断言时，主断言叫 a_<ID>，其余叫 a_<ID>_<后缀>，每条额外断言旁边注释它实现的 Property 原句
//   （这里 a_CHK_ONCE_901_eot 实现"仿真结束时没有未完成的请求"）。
// - 账本随复位清空：DUT 复位后不再有在途请求，checker 的模型跟着从空开始。
// - final 块之间的先后没有定义，chk_report 的统计行可能先打印；工具以 [CHK:...] 失败行为准，所以 chk_act
//   必须在运行中调用，不能留到 final 里。
module chk_once_901_tag (
  input logic       clk,
  input logic       rst_n,
  input logic       in_valid,   // in_valid（1，comb）
  input logic       in_ready,   // in_ready（1，comb）
  input logic [7:0] in_tag,     // in_tag（8，comb）
  input logic       out_valid,  // out_valid（1，comb）
  input logic       out_ready,  // out_ready（1，comb）
  input logic [7:0] out_tag     // out_tag（8，comb）
);
  import chk_pkg::*;

  bit              on_;
  longint unsigned cyc;
  longint unsigned open_at [bit [7:0]];  // 未完成的 tag -> 被接收的拍号

  initial begin
    chk_register("CHK_ONCE_901");
    on_ = chk_on("CHK_ONCE_901");
  end

  always @(posedge clk) begin
    if (rst_n !== 1'b1 || !on_) begin
      cyc = 0;
      open_at.delete();
    end else begin
      // Switches same_cycle=no：先处理本拍的完成，再登记本拍的接收
      if (out_valid === 1'b1 && out_ready === 1'b1) begin
        // Property"不重复完成，不凭空完成"
        a_CHK_ONCE_901: assert (open_at.exists(out_tag))
          else chk_fail("CHK_ONCE_901", $sformatf("completion of tag %0d which is not outstanding (duplicate or never accepted)",
                                                  out_tag));
        open_at.delete(out_tag);
      end
      c_CHK_ONCE_901: cover (in_valid === 1'b1 && in_ready === 1'b1);
      if (in_valid === 1'b1 && in_ready === 1'b1) begin
        chk_act("CHK_ONCE_901");
        open_at[in_tag] = cyc;
      end
      cyc++;
    end
  end

  final begin
    bit [7:0] t;
    if (on_) begin
      // Property"仿真结束时没有未完成的请求"
      a_CHK_ONCE_901_eot: assert (open_at.size() == 0)
        else begin
          void'(open_at.first(t));
          chk_fail("CHK_ONCE_901", $sformatf("end of test: %0d accepted request(s) never completed, e.g. tag %0d accepted at cycle %0d",
                                             open_at.size(), t, open_at[t]));
        end
    end
  end
endmodule

bind demo_dut chk_once_901_tag u_chk_once_901 (
  .clk       (clk),
  .rst_n     (rst_n),
  .in_valid  (in_valid),
  .in_ready  (in_ready),
  .in_tag    (in_tag),
  .out_valid (out_valid),
  .out_ready (out_ready),
  .out_tag   (out_tag)
);
