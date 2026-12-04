---
name: end-of-test-phase-ready-to-end-drain
description: 流水线 DUT 收尾用 scoreboard 的 phase_ready_to_end 等队列清空，不靠固定延时
category: tb
tags: [uvm, end-of-test, scoreboard, objection]
source: https://verificationgentleman.netlify.app/2016/03/25/an-overview-of-uvm-end-of-test-mechanisms ; https://dvcon-proceedings.org/wp-content/uploads/uvm---stop-hitting-your-brother-coding-guidelines.pdf
---

**规则**：激励发完不等于测试结束。持有在途期望的组件（scoreboard 或 model）覆写 `phase_ready_to_end`：还有未匹配项就 raise objection，fork 线程等队列清空后 drop，等待要带超时。不要在 test 里写 `#(latency*period)`。

**原因**：固定延时在流水线深度或时钟周期变化时悄悄失效，之后 check_phase 才报"队列非空"。`set_drain_time` 的单位是仿真时间步而非时钟周期，可移植性差。每笔事务都 raise objection 有性能问题。

**怎么用**：
```systemverilog
function void phase_ready_to_end(uvm_phase phase);
  if (phase.get_name() != "run" || exp_q.size() == 0) return;
  phase.raise_objection(this, "sb draining");
  fork begin
    fork
      wait (exp_q.size() == 0);
      begin #(cfg.drain_timeout); `uvm_error("SB_DRAIN", $sformatf("%0d pending", exp_q.size())) end
    join_any
    disable fork;
    phase.drop_objection(this, "sb drained");
  end join_none
endfunction
```
多个组件都这样延长 phase 时，`phase_ready_to_end` 会被反复调用，次数有上限。

**相关**：scoreboard-timeout-drain-forgivable-windows, scoreboard-must-prove-it-compared, global-timeout-plus-dataflow-watchdog
