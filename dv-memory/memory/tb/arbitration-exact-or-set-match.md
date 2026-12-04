---
name: arbitration-exact-or-set-match
description: 仲裁/重排只选两种策略：精确建模，或集合匹配加公平性度量，别做混合
category: tb
tags: [scoreboard, arbitration, model]
source: https://dvcon-proceedings.org/wp-content/uploads/keeping-score-part-1-of-2-architectural-considerations-for-scoreboard-design.pdf
---

**规则**：N→1 仲裁、存储控制器重排这类行为，要么完整建模并精确预测下一笔，要么把所有"可能正确"的输出放进待匹配集合、任意顺序核销，同时把仲裁公平性、每通道延迟作为性能指标来测。不做一半精确一半放宽的混合方案。

**原因**：半精确模型兼有两种做法的缺点，bring-up 时陷入"每发现一个差异就给模型打补丁"的僵局。具体的优先级规则更适合交给 formal 或 SVA 验证。

**怎么用**：TB 架构文档里对每条输出路径写明匹配策略（in-order、按 key 乱序、集合匹配），以及放宽之后由谁补上那部分检查。

**相关**：scoreboard-ooo-key-indexed-queues, scoreboard-model-only-whats-needed
