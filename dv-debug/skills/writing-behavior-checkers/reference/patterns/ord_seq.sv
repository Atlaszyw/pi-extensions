// 写法样例 ORD（跨接口事务的先后顺序）。Form=sva_bind，按 ID 的序号队列：X 发生时把序号（tag）排进该 ID 的
// 队列，Y 发生时必须正好是队头。模块里可以用队列和关联数组，按 ID 跟踪不需要 uvm_comp。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_ORD_901  Spec_Ref=§88
//   Property=同一 id 的完成顺序与接收顺序一致；完成不得早于接收。
//   Preconditions=该 id 有已接收、未完成的请求。  Switches=match=id@§88;strict=yes@§88（同拍接收的不能同拍完成）
//   signal_map（全部 comb，都是 DUT 端口）：
//     in_valid、in_ready、in_id（4）、in_tag（8）、out_valid、out_ready、out_id（4）、out_tag（8）
//
// 要点：
// - 同拍先后只按本行 Switches：strict=yes 时先处理本拍的 Y、再登记本拍的 X；允许同拍时反过来；Switches 没写、
//   而同拍可能发生时，这一行 pending。
// - "完成不得早于接收"（队列为空时来了 Y）同样是失败，但不计激活：激活只计前提成立（队列非空）的 Y。
// - 完成端没有 tag、只有别的编号时，在 X 处记下那个编号对应的序号，Y 处比的是序号；记什么、比什么只看本行
//   Property 和 Map_Keys，Map_Keys 里没有（不管 signal_map 有没有）就对这一行 remap（每行一次，第二次转 pending）。
module chk_ord_901_per_id (
  input logic       clk,
  input logic       rst_n,
  input logic       in_valid,   // in_valid（1，comb）
  input logic       in_ready,   // in_ready（1，comb）
  input logic [3:0] in_id,      // in_id（4，comb）
  input logic [7:0] in_tag,     // in_tag（8，comb）
  input logic       out_valid,  // out_valid（1，comb）
  input logic       out_ready,  // out_ready（1，comb）
  input logic [3:0] out_id,     // out_id（4，comb）
  input logic [7:0] out_tag     // out_tag（8，comb）
);
  import chk_pkg::*;

  bit       on_;
  bit [7:0] order [16][$];  // Switches match=id：每个 id 一个队列，按接收顺序排的 tag

  initial begin
    chk_register("CHK_ORD_901");
    on_ = chk_on("CHK_ORD_901");
  end

  always @(posedge clk) begin
    if (rst_n !== 1'b1 || !on_) begin
      foreach (order[i]) order[i].delete();
    end else begin
      // Switches strict=yes：先处理本拍的完成
      if (out_valid === 1'b1 && out_ready === 1'b1) begin
        c_CHK_ORD_901: cover (order[out_id].size() != 0);
        if (order[out_id].size() != 0) chk_act("CHK_ORD_901");
        // Property"完成顺序与接收顺序一致；完成不得早于接收"
        a_CHK_ORD_901: assert (order[out_id].size() != 0 && order[out_id][0] == out_tag)
          else chk_fail("CHK_ORD_901", order[out_id].size() == 0
                        ? $sformatf("id=%0d tag=%0d completed with nothing outstanding (completion before acceptance)",
                                    out_id, out_tag)
                        : $sformatf("id=%0d tag=%0d completed, expected tag=%0d (oldest of %0d outstanding)",
                                    out_id, out_tag, order[out_id][0], order[out_id].size()));
        if (order[out_id].size() != 0) void'(order[out_id].pop_front());
      end
      // 再登记本拍的接收
      if (in_valid === 1'b1 && in_ready === 1'b1) order[in_id].push_back(in_tag);
    end
  end
endmodule

bind demo_dut chk_ord_901_per_id u_chk_ord_901 (
  .clk       (clk),
  .rst_n     (rst_n),
  .in_valid  (in_valid),
  .in_ready  (in_ready),
  .in_id     (in_id),
  .in_tag    (in_tag),
  .out_valid (out_valid),
  .out_ready (out_ready),
  .out_id    (out_id),
  .out_tag   (out_tag)
);
