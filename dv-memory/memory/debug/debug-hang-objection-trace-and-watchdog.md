---
name: debug-hang-objection-trace-and-watchdog
description: 挂死先开 objection/phase trace，再给接口加活动 watchdog
category: debug
tags: [debug, hang, timeout, objection, watchdog]
source: https://dvcon-proceedings.org/wp-content/uploads/ovm-uvm-techniques-for-terminating-tests.pdf ; 通用经验
---

**规则**：遇到 `UVM_FATAL` timeout 或仿真不结束，先加 `+UVM_OBJECTION_TRACE +UVM_PHASE_TRACE`，看是谁 raise 了 objection 没有 drop、卡在哪个 phase。长期做法是给每个应该有流量的接口加活动 watchdog（或用 `uvm_heartbeat`），不要等全局 timeout 才发现。

**原因**：run phase 要等所有 objection 都 drop 才会结束，所以一个没 drop 的 objection 就会挂住仿真；但全局 timeout 只说明"卡住了"，不说明在哪。真实原因常不在 objection 本身：driver 或 sequence 里 `wait` 了一个永远不来的条件、握手死锁（DUT 的 ready 永不拉高）。

**怎么用**：watchdog 写成"valid 拉高后 N 个周期内必须完成握手"或"有 outstanding 请求时 M 个周期内必须有响应"，超时报 error 并打印 outstanding 表。区分 TB 挂死和 DUT 死锁：看 DUT 接口上是否有 valid 一直在等 ready。

**相关**：global-timeout-plus-dataflow-watchdog, objection-once-at-test-top
