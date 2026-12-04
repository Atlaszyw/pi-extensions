---
name: reviews-are-independent-bug-source
description: 代码走查、集成评审、架构评审是独立的 bug 来源，计划并计入统计
category: process
tags: [review, inspection, integration, architecture]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf ; https://developer.arm.com/community/arm-community-blogs/b/soc-design-and-simulation-blog/posts/finding-design-errors-before-its-too-late
---

**规则**：把 RTL 走查、集成评审、架构评审列入计划，并把它们发现的问题计入 bug 统计。评审重点放在集成规则、时序/顺序要求、tie-off、跨接口死锁环路。TB 代码同样走查。

**原因**：Pentium 4 预硅阶段共提了 7855 个逻辑 bug，其中代码审查发现 1554 个，是动态仿真之外最大的一块（formal 等其余手段 492 个）。Arm 的三个集成错误案例里，两个（GIC-400 的 AxUSER tie-off、Cortex-A73 的下电顺序）应该在 RTL 设计评审中发现，第三个（AXI 写数据顺序要求在多级 switch 中形成跨接口死锁环）应该在架构评审中发现。

**怎么用**：评审纪要按"集成规则 / 时序顺序 / tie-off / 死锁环路"逐项打勾；TB 代码和 checker 与 RTL 一样做评审，出错概率不低。

**相关**：soc-level-not-stitch-and-ship, pentium4-bug-root-cause-where-to-look
