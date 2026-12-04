---
name: global-timeout-plus-dataflow-watchdog
description: 全局 timeout 只是兜底，另加"最后一笔输入后 N 时间内收齐输出"的 watchdog
category: tb
tags: [uvm, timeout, watchdog, hang]
source: https://verificationacademy.com/forums/t/uvm-fatal-default-timeout-of-9200-hit-indicating-a-probable-testbench-issue/31233 ; https://dvcon-proceedings.org/wp-content/uploads/handling-asynchronous-resets-testing-by-building-reset-awareness-into-uvm-testbench-components-.pdf
---

**规则**：用 `uvm_top.set_timeout(t, 0)`（或 `+UVM_TIMEOUT`）按测试规模设全局上限，默认是 9200 时间单位的 `PH_TIMEOUT` fatal。另在 vseq 或 scoreboard 里加数据流级 watchdog："自最后一笔输入起 N 时间内必须收齐输出"，报带上下文的错误。

**原因**：`PH_TIMEOUT` 只说明"有人没 drop objection"，不告诉你哪条数据流卡住了。默认值太大，回归里挂死的用例白占 license 和机器。

**怎么用**：watchdog 报错里打印各队列深度和最后一笔事务，直接指向卡住的路径。

**相关**：objection-once-at-test-top
