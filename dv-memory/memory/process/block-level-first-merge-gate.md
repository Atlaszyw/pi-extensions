---
name: block-level-first-merge-gate
description: 块/簇级验透块内功能，RTL 改动先过块级和 mini-regression 再放行
category: process
tags: [hierarchy, cluster-level, regression-gate, pentium4]
source: https://cse.usf.edu/~haozheng/lib/verification/general/intel-2001.pdf
---

**规则**：块内功能和 corner case 必须在块/簇级环境做透，SoC 级不重复块内的深度。RTL 改动先在块/簇级通过，全芯片模型构建还要过 mini-regression，才释放给所有人。

**原因**：Pentium 4 动态仿真发现的 5809 个 bug 中，3411 个是在簇级测试环境（CTE）发现的，其余 2398 个在全芯片 SRTL 模型上。簇级有全芯片缺乏的可控性：从指令层面激发乱序机器后端的微架构行为"像推绳子"。mini-regression 门禁抓住了大多数 CTE 层发现不了的跨单元故障，也避免一个单元的致命 bug 阻塞所有人。

**怎么用**：每个特性在 vPlan 里标明"必须在块级验"还是"可上推"，只有块级无法观测或无法控制的行为才上推。

**相关**：signoff-multi-evidence-checklist, regression-tiers-sanity-nightly-weekly
