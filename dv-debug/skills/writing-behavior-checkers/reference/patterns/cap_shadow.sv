// 写法样例 CAP（容量与 credit 守恒）。Form=sva_bind，影子账本：checker 自己记每一项是否占用，
// 分配、释放事件来时与账本比对。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_CAP_901  Spec_Ref=§95
//   Property=不得分配已占用的缓冲项；不得释放未占用的缓冲项；占用数不得超过容量。
//   Preconditions=第 t 拍有分配或释放。  Threshold=6@§95（容量）  Switches=same_cycle=free_first@§95
//   signal_map（全部 comb）：
//     缓冲分配 -> buf_alloc（1）  分配项号 -> buf_alloc_idx（3）  缓冲释放 -> buf_free（1）  释放项号 -> buf_free_idx（3）
//
// 要点：
// - 账本复位后为空（DUT 复位后也是全空，checker 的模型跟着从空开始）；只由映射好的事件更新，不读 RTL 自己的占用表。
// - 同拍既分配又释放时谁先生效，只按本行 Switches（这里先释放后分配）。Switches 没写、而同拍可能发生时，
//   这一行 pending，不要自己选一种。
// - 账本是定长向量、用 <= 更新，所以可以在并发断言里引用；用队列或关联数组时改成过程式（见 once_track.sv）。
module chk_cap_901_ledger (
  input logic       clk,
  input logic       rst_n,
  input logic       buf_alloc,      // 缓冲分配（1，comb）
  input logic [2:0] buf_alloc_idx,  // 分配项号（3，comb）
  input logic       buf_free,       // 缓冲释放（1，comb）
  input logic [2:0] buf_free_idx    // 释放项号（3，comb）
);
  import chk_pkg::*;

  bit         on_;
  int         cap_;        // Threshold 6@§95
  logic [7:0] used;        // 影子账本：每项是否占用
  logic [7:0] after_free;  // 本拍先释放之后的账本
  int         bad;         // 0 合规；1 分配已占用项；2 释放未占用项；3 超出容量

  initial begin
    chk_register("CHK_CAP_901");
    on_  = chk_on("CHK_CAP_901");
    cap_ = chk_max("CHK_CAP_901", 6);
  end

  always_comb begin
    // Switches same_cycle=free_first：先释放，再看分配
    after_free = used;
    if (buf_free === 1'b1) after_free[buf_free_idx] = 1'b0;
    bad = 0;
    if (buf_free === 1'b1 && used[buf_free_idx] !== 1'b1)              bad = 2;  // Property"不得释放未占用的缓冲项"
    else if (buf_alloc === 1'b1 && after_free[buf_alloc_idx] === 1'b1) bad = 1;  // Property"不得分配已占用的缓冲项"
    else if (buf_alloc === 1'b1 && $countones(after_free) + 1 > cap_)  bad = 3;  // Property"占用数不得超过容量"
  end

  always_ff @(posedge clk) begin
    if (rst_n !== 1'b1)          used <= '0;
    else if (buf_alloc === 1'b1) used <= after_free | (8'd1 << buf_alloc_idx);
    else                         used <= after_free;
  end

  c_CHK_CAP_901: cover property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
    buf_alloc === 1'b1 || buf_free === 1'b1)
    chk_act("CHK_CAP_901");

  a_CHK_CAP_901: assert property (@(posedge clk) disable iff (rst_n !== 1'b1 || !on_)
    buf_alloc === 1'b1 || buf_free === 1'b1 |-> bad == 0)
    else chk_fail("CHK_CAP_901", $sformatf("bad=%0d (1=alloc of used entry 2=free of unused entry 3=over capacity %0d): alloc=%b idx=%0d free=%b idx=%0d used=%b",
                                           $sampled(bad), cap_, $sampled(buf_alloc), $sampled(buf_alloc_idx),
                                           $sampled(buf_free), $sampled(buf_free_idx), $sampled(used)));
endmodule

bind demo_dut chk_cap_901_ledger u_chk_cap_901 (
  .clk           (clk),
  .rst_n         (rst_n),
  .buf_alloc     (buf_alloc),
  .buf_alloc_idx (buf_alloc_idx),
  .buf_free      (buf_free),
  .buf_free_idx  (buf_free_idx)
);
