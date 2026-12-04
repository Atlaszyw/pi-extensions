---
name: passive-at-env-level
description: active/passive 开关要贯穿整个 env，passive 时不建也不连 driver/sequencer
category: tb
tags: [uvm, reuse, env]
source: https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf ; https://dvcon-proceedings.org/wp-content/uploads/slaying-the-uvm-reuse-dragon-issues-and-strategies-for-achieving-uvm-reuse.pdf
---

**规则**：active/passive 开关一路贯穿到最外层 block env。passive 时不构造 driver/sequencer，不连它们的 TLM 端口、不给它们赋句柄。block 环境（agents、scoreboard、model、覆盖）封装成一个 env，只暴露一个 env config object。

**原因**：常见情况是 agent 支持 passive，外层 env 的 connect_phase 却无条件连 `agt.sqr`，到 SoC 级就 null 句柄崩溃。拓扑在 base test 里拼的话根本无法复用，因为 test 不会移植到顶层。

**怎么用**：build/connect 里凡碰 sequencer、driver 的地方都包 `if (cfg.is_active == UVM_ACTIVE)`。写完 block env 立刻跑一个全 passive 的 smoke（DUT 由别的激励源驱动），验证它能独立工作。

**相关**：passive-components-must-not-control-eot, checks-coverage-in-passive-components, scoreboard-inputs-from-monitors-only
