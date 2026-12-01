// 写法样例 LOSSY（有损通道记账）。Form=sva_bind，事件计数 + 队列模型：只在满时丢弃；未丢弃的按产生顺序送出；
// 丢弃计数 CSR 等于模型的丢弃数。
// 假想 DUT demo_dut，假想的行和映射（示意）：
//
//   Chk_ID=CHK_LOSSY_901  Spec_Ref=§99
//   Property=派发拍若 LOG_EN=1 产生一个日志事件：日志 FIFO 满且本拍没有出队时丢弃，LOG_DROP+1（饱和于 255）；
//            否则入 FIFO。送出的事件与产生顺序一致。
//   Preconditions=派发拍且 LOG_EN=1。  Threshold=2@§99（FIFO 深度）  Switches=drop_sat=255@§99
//   signal_map（全部 comb）：
//     issue_go、issue_id（4）、CSR CFG.LOG_EN -> cfg_q[0]、log_valid、log_ready、log_id（4）、CSR LOG_DROP -> log_drop_q（8）
//
// 要点：
// - "FIFO 满"由 checker 自己数（入队、出队事件），不映射 RTL 的占用计数，也不映射 RTL 的丢弃判定。
// - 同拍先出队再判满，来自本行 Property"满且本拍没有出队时丢弃"；Property 没说时就是 Switches 的事，都没写 → pending。
// - LOG_DROP 的 Align=comb（第 t 拍是第 t 拍开始时的值），所以每拍先拿它与"到上一拍为止"的模型丢弃数比对，
//   再处理本拍事件。
// - 两条断言：a_<ID> 是送出顺序，a_<ID>_drop 是丢弃计数，各自注释它实现的 Property 原句。
module chk_lossy_901_log (
  input logic       clk,
  input logic       rst_n,
  input logic       issue_go,    // issue_go（1，comb）
  input logic [3:0] issue_id,    // issue_id（4，comb）
  input logic       cfg_q_0,     // CSR CFG.LOG_EN（Signal cfg_q[0]，1，comb）
  input logic       log_valid,   // log_valid（1，comb）
  input logic       log_ready,   // log_ready（1，comb）
  input logic [3:0] log_id,      // log_id（4，comb）
  input logic [7:0] log_drop_q   // CSR LOG_DROP（8，comb）
);
  import chk_pkg::*;

  bit         on_;
  int         depth_;   // Threshold 2@§99
  logic [3:0] fifo [$]; // 模型 FIFO：已产生、未送出的事件（存 id）
  logic [7:0] drops;    // 模型的丢弃数

  initial begin
    chk_register("CHK_LOSSY_901");
    on_    = chk_on("CHK_LOSSY_901");
    depth_ = chk_max("CHK_LOSSY_901", 2);
  end

  always @(posedge clk) begin
    if (rst_n !== 1'b1 || !on_) begin
      fifo.delete();
      drops = '0;
    end else begin
      // 1. Property"LOG_DROP+1"：本拍的 CSR 值反映到上一拍为止的丢弃
      a_CHK_LOSSY_901_drop: assert (log_drop_q === drops)
        else chk_fail("CHK_LOSSY_901", $sformatf("LOG_DROP=%0d, expected %0d", log_drop_q, drops));
      // 2. Property"送出的事件与产生顺序一致"：送出的必须是模型队头（保序，不凭空送出）
      if (log_valid === 1'b1 && log_ready === 1'b1) begin
        a_CHK_LOSSY_901: assert (fifo.size() != 0 && log_id === fifo[0])
          else chk_fail("CHK_LOSSY_901", fifo.size() == 0
                        ? $sformatf("log event id=%0d sent while the model FIFO is empty", log_id)
                        : $sformatf("log event id=%0d sent, expected id=%0d (oldest)", log_id, fifo[0]));
        if (fifo.size() != 0) void'(fifo.pop_front());
      end
      // 3. 产生事件：满（出队之后仍满）则丢弃，否则入队
      c_CHK_LOSSY_901: cover (issue_go === 1'b1 && cfg_q_0 === 1'b1);
      if (issue_go === 1'b1 && cfg_q_0 === 1'b1) begin
        chk_act("CHK_LOSSY_901");
        if (fifo.size() >= depth_) begin
          if (drops != 8'hFF) drops++;  // Switches drop_sat=255：饱和
        end else begin
          fifo.push_back(issue_id);
        end
      end
    end
  end
endmodule

bind demo_dut chk_lossy_901_log u_chk_lossy_901 (
  .clk        (clk),
  .rst_n      (rst_n),
  .issue_go   (issue_go),
  .issue_id   (issue_id),
  .cfg_q_0    (cfg_q[0]),
  .log_valid  (log_valid),
  .log_ready  (log_ready),
  .log_id     (log_id),
  .log_drop_q (log_drop_q)
);
