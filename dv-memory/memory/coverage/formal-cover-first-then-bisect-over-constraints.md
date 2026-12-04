---
name: formal-cover-first-then-bisect-over-constraints
description: formal 先跑 cover 再信 proof，过约束用去掉全部约束再二分定位
category: coverage
tags: [formal, over-constraint, vacuity, cover]
source: https://blogs.sw.siemens.com/verificationhorizons/2015/11/18/formal-tech-tip-how-good-properties-can-be-over-constrained-and-how-to-fix-it/ ; https://dvcon-proceedings.org/wp-content/uploads/bounded-proof-sign-off-with-formal-coverage.pdf
---

**规则**：搭好 formal 环境后，先为每个关键场景写 cover 并确认可达，再相信任何 proven 结果。断言 vacuous 或 cover 不可达时：(1) 先去掉所有约束重跑，仍然 vacuous 的是属性自身的问题；(2) 恢复约束后才 vacuous 的就是过约束，把约束集一分为二反复试（1000 条约束最坏约 15 轮）。

**原因**：约束多到几十条以上就没人能看清它们的交互。过约束让 proof 全绿，却只证明了一个缩小后的世界，工具一般不会主动告诉你。

**怎么用**：每次新增或修改约束后重跑全部 cover 作回归；周报跟踪"过约束数量"。
