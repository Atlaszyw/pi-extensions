---
name: red-flag-bug-rate-drops-to-zero
description: bug 率骤降或归零先排查回归、checker、精力转移，再换手段打一轮
category: process
tags: [red-flag, bug-curve, regression, signoff]
source: https://semiengineering.com/bug-escapes-and-the-definition-of-done ; 通用经验（排查清单与换手段复测）
---

**规则**：bug 率突然下降或归零时，依次排查：回归是否真的在跑、跑的是不是最新 RTL；有没有新测试和新种子；checker 是否被关闭或降级；团队精力是否转移到别处；某些单元是否从来没出过 bug。排查完后至少换一种手段打一轮（新的随机约束组合、错误注入、formal 或故障注入），确认真的找不到了再认可。

**原因**：Vtool 的 Arbel 回忆他第一次看到 Bugs-Per-Week 图时的疑问：应该统计的是设计里还剩下多少 bug，而不是已经找到的；曲线下降也许只是验证团队累了、找不动那些顽固的 bug。

**怎么用**：把"bug 率归零"作为一个触发条件写进周会检查项，由人逐项回答上面的排查问题。

**相关**：bug-density-predict-total-and-compare, signoff-multi-evidence-checklist, read-bug-curve-moving-average-knee
