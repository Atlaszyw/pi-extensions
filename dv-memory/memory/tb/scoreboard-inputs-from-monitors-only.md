---
name: scoreboard-inputs-from-monitors-only
description: scoreboard/参考模型/覆盖只吃 monitor 的事务，不吃 driver 或 sequence 的 item
category: tb
tags: [uvm, scoreboard, reuse]
source: https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf
---

**规则**：scoreboard、参考模型、功能覆盖的输入全部来自 monitor 解码出的引脚活动；禁止把 sequence item 或 driver 手里的请求直接送进去。

**原因**：Verilab 统计这是 block 级环境里最常见、事后最难修的架构缺陷。SoC 级 agent 变 passive，driver/sequencer 不存在，scoreboard 就断了输入；拿"请求"做比较还会漏掉 driver 自身的 bug。

**怎么用**：评审 env 的 connect_phase 时，`drv.xxx_port.connect(sb...)` 或 sequence 里直接调 `sb.write()` 都算红线。monitor 没写好也先写个简化版，不要绕过它。

**相关**：coverage-from-observed-not-intent, passive-at-env-level
