---
name: passive-components-must-not-control-eot
description: 复用到 passive（SoC 级）时，组件不得再 object，要容忍事务做到一半结束
category: tb
tags: [uvm, end-of-test, reuse, objection]
source: https://dvcon-proceedings.org/wp-content/uploads/pragmatic-verification-reuse-in-a-vertical-world.pdf
---

**规则**：block 级 monitor/scoreboard 在 active 下可以 object；passive（SoC 级）复用时必须关掉 objection 逻辑，并容忍测试在半笔事务处结束。

**原因**：顶层场景可能根本不要求某个内部 DMA 传完，或在内部接口事务进行到一半时就结束。被复用的组件还在 object，会把整个顶层仿真拖到 timeout。

**怎么用**：组件里的 objection 和 `phase_ready_to_end` 逻辑用 `if (cfg.is_active == UVM_ACTIVE)`（或专门的 `ctrl_eot` 开关）包住。passive 下的"未完成事务"在 report 阶段降级为 info 或 warning。

**相关**：passive-at-env-level, objection-once-at-test-top
