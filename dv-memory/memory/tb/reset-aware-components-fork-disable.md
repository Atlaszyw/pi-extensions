---
name: reset-aware-components-fork-disable
description: 组件自感知复位：主线程‖复位线程，disable fork、stop_sequences、清 sb
category: tb
tags: [uvm, reset, driver, sequencer]
source: https://dvcon-proceedings.org/wp-content/uploads/handling-asynchronous-resets-testing-by-building-reset-awareness-into-uvm-testbench-components-.pdf ; https://dvcon-proceedings.org/wp-content/uploads/ovm-uvm-techniques-for-on-the-fly-reset.pdf
---

**规则**：driver 和 monitor 的 run_phase 采用"主线程 ‖ 复位监视线程"结构，复位来临 `disable fork`：driver 把引脚驱动到空闲值，monitor 丢弃半笔事务。sequencer 经复位 monitor 的 analysis 端口收到通知后调 `stop_sequences()`。scoreboard 和 model 清空期望队列，regmodel 执行 `reset()`。复位释放后重启各线程，激励由 vseq 重新启动。

**原因**：随机复位很可能正打在 `get_next_item` 与 `item_done` 之间，握手半完成，之后 sequencer 死锁或报 "get_next_item called twice"。`stop_sequences()` 杀掉 sequence、清请求 fifo、复位 `get_next_item` 状态，driver 才能重新取 item。monitor 不丢半笔事务，会把复位期间的垃圾送进 scoreboard。

**怎么用**：
```systemverilog
task my_driver::run_phase(uvm_phase phase);
  forever begin
    vif.drive_idle();
    wait (vif.rst_n === 1);
    fork
      begin : ACTIVE  forever begin seq_item_port.get_next_item(req); drive(req); seq_item_port.item_done(); end end
      begin : RST     @(negedge vif.rst_n); end
    join_any
    disable fork;   // handshake leftovers cleaned by sequencer.stop_sequences()
  end
endtask
```
vseq 层同样用"复位线程 ‖ 主激励线程 + disable fork"并循环，直到所有复位事件都注入且输出全部收齐。

**相关**：ral-reset-sync-regmodel, phase-jump-hard-jump-pitfalls
