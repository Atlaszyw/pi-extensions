---
name: spec-defects-tracked-as-bugs
description: spec 变更和缺陷像 RTL bug 一样追踪，改版时先 diff 再重审
category: process
tags: [spec, change-management, vplan, respin]
source: https://semiengineering.com/first-time-silicon-success-plummets/ ; https://www.agnisys.com/blog/what-are-the-root-causes-of-functional-flaws/
---

**规则**：把 spec 的变更、错误、不完整当作一种正式的 bug 类型提报并追踪；vPlan 每一条都记录 spec 出处（章节/版本）。

**原因**：Agnisys 的博客解读 2018 年 Wilson 研究：ASIC 功能缺陷的三大根因是设计错误、spec 变更、spec 不正确/不完整，把两类 spec 问题合起来，占比超过设计错误。另有 Synopsys 的 Schirrmeister 转述 Wilson 调查称约 70% 的 respin 是 spec 变更带来的设计错误，即有人误解了 spec（转述，二手引用）。

**怎么用**：spec 改版时先做 diff，再重审受影响的 vPlan 条目、checker 和参考模型；设计和验证对 spec 的理解不一致时，结论必须写回 spec，而不是留在口头或某个人的参考模型里。

**相关**：spec-ambiguity-escalate-never-bend-model, spec-ambiguity-close-with-written-answer
