---
name: scoreboard-must-prove-it-compared
description: PASS 要证明比较过：结束时队列为空、比较数大于 0，判据统一给出
category: tb
tags: [scoreboard, false-pass, check-phase, pass-fail, regression]
source: https://opensecura.googlesource.com/3p/lowrisc/opentitan/+/8891bb46e1381ab905ad17750bceda057addd30a/util/uvmdvgen/scoreboard.sv.tpl ; https://dvcon-proceedings.org/wp-content/uploads/whos-watching-the-watchmen-the-time-has-come-to-objectively-measure-the-quality-of-your-verification-environment.pdf ; 通用经验（比对数大于 0、期望队列清空）
---

**规则**：测试通过必须同时满足：仿真正常跑完、错误计数为 0、每个 scoreboard 的期望队列和实际队列都为空、实际比较次数大于 0（或不少于测试声明的最小值）。scoreboard 在 `check_phase` 里检查这些并打印 "compared N / mismatched M"。判据由统一的消息/报告机制在仿真结束时给出，不依赖各测试自己打印，也不依赖后处理脚本去 grep 错误。0 次比较的 PASS 按失败处理。

**原因**：常见的假通过：scoreboard 的 run_phase 因某个条件恒为假根本没运行；monitor 没连上 analysis port；DUT 一个输出都没产生；仿真提前结束导致 check 没执行。这些情况下 UVM summary 里 0 个 error，测试照样 PASS。ADI 的经验是，让测试作者各自打印错误、再靠复杂的后处理脚本统计错误，会在回归里制造假通过；pass/fail 判据一旦配错，functional qualification 也会把没检测到的故障误报为检测到。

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
回归脚本只认统一消息机制的结束摘要，并检查日志里有没有 "compared N" 这一行，没有就判失败，防止 check_phase 根本没跑到。

**相关**：prove-every-checker-can-fail, scoreboard-timeout-drain-forgivable-windows, end-of-test-phase-ready-to-end-drain
