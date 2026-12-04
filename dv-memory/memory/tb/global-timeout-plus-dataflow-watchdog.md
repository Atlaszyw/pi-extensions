---
name: global-timeout-plus-dataflow-watchdog
description: 挂死先开 objection/phase trace；全局 timeout 只兜底，另加 watchdog
category: tb
tags: [timeout, watchdog, hang, objection, end-of-test, debug]
source: https://verificationacademy.com/forums/t/uvm-fatal-default-timeout-of-9200-hit-indicating-a-probable-testbench-issue/31233 ; https://dvcon-proceedings.org/wp-content/uploads/handling-asynchronous-resets-testing-by-building-reset-awareness-into-uvm-testbench-components-.pdf ; https://dvcon-proceedings.org/wp-content/uploads/ovm-uvm-techniques-for-terminating-tests.pdf ; 通用经验
---

**规则**：用 `uvm_top.set_timeout(t, 0)`（或 `+UVM_TIMEOUT`）按测试规模设全局上限（默认是 9200 时间单位的 `PH_TIMEOUT` fatal），它只是兜底。给每个应该有流量的接口加活动 watchdog（或用 `uvm_heartbeat`），在 vseq 或 scoreboard 里加数据流级 watchdog："自最后一笔输入起 N 时间内必须收齐输出"，报带上下文的错误。遇到 timeout 或仿真不结束，先加 `+UVM_OBJECTION_TRACE +UVM_PHASE_TRACE`，看是谁 raise 了 objection 没有 drop、卡在哪个 phase。

**原因**：run phase 要等所有 objection 都 drop 才会结束，一个没 drop 的 objection 就会挂住仿真；但 `PH_TIMEOUT` 只说明"卡住了"，不告诉你哪条数据流卡在哪。真实原因常不在 objection 本身：driver 或 sequence 里 `wait` 了一个永远不来的条件、握手死锁（DUT 的 ready 永不拉高）。默认值太大，回归里挂死的用例白占 license 和机器。

**怎么用**：接口 watchdog 写成"valid 拉高后 N 个周期内必须完成握手"或"有 outstanding 请求时 M 个周期内必须有响应"，超时报 error 并打印 outstanding 表、各队列深度和最后一笔事务，直接指向卡住的路径。区分 TB 挂死和 DUT 死锁：看 DUT 接口上是否有 valid 一直在等 ready。

**相关**：objection-once-at-test-top, end-of-test-phase-ready-to-end-drain
