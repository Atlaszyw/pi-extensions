---
name: debug-scoreboard-must-prove-it-compared
description: scoreboard 在 check_phase 查队列为空且比较次数大于 0，防假通过
category: debug
tags: [debug, scoreboard, false-pass, check-phase]
source: https://opensecura.googlesource.com/3p/lowrisc/opentitan/+/8891bb46e1381ab905ad17750bceda057addd30a/util/uvmdvgen/scoreboard.sv.tpl ; 通用经验
---

**规则**：每个 scoreboard 在 `check_phase` 里检查：(1) 期望队列和实际队列都为空；(2) 实际比较次数大于 0（或不少于测试声明的最小值）；(3) 打印 "compared N / mismatched M"。0 次比较的 PASS 按失败处理。

**原因**：常见的假通过：scoreboard 的 run_phase 因某个条件恒为假根本没运行；monitor 没连上 analysis port；DUT 一个输出都没产生；仿真提前结束导致 check 没执行。这些情况下 UVM summary 里 0 个 error，测试照样 PASS。

**怎么用**：
```systemverilog
function void check_phase(uvm_phase phase);
  super.check_phase(phase);
  if (exp_q.size() != 0 || act_q.size() != 0)
    `uvm_error("SB_EOT", $sformatf("leftover exp=%0d act=%0d", exp_q.size(), act_q.size()))
  if (n_compared == 0 && !cfg.allow_no_traffic)
    `uvm_error("SB_EOT", "scoreboard compared 0 transactions")
  `uvm_info("SB_EOT", $sformatf("compared %0d mismatched %0d", n_compared, n_mismatched), UVM_LOW)
endfunction
```
回归脚本同时检查日志里有没有 "compared N" 这一行，防止 check_phase 根本没跑到。

**相关**：scoreboard-timeout-drain-forgivable-windows, mutation-testing-checker-strength
