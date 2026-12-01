// 写法样例 CANCEL（取消后无副作用）。Form=sva_bind，取消标记 + 后续事件检查：flush 命中在途请求时给它打上
// 标记，标记存在期间不得出现该请求不该有的效果；同一 id 被重新接收时标记清除。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_CANCEL_901  Spec_Ref=§97
//   Property=id 被 flush 之后、被重新接收之前，不得出现该 id 的写握手。
//   Preconditions=第 t 拍 flush 指向一个在途 id（已接收、未完成）。  Switches=scope=from_next@§97（flush 之后的拍起算）
//   signal_map（全部 comb，都是 DUT 端口）：
//     flush_valid、flush_id（4）、in_valid、in_ready、in_id（4）、out_valid、out_ready、out_id（4）、
//     wr_valid、wr_ready、wr_id（4）
//
// 要点：
// - 激活计的是"取消生效"（flush 命中在途请求），不是被禁止的效果：DUT 合规时效果从不出现。
// - flush 同一拍的效果算不算，只按本行 Switches：scope=from_next 是这里的写法；Switches 写明同拍也禁止时，
//   断言条件改成 `dead[wr_id] || (flush_valid && flush_id == wr_id)`；Switches 没写而同拍可能发生时，这一行 pending。
// - 被检查的效果要用 doc 的观测点（端口握手、计数 CSR、探针）来看，不用 RTL 里"已忽略""已存入"之类的判定信号。
module chk_cancel_901_no_wr (
  input logic       clk,
  input logic       rst_n,
  input logic       flush_valid,  // flush_valid（1，comb）
  input logic [3:0] flush_id,     // flush_id（4，comb）
  input logic       in_valid,     // in_valid（1，comb）
  input logic       in_ready,     // in_ready（1，comb）
  input logic [3:0] in_id,        // in_id（4，comb）
  input logic       out_valid,    // out_valid（1，comb）
  input logic       out_ready,    // out_ready（1，comb）
  input logic [3:0] out_id,       // out_id（4，comb）
  input logic       wr_valid,     // wr_valid（1，comb）
  input logic       wr_ready,     // wr_ready（1，comb）
  input logic [3:0] wr_id         // wr_id（4，comb）
);
  import chk_pkg::*;

  bit          on_;
  logic [15:0] live;  // 每个 id：已接收、未完成
  logic [15:0] dead;  // 每个 id：已被 flush、尚未重新接收
  logic        hit;   // 本拍 flush 命中在途 id

  initial begin
    chk_register("CHK_CANCEL_901");
    on_ = chk_on("CHK_CANCEL_901");
  end

  assign hit = flush_valid === 1'b1 && live[flush_id] === 1'b1;

  always_ff @(posedge clk) begin
    if (rst_n !== 1'b1) begin
      live <= '0;
      dead <= '0;
    end else begin
      logic [15:0] l, k;
      l = live;
      k = dead;
      if (out_valid === 1'b1 && out_ready === 1'b1) l[out_id] = 1'b0;
      if (hit) k[flush_id] = 1'b1;  // Switches scope=from_next：标记从下一拍起生效
      if (in_valid === 1'b1 && in_ready === 1'b1) begin
        l[in_id] = 1'b1;
        k[in_id] = 1'b0;            // Property"被重新接收之前"：重新接收时清除标记
      end
      live <= l;
      dead <= k;
    end
  end

  c_CHK_CANCEL_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_) hit)
    chk_act("CHK_CANCEL_901");

  // Property"不得出现该 id 的写握手"
  a_CHK_CANCEL_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
    wr_valid === 1'b1 && wr_ready === 1'b1 |-> dead[wr_id] !== 1'b1)
    else chk_fail("CHK_CANCEL_901", $sformatf("write handshake for id %0d after it was flushed", $sampled(wr_id)));
endmodule

bind demo_dut chk_cancel_901_no_wr u_chk_cancel_901 (
  .clk         (clk),
  .rst_n       (rst_n),
  .flush_valid (flush_valid),
  .flush_id    (flush_id),
  .in_valid    (in_valid),
  .in_ready    (in_ready),
  .in_id       (in_id),
  .out_valid   (out_valid),
  .out_ready   (out_ready),
  .out_id      (out_id),
  .wr_valid    (wr_valid),
  .wr_ready    (wr_ready),
  .wr_id       (wr_id)
);
